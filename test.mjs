import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  APPS,
  PRESETS,
  RAM_FAILURE_BACKOFF_MS,
  GRACEFUL_STOP_WINDOW_MS,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createControlCenterServer,
  parseTasklistCsvRamMb,
  parseNetstatListeningPids,
  checkAppPreflight,
  isWorkspaceCommandLine,
  probeTcpPort,
  readSafeQuota,
} from './server.mjs';

const CSRF_HEADERS = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };

function jsonPostHeaders(extra = {}) {
  return {
    ...CSRF_HEADERS,
    'Content-Type': 'application/json',
    ...extra,
  };
}

/**
 * Reserves and immediately releases an ephemeral loopback TCP port so tests
 * never collide with already-running local workspace apps (:4173, :4242, :4244, etc.).
 */
async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function getDistinctFreePorts(count) {
  const ports = new Set();
  while (ports.size < count) {
    ports.add(await getFreePort());
  }
  return [...ports];
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Writes a lightweight Node HTTP fixture server to tempDir.
 * Supports optional boot delay (BOOT_DELAY_MS), graceful SIGTERM marker file (GRACEFUL_MARKER_FILE),
 * and delayed exit logging for testing coalescing, Stop All abort, WAL grace window, and generation isolation.
 */
function writeFixtureServerScript(dir, filename = 'fixture-server.mjs') {
  const scriptPath = path.join(dir, filename);
  const src = `
import http from 'node:http';
import fs from 'node:fs';

const port = Number(process.env.PORT);
const host = process.env.HOST || '127.0.0.1';
const bootDelayMs = Number(process.env.BOOT_DELAY_MS || 0);
const markerFile = process.env.GRACEFUL_MARKER_FILE || '';
const label = process.env.APP_LABEL || 'fixture';

let server = null;
let closing = false;

const shutdown = (sig) => {
  if (closing) return;
  closing = true;
  if (markerFile) {
    fs.writeFileSync(markerFile, 'WAL_CHECKPOINT_OK:' + sig, 'utf8');
  }
  console.log('[' + label + '] graceful shutdown via ' + sig);
  const finish = () => process.exit(0);
  if (server) {
    server.close(() => setTimeout(finish, 40));
    setTimeout(finish, 250).unref();
  } else {
    setTimeout(finish, 40);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

setTimeout(() => {
  if (closing) return;
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK:' + label + ':' + process.pid);
  });
  server.listen(port, host, () => {
    console.log('[' + label + '] listening on http://' + host + ':' + port + ' (pid=' + process.pid + ')');
  });
}, bootDelayMs);
`;
  fs.writeFileSync(scriptPath, src, 'utf8');
  return scriptPath;
}

let ctrl;
let baseUrl;
let serverPort;
let tempRoot;

before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v3-test-'));
  ctrl = createControlCenterServer();
  await new Promise((resolve) => {
    ctrl.server.listen(0, '127.0.0.1', resolve);
  });
  const addr = ctrl.server.address();
  serverPort = addr.port;
  baseUrl = `http://127.0.0.1:${serverPort}`;
});

after(async () => {
  if (ctrl) {
    await ctrl.stopAllManaged();
    await new Promise((resolve) => ctrl.server.close(resolve));
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('GET / serves hardened Control Center v3 HTML with focus-preserving grid and CSRF header', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const ct = res.headers.get('content-type') || '';
  assert.match(ct, /text\/html/i);
  const html = await res.text();
  assert.match(html, /Local Control Center v3/i);
  assert.match(html, /X-Control-Center-Request/);
  assert.match(html, /LAN Bind \(0\.0\.0\.0\)/);
  assert.match(html, /\/api\/apps/);
  assert.match(html, /\/api\/quota/);
  assert.match(html, /\/api\/presets/);
  assert.match(html, /\/api\/mission-status/);
  // CC-05: #appGrid must NOT carry aria-live="polite"
  assert.doesNotMatch(html, /id="appGrid"[^>]*aria-live=/i);
});

test('GET /api/apps returns all 8 projects with v3 fields, safe 127.0.0.1 defaults, and valid Vite dist/index.html preflight', async () => {
  const res = await fetch(`${baseUrl}/api/apps`);
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.version, 'v3');
  assert.equal(data.totalCount, 8);
  assert.equal(Array.isArray(data.apps), true);
  assert.equal(data.apps.length, 8);
  assert.equal(typeof data.runningCount, 'number');
  assert.equal(typeof data.totalRamMb, 'number');
  assert.ok(data.totalRamMb >= 0);

  // Dawn Rider -> Log Pose Bridge metadata
  assert.ok(data.bridge && typeof data.bridge === 'object');
  assert.equal(data.bridge.sourceAppId, 'dawn-rider-chennai');
  assert.equal(data.bridge.sourcePort, 4175);
  assert.equal(data.bridge.targetAppId, 'log-pose');
  assert.equal(data.bridge.targetPort, 4242);
  assert.equal(data.bridge.presetId, 'morning');

  const expectedIds = [
    'dentobot-glassbox',
    'log-pose',
    'zeroframe',
    'hammonds-arena',
    'shruti-studio',
    'grand-line-stream-kit',
    'merit-gg-india',
    'dawn-rider-chennai',
  ];
  assert.deepEqual(
    data.apps.map((a) => a.id),
    expectedIds,
  );

  // CC-01: ALL 8 apps default safely to 127.0.0.1 loopback
  const expectedLanCapable = new Set(['log-pose', 'grand-line-stream-kit', 'dawn-rider-chennai']);
  for (const app of data.apps) {
    assert.equal(app.bindHost, '127.0.0.1', `${app.id} must default to 127.0.0.1`);
    assert.equal(app.bindLan, false, `${app.id} must default bindLan=false`);
    assert.equal(app.lanBound, false);
    assert.equal(app.supportsLan, expectedLanCapable.has(app.id), `Unexpected supportsLan for ${app.id}`);
    assert.equal(app.url, `http://127.0.0.1:${app.port}`);
    assert.equal(app.iconUrl, `/icons/${app.id}`);
  }

  // CC-04: Verify all 8 apps pass full preflight including dist/index.html on Vite preview apps
  for (const cfg of APPS) {
    const pre = checkAppPreflight(cfg);
    assert.equal(pre.ok, true, `Preflight failed for ${cfg.id}: ${pre.error}`);
    if (cfg.isVitePreview) {
      assert.equal(
        fs.existsSync(path.join(cfg.cwd, 'dist', 'index.html')),
        true,
        `Vite app ${cfg.id} missing dist/index.html`,
      );
    }
  }
});

test('CC-01: CSRF & DNS-rebinding protection rejects unauthorized POSTs and bad Host/Origin with 403', async () => {
  // 1. Missing X-Control-Center-Request header (simulates cross-origin no-cors POST)
  const mutatingRoutes = [
    '/api/apps/shruti-studio/start',
    '/api/apps/shruti-studio/stop',
    '/api/apps/log-pose/lan',
    '/api/apps/stop-all',
    '/api/presets/morning/start',
    '/api/presets/morning/stop',
  ];
  for (const route of mutatingRoutes) {
    const res = await fetch(`${baseUrl}${route}`, { method: 'POST' });
    assert.equal(res.status, 403, `Expected 403 without CSRF header on ${route}`);
    const data = await res.json();
    assert.equal(data.ok, false);
  }

  // 2. Cross-origin Origin header rejected even if custom header is manually supplied
  const crossOriginRes = await fetch(`${baseUrl}/api/apps/stop-all`, {
    method: 'POST',
    headers: {
      ...CSRF_HEADERS,
      Origin: 'https://evil.example',
    },
  });
  assert.equal(crossOriginRes.status, 403);

  // 3. Origin: null rejected
  const nullOriginRes = await fetch(`${baseUrl}/api/apps/stop-all`, {
    method: 'POST',
    headers: {
      ...CSRF_HEADERS,
      Origin: 'null',
    },
  });
  assert.equal(nullOriginRes.status, 403);

  // 4. Wrong loopback port Origin rejected (blocks other local apps attacking Control Center)
  const wrongPortRes = await fetch(`${baseUrl}/api/apps/stop-all`, {
    method: 'POST',
    headers: {
      ...CSRF_HEADERS,
      Origin: 'http://127.0.0.1:9999',
    },
  });
  assert.equal(wrongPortRes.status, 403);

  // 5. Sec-Fetch-Site: cross-site rejected
  const secFetchRes = await fetch(`${baseUrl}/api/apps/stop-all`, {
    method: 'POST',
    headers: {
      ...CSRF_HEADERS,
      'Sec-Fetch-Site': 'cross-site',
    },
  });
  assert.equal(secFetchRes.status, 403);

  // 6. OPTIONS preflight rejected with zero Access-Control-Allow-Origin headers
  const optRes = await fetch(`${baseUrl}/api/apps/stop-all`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(optRes.status, 403);
  assert.equal(optRes.headers.get('access-control-allow-origin'), null);

  // 7. Non-loopback Host header (DNS rebinding) rejected on both GET and POST
  const rebindGet = await rawHttpRequest({
    port: serverPort,
    method: 'GET',
    reqPath: '/api/apps',
    headers: { Host: `evil.example:${serverPort}` },
  });
  assert.equal(rebindGet.status, 403);

  const rebindPost = await rawHttpRequest({
    port: serverPort,
    method: 'POST',
    reqPath: '/api/apps/stop-all',
    headers: {
      Host: `evil.example:${serverPort}`,
      ...CSRF_HEADERS,
    },
  });
  assert.equal(rebindPost.status, 403);

  // 8. Valid loopback Host + matching Origin + CSRF header reaches route handler (404 for unknown preset)
  const validUnknown = await fetch(`${baseUrl}/api/presets/does-not-exist/start`, {
    method: 'POST',
    headers: {
      ...CSRF_HEADERS,
      Origin: baseUrl,
    },
  });
  assert.equal(validUnknown.status, 404);
});

test('CC-01: Opt-in LAN (0.0.0.0) toggle works for mobile apps and rejects desktop-only apps', async () => {
  // Enable LAN preference on log-pose (does not start it)
  const enableRes = await fetch(`${baseUrl}/api/apps/log-pose/lan`, {
    method: 'POST',
    headers: jsonPostHeaders({ Origin: baseUrl }),
    body: JSON.stringify({ bindLan: true }),
  });
  assert.equal(enableRes.status, 200);
  const enableData = await enableRes.json();
  assert.equal(enableData.ok, true);
  assert.equal(enableData.bindLan, true);
  assert.equal(enableData.bindHost, '0.0.0.0');
  assert.equal(enableData.app.bindLanPref, true);

  // Restore safe 127.0.0.1 default
  const disableRes = await fetch(`${baseUrl}/api/apps/log-pose/lan`, {
    method: 'POST',
    headers: jsonPostHeaders({ Origin: baseUrl }),
    body: JSON.stringify({ bindLan: false }),
  });
  assert.equal(disableRes.status, 200);
  const disableData = await disableRes.json();
  assert.equal(disableData.bindLan, false);
  assert.equal(disableData.bindHost, '127.0.0.1');

  // Desktop-only app rejects LAN toggle
  const deniedRes = await fetch(`${baseUrl}/api/apps/dentobot-glassbox/lan`, {
    method: 'POST',
    headers: jsonPostHeaders({ Origin: baseUrl }),
    body: JSON.stringify({ bindLan: true }),
  });
  assert.equal(deniedRes.status, 400);
});

test('CC-01: Strict managed-only kill protects external processes by default and refuses non-workspace external PIDs', async () => {
  const extPort = await getFreePort();
  const extDir = fs.mkdtempSync(path.join(tempRoot, 'outside-workspace-'));
  const extScript = writeFixtureServerScript(extDir, 'unmanaged-ext.mjs');

  // Spawn an external unmanaged server completely outside workspaceRoot
  const extChild = spawn(process.execPath, [extScript], {
    cwd: extDir,
    env: { ...process.env, PORT: String(extPort), HOST: '127.0.0.1', APP_LABEL: 'external-other' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Wait for external server port to open
  for (let i = 0; i < 40; i++) {
    if (await probeTcpPort(extPort, 150)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(await probeTcpPort(extPort, 250), true, 'External test server failed to bind');

  const fakeWorkspaceRoot = path.join(tempRoot, 'fake-workspace');
  const fakeAppCwd = path.join(fakeWorkspaceRoot, 'demo-app');
  fs.mkdirSync(fakeAppCwd, { recursive: true });
  const fakeEntry = writeFixtureServerScript(fakeAppCwd, 'index.mjs');

  const isolated = createControlCenterServer({
    workspaceRoot: fakeWorkspaceRoot,
    apps: [
      {
        id: 'demo-app',
        name: 'Demo App',
        version: 'v3',
        port: extPort,
        cwd: fakeAppCwd,
        command: process.execPath,
        args: ['index.mjs'],
        env: { PORT: String(extPort), HOST: '127.0.0.1' },
        supportsLan: false,
        displayCommand: 'node index.mjs',
        tagline: 'Test app',
        highlights: 'Test',
      },
    ],
    presets: [],
  });

  await new Promise((resolve) => isolated.server.listen(0, '127.0.0.1', resolve));
  const isoUrl = `http://127.0.0.1:${isolated.server.address().port}`;

  try {
    // 1. Control Center detects it as external
    const statusRes = await fetch(`${isoUrl}/api/apps`);
    const statusData = await statusRes.json();
    assert.equal(statusData.apps[0].status, 'running');
    assert.equal(statusData.apps[0].managed, false);
    assert.equal(statusData.apps[0].external, true);

    // 2. Default Stop refuses to kill unmanaged external process (409)
    const stopDefaultRes = await fetch(`${isoUrl}/api/apps/demo-app/stop`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    assert.equal(stopDefaultRes.status, 409);
    const stopDefaultData = await stopDefaultRes.json();
    assert.equal(stopDefaultData.ok, false);
    assert.equal(stopDefaultData.externalBlocked, true);
    assert.equal(await probeTcpPort(extPort, 200), true, 'External server must remain alive after default stop');

    // 3. Stop All also leaves unmanaged external process untouched
    const stopAllRes = await fetch(`${isoUrl}/api/apps/stop-all`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    assert.equal(stopAllRes.status, 200);
    const stopAllData = await stopAllRes.json();
    assert.deepEqual(stopAllData.skippedExternalIds, ['demo-app']);
    assert.equal(await probeTcpPort(extPort, 200), true, 'External server must remain alive after Stop All');

    // 4. Even with confirmExternal: true, non-workspace process is refused (403)
    const stopConfirmedRes = await fetch(`${isoUrl}/api/apps/demo-app/stop`, {
      method: 'POST',
      headers: jsonPostHeaders(),
      body: JSON.stringify({ confirmExternal: true }),
    });
    assert.equal(stopConfirmedRes.status, 403);
    const stopConfirmedData = await stopConfirmedRes.json();
    assert.equal(stopConfirmedData.ok, false);
    assert.equal(stopConfirmedData.externalRefused, true);
    assert.equal(await probeTcpPort(extPort, 200), true, 'Non-workspace external process must NOT be killed');

    // 5. Verified workspace external process IS cleanly stopped when confirmExternal: true
    const verifiedPort = await getFreePort();
    const verifiedChild = spawn(process.execPath, [fakeEntry], {
      cwd: fakeAppCwd,
      env: { ...process.env, PORT: String(verifiedPort), HOST: '127.0.0.1', APP_LABEL: 'verified-ext' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (let i = 0; i < 40; i++) {
      if (await probeTcpPort(verifiedPort, 150)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await probeTcpPort(verifiedPort, 250), true, 'Verified external test server failed to bind');

    const verifiedCtrl = createControlCenterServer({
      workspaceRoot: fakeWorkspaceRoot,
      apps: [
        {
          id: 'demo-app',
          name: 'Demo App',
          version: 'v3',
          port: verifiedPort,
          cwd: fakeAppCwd,
          command: process.execPath,
          args: ['index.mjs'],
          env: { PORT: String(verifiedPort), HOST: '127.0.0.1' },
          supportsLan: false,
          displayCommand: 'node index.mjs',
          tagline: 'Verified external app',
          highlights: 'Test',
        },
      ],
      presets: [],
    });
    await new Promise((resolve) => verifiedCtrl.server.listen(0, '127.0.0.1', resolve));
    const verifiedUrl = `http://127.0.0.1:${verifiedCtrl.server.address().port}`;
    try {
      const stopVerRes = await fetch(`${verifiedUrl}/api/apps/demo-app/stop`, {
        method: 'POST',
        headers: jsonPostHeaders(),
        body: JSON.stringify({ confirmExternal: true }),
      });
      const stopVerData = await stopVerRes.json();
      assert.equal(stopVerRes.status, 200, `Expected verified workspace external stop to succeed: ${JSON.stringify(stopVerData)}`);
      assert.equal(stopVerData.ok, true);
      assert.equal(await probeTcpPort(verifiedPort, 250), false, 'Verified workspace external process must be closed after confirmed stop');
    } finally {
      await verifiedCtrl.stopAllManaged();
      await new Promise((resolve) => verifiedCtrl.server.close(resolve));
      if (verifiedChild.exitCode === null) verifiedChild.kill('SIGTERM');
    }

    // 6. Pure unit verification of isWorkspaceCommandLine
    const sampleApp = { id: 'demo-app', cwd: fakeAppCwd, command: process.execPath, args: ['index.mjs'] };
    assert.equal(isWorkspaceCommandLine('node.exe', `"${process.execPath}" "${fakeEntry}"`, sampleApp, fakeWorkspaceRoot), true);
    assert.equal(isWorkspaceCommandLine('node.exe', '', sampleApp, fakeWorkspaceRoot), false);
    assert.equal(isWorkspaceCommandLine('node.exe', `"${process.execPath}" "${extScript}"`, sampleApp, fakeWorkspaceRoot), false);
    assert.equal(isWorkspaceCommandLine('python.exe', `python.exe "${fakeEntry}"`, sampleApp, fakeWorkspaceRoot), false);
  } finally {
    await isolated.stopAllManaged();
    await new Promise((resolve) => isolated.server.close(resolve));
    extChild.kill('SIGTERM');
    await new Promise((resolve) => {
      if (extChild.exitCode !== null) resolve();
      else extChild.once('exit', resolve);
      setTimeout(resolve, 1000).unref();
    });
  }
});

test('CC-02 & CC-05: Coalesced overlapping multi-app presets (zero 409!) and LIVE preset Stop toggle', async () => {
  const [portA, portShared, portB] = await getDistinctFreePorts(3);
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'coalesce-'));
  writeFixtureServerScript(workDir, 'fixture.mjs');

  const iso = createControlCenterServer({
    workspaceRoot: workDir,
    apps: [
      {
        id: 'app-a',
        name: 'App A',
        version: 'v3',
        port: portA,
        cwd: workDir,
        command: process.execPath,
        args: ['fixture.mjs'],
        env: { PORT: String(portA), HOST: '127.0.0.1', APP_LABEL: 'app-a', BOOT_DELAY_MS: '80' },
        displayCommand: 'node fixture.mjs',
        tagline: 'A',
        highlights: 'A',
      },
      {
        id: 'app-shared',
        name: 'Shared App',
        version: 'v3',
        port: portShared,
        cwd: workDir,
        command: process.execPath,
        args: ['fixture.mjs'],
        env: { PORT: String(portShared), HOST: '127.0.0.1', APP_LABEL: 'app-shared', BOOT_DELAY_MS: '320' },
        displayCommand: 'node fixture.mjs',
        tagline: 'Shared',
        highlights: 'Shared',
      },
      {
        id: 'app-b',
        name: 'App B',
        version: 'v3',
        port: portB,
        cwd: workDir,
        command: process.execPath,
        args: ['fixture.mjs'],
        env: { PORT: String(portB), HOST: '127.0.0.1', APP_LABEL: 'app-b', BOOT_DELAY_MS: '80' },
        displayCommand: 'node fixture.mjs',
        tagline: 'B',
        highlights: 'B',
      },
    ],
    presets: [
      { id: 'preset-one', name: 'Preset One', icon: '1', description: 'One', appIds: ['app-a', 'app-shared'] },
      { id: 'preset-two', name: 'Preset Two', icon: '2', description: 'Two', appIds: ['app-shared', 'app-b'] },
    ],
  });

  await new Promise((resolve) => iso.server.listen(0, '127.0.0.1', resolve));
  const isoUrl = `http://127.0.0.1:${iso.server.address().port}`;

  try {
    // Launch BOTH overlapping presets concurrently (both share app-shared)
    const [res1, res2] = await Promise.all([
      fetch(`${isoUrl}/api/presets/preset-one/start`, { method: 'POST', headers: CSRF_HEADERS }),
      fetch(`${isoUrl}/api/presets/preset-two/start`, { method: 'POST', headers: CSRF_HEADERS }),
    ]);

    const data1 = await res1.json();
    const data2 = await res2.json();

    assert.equal(res1.status, 200, `preset-one failed: ${JSON.stringify(data1)}`);
    assert.equal(res2.status, 200, `preset-two failed: ${JSON.stringify(data2)}`);
    assert.equal(data1.ok, true);
    assert.equal(data2.ok, true);
    assert.equal(data1.summary.failed, 0, 'Zero failed apps expected on overlapping preset-one');
    assert.equal(data2.summary.failed, 0, 'Zero failed apps expected on overlapping preset-two');

    const sharedRes1 = data1.results.find((r) => r.id === 'app-shared');
    const sharedRes2 = data2.results.find((r) => r.id === 'app-shared');
    assert.equal(sharedRes1.statusCode, 200, 'Shared app must coalesce with 200 (never 409)');
    assert.equal(sharedRes2.statusCode, 200, 'Shared app must coalesce with 200 (never 409)');
    assert.ok(sharedRes1.pid > 0);
    assert.equal(sharedRes1.pid, sharedRes2.pid, 'Coalesced start must share a single spawned PID');
    assert.equal(Boolean(sharedRes1.coalesced || sharedRes2.coalesced), true);

    assert.equal(await probeTcpPort(portA, 200), true);
    assert.equal(await probeTcpPort(portShared, 200), true);
    assert.equal(await probeTcpPort(portB, 200), true);

    // CC-05: Stop Preset toggle stops preset-one cleanly while leaving app-b alive
    const stopP1Res = await fetch(`${isoUrl}/api/presets/preset-one/stop`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    assert.equal(stopP1Res.status, 200);
    const stopP1Data = await stopP1Res.json();
    assert.equal(stopP1Data.ok, true);
    assert.equal(stopP1Data.summary.stopped, 2);
    assert.equal(await probeTcpPort(portA, 200), false);
    assert.equal(await probeTcpPort(portShared, 200), false);
    assert.equal(await probeTcpPort(portB, 200), true);

    // Stop remaining app via Stop All
    const stopAllRes = await fetch(`${isoUrl}/api/apps/stop-all`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    assert.equal(stopAllRes.status, 200);
    assert.equal(await probeTcpPort(portB, 200), false);
  } finally {
    await iso.stopAllManaged();
    await new Promise((resolve) => iso.server.close(resolve));
  }

  // Zero lingering listeners
  assert.equal(await probeTcpPort(portA, 200), false);
  assert.equal(await probeTcpPort(portShared, 200), false);
  assert.equal(await probeTcpPort(portB, 200), false);
});

test('CC-02: Deterministic Stop All during an in-flight start aborts startup with ZERO survivor processes', async () => {
  const slowPort = await getFreePort();
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'abort-stop-all-'));
  writeFixtureServerScript(workDir, 'slow.mjs');

  const iso = createControlCenterServer({
    workspaceRoot: workDir,
    apps: [
      {
        id: 'slow-app',
        name: 'Slow App',
        version: 'v3',
        port: slowPort,
        cwd: workDir,
        command: process.execPath,
        args: ['slow.mjs'],
        env: { PORT: String(slowPort), HOST: '127.0.0.1', APP_LABEL: 'slow-app', BOOT_DELAY_MS: '650' },
        displayCommand: 'node slow.mjs',
        tagline: 'Slow boot',
        highlights: 'Slow',
      },
    ],
    presets: [],
  });

  await new Promise((resolve) => iso.server.listen(0, '127.0.0.1', resolve));
  const isoUrl = `http://127.0.0.1:${iso.server.address().port}`;

  try {
    // Begin slow start (takes 650ms before opening port)
    const startPromise = fetch(`${isoUrl}/api/apps/slow-app/start`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });

    // Wait 180ms so the process is spawned and waiting in the startup probe loop
    await new Promise((r) => setTimeout(r, 180));

    // Fire Stop All while start is still in flight
    const stopAllRes = await fetch(`${isoUrl}/api/apps/stop-all`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    const stopAllData = await stopAllRes.json();
    assert.equal(stopAllRes.status, 200);
    assert.equal(stopAllData.ok, true);
    assert.ok(stopAllData.cancelledIds.includes('slow-app'));

    const startRes = await startPromise;
    const startData = await startRes.json();
    assert.equal(startData.ok, false);
    assert.equal(startData.aborted, true);

    // Wait well past the 650ms boot delay and assert ZERO survivor bound the port!
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(await probeTcpPort(slowPort, 200), false, 'Cancelled app MUST NOT survive after Stop All');
  } finally {
    await iso.stopAllManaged();
    await new Promise((resolve) => iso.server.close(resolve));
  }
});

test('CC-03: Graceful SIGTERM WAL window, generationId log isolation, IPv6 ::1 probe, and locale-independent netstat parser', async () => {
  assert.ok(GRACEFUL_STOP_WINDOW_MS >= 700, 'Expected >=700ms graceful WAL window');

  // 1. IPv6 ::1 loopback probing
  const ipv6Server = http.createServer((req, res) => res.end('v6'));
  let ipv6Port = null;
  try {
    await new Promise((resolve, reject) => {
      ipv6Server.once('error', reject);
      ipv6Server.listen(0, '::1', resolve);
    });
    ipv6Port = ipv6Server.address().port;
    assert.equal(await probeTcpPort(ipv6Port, 300), true, 'probeTcpPort must detect IPv6 [::1] listeners');
  } finally {
    await new Promise((resolve) => ipv6Server.close(resolve));
  }
  if (ipv6Port) {
    assert.equal(await probeTcpPort(ipv6Port, 250), false, 'IPv6 port should be closed after server.close');
  }

  // 2. Locale-independent netstat parser (German ABHÖREN, French ÉCOUTE, Spanish ESCUCHANDO, IPv6)
  const multilingualNetstat = [
    '  TCP    127.0.0.1:4173         0.0.0.0:0              ABHÖREN         11111',
    '  TCP    [::1]:4173             [::]:0                 ÉCOUTE          22222',
    '  TCP    0.0.0.0:4242           0.0.0.0:0              ESCUCHANDO      33333',
    '  TCP    127.0.0.1:4173         127.0.0.1:59001        HERGESTELLT     44444',
    '  TCP    127.0.0.1:4173         127.0.0.1:59002        TIME_WAIT       0',
    '  UDP    0.0.0.0:4173           *:*                                    55555',
  ].join('\r\n');

  assert.deepEqual(parseNetstatListeningPids(multilingualNetstat, 4173, 99999).sort(), [11111, 22222]);
  assert.deepEqual(parseNetstatListeningPids(multilingualNetstat, 4242, 99999), [33333]);

  // 3. Graceful SIGTERM execution before any force-kill + generationId log isolation
  const port = await getFreePort();
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'graceful-wal-'));
  const markerFile = path.join(workDir, 'wal-marker.txt');
  writeFixtureServerScript(workDir, 'wal-app.mjs');

  const iso = createControlCenterServer({
    workspaceRoot: workDir,
    apps: [
      {
        id: 'wal-app',
        name: 'WAL App',
        version: 'v3',
        port,
        cwd: workDir,
        command: process.execPath,
        args: ['wal-app.mjs'],
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          APP_LABEL: 'wal-app',
          GRACEFUL_MARKER_FILE: markerFile,
        },
        displayCommand: 'node wal-app.mjs',
        tagline: 'WAL',
        highlights: 'SQLite WAL',
      },
    ],
    presets: [],
  });

  await new Promise((resolve) => iso.server.listen(0, '127.0.0.1', resolve));
  const isoUrl = `http://127.0.0.1:${iso.server.address().port}`;

  try {
    const s1 = await fetch(`${isoUrl}/api/apps/wal-app/start`, { method: 'POST', headers: CSRF_HEADERS });
    assert.equal(s1.status, 200);

    const stopRes = await fetch(`${isoUrl}/api/apps/wal-app/stop`, { method: 'POST', headers: CSRF_HEADERS });
    assert.equal(stopRes.status, 200);
    assert.equal(await probeTcpPort(port, 200), false);

    // Marker proves SIGTERM handler ran cleanly (not blind taskkill /F!)
    assert.equal(fs.existsSync(markerFile), true, 'Expected graceful SIGTERM WAL marker file');
    assert.match(fs.readFileSync(markerFile, 'utf8'), /^WAL_CHECKPOINT_OK:SIGTERM/);

    // Restart and confirm logs do not contain old generation exit bleed
    const s2 = await fetch(`${isoUrl}/api/apps/wal-app/start`, { method: 'POST', headers: CSRF_HEADERS });
    assert.equal(s2.status, 200);
    const logsRes = await fetch(`${isoUrl}/api/apps/wal-app/logs`);
    const logsData = await logsRes.json();
    assert.equal(
      logsData.lines.some((line) => line.includes('Process exited')),
      false,
      'Restarted instance logs must not contain stale Process exited lines from prior generation',
    );
  } finally {
    await iso.stopAllManaged();
    await new Promise((resolve) => iso.server.close(resolve));
  }
  assert.equal(await probeTcpPort(port, 200), false);
});

test('CC-04: Resilient RAM cache retains last-known RAM on tasklist timeout + enforces 4000ms backoff + Vite dist/index.html preflight', async () => {
  assert.equal(RAM_FAILURE_BACKOFF_MS, 4000);

  // 1. RAM cache retention & failure backoff
  const port = await getFreePort();
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'ram-cache-'));
  writeFixtureServerScript(workDir, 'ram-app.mjs');

  let samplerCalls = 0;
  let shouldFailSampler = false;
  let trackedPid = 0;

  const iso = createControlCenterServer({
    workspaceRoot: workDir,
    ramCacheTtlMs: 80,
    ramFailureBackoffMs: RAM_FAILURE_BACKOFF_MS,
    ramSampler: async () => {
      samplerCalls += 1;
      if (shouldFailSampler) {
        return { ok: false, map: null };
      }
      const m = new Map();
      if (trackedPid > 0) m.set(trackedPid, 94);
      return { ok: true, map: m };
    },
    apps: [
      {
        id: 'ram-app',
        name: 'RAM App',
        version: 'v3',
        port,
        cwd: workDir,
        command: process.execPath,
        args: ['ram-app.mjs'],
        env: { PORT: String(port), HOST: '127.0.0.1', APP_LABEL: 'ram-app' },
        displayCommand: 'node ram-app.mjs',
        tagline: 'RAM test',
        highlights: 'RAM',
      },
    ],
    presets: [],
  });

  await new Promise((resolve) => iso.server.listen(0, '127.0.0.1', resolve));
  const isoUrl = `http://127.0.0.1:${iso.server.address().port}`;

  try {
    const startRes = await fetch(`${isoUrl}/api/apps/ram-app/start`, { method: 'POST', headers: CSRF_HEADERS });
    const startData = await startRes.json();
    assert.equal(startRes.status, 200);
    trackedPid = startData.pid;

    // Wait past short 80ms TTL and perform clean RAM sample
    await new Promise((r) => setTimeout(r, 100));
    const goodRes = await fetch(`${isoUrl}/api/apps`);
    const goodData = await goodRes.json();
    assert.equal(goodData.apps[0].ramMb, 94);
    assert.equal(goodData.totalRamMb, 94);
    assert.equal(goodData.ramStale, false);

    // Now simulate tasklist timeout/error after TTL expires
    shouldFailSampler = true;
    await new Promise((r) => setTimeout(r, 100));
    const callsBeforeTimeout = samplerCalls;

    const failRes = await fetch(`${isoUrl}/api/apps`);
    const failData = await failRes.json();
    assert.equal(samplerCalls, callsBeforeTimeout + 1, 'Expected exactly one failed sample attempt');
    assert.equal(failData.apps[0].ramMb, 94, 'Last-known RAM must be retained (NOT wiped to 0 MB)');
    assert.equal(failData.totalRamMb, 94, 'totalRamMb must retain last-known value on timeout');
    assert.equal(failData.ramStale, true);

    // Rapidly hammer /api/apps 5 times during 4000ms failure backoff -> ZERO additional sampler spawns
    const callsAfterFailure = samplerCalls;
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${isoUrl}/api/apps`);
      const d = await r.json();
      assert.equal(d.apps[0].ramMb, 94);
    }
    assert.equal(samplerCalls, callsAfterFailure, 'Failure backoff must prevent tasklist spawn storms');
  } finally {
    await iso.stopAllManaged();
    await new Promise((resolve) => iso.server.close(resolve));
  }

  // 2. Vite preview preflight MUST fail when dist/index.html is missing even if vite.js exists
  const unbuiltViteDir = fs.mkdtempSync(path.join(tempRoot, 'unbuilt-vite-'));
  const fakeViteBinDir = path.join(unbuiltViteDir, 'node_modules', 'vite', 'bin');
  fs.mkdirSync(fakeViteBinDir, { recursive: true });
  fs.writeFileSync(path.join(fakeViteBinDir, 'vite.js'), '// stub\n', 'utf8');

  const unbuiltPort = await getFreePort();
  const viteCtrl = createControlCenterServer({
    apps: [
      {
        id: 'unbuilt-vite',
        name: 'Unbuilt Vite App',
        version: 'v3',
        port: unbuiltPort,
        cwd: unbuiltViteDir,
        command: process.execPath,
        args: ['node_modules/vite/bin/vite.js', 'preview', '--port', String(unbuiltPort), '--host', '127.0.0.1'],
        isVitePreview: true,
        env: {},
        displayCommand: 'npx vite preview',
        tagline: 'Unbuilt',
        highlights: 'Vite',
      },
    ],
    presets: [],
  });
  await new Promise((resolve) => viteCtrl.server.listen(0, '127.0.0.1', resolve));
  const viteUrl = `http://127.0.0.1:${viteCtrl.server.address().port}`;
  try {
    const res = await fetch(`${viteUrl}/api/apps/unbuilt-vite/start`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    assert.equal(res.status, 500);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.match(data.error, /dist\/index\.html/i);
  } finally {
    await viteCtrl.stopAllManaged();
    await new Promise((resolve) => viteCtrl.server.close(resolve));
  }
});

test('CC-05: Cached icons, resilient mission-status.json, parseTasklistCsvRamMb, and strictly non-secret quota', async () => {
  // 1. All 8 icons served HTTP 200 image/* and cached in memory
  for (const app of APPS) {
    const res = await fetch(`${baseUrl}/icons/${app.id}`);
    assert.equal(res.status, 200, `Icon failed for ${app.id}`);
    assert.match(res.headers.get('content-type') || '', /^image\//i);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(buf.length > 100);
  }
  assert.equal(ctrl.getIconCacheSize(), 8, 'All 8 allowlisted icons should be cached in memory');

  for (const bad of ['nonexistent', '../server.mjs', '..%2Fserver.mjs', 'dentobot-glassbox/extra']) {
    const res = await fetch(`${baseUrl}/icons/${bad}`);
    assert.equal(res.status, 404, `Expected 404 for /icons/${bad}`);
  }

  // 2. parseTasklistCsvRamMb
  const sampleCsv = [
    '"node.exe","8996","Console","1","53,004 K"',
    '"node.exe","25568","Console","1","70,156 K"',
    'INFO: No tasks are running which match the specified criteria.',
  ].join('\r\n');
  const parsed = parseTasklistCsvRamMb(sampleCsv);
  assert.equal(parsed.get(8996), 52);
  assert.equal(parsed.get(25568), 69);
  assert.equal(parsed.size, 2);

  // 3. mission-status.json valid + resilient against mid-write corrupt JSON
  const msRes = await fetch(`${baseUrl}/api/mission-status`);
  assert.equal(msRes.status, 200);
  const msData = await msRes.json();
  assert.equal(Array.isArray(msData.projects), true);
  assert.equal(msData.projects.length, 8);

  const corruptMsPath = path.join(tempRoot, 'corrupt-mission-status.json');
  fs.writeFileSync(corruptMsPath, '{"projects": [truncated', 'utf8');
  const corruptCtrl = createControlCenterServer({ missionStatusFilePath: corruptMsPath });
  await new Promise((resolve) => corruptCtrl.server.listen(0, '127.0.0.1', resolve));
  try {
    const r = await fetch(`http://127.0.0.1:${corruptCtrl.server.address().port}/api/mission-status`);
    assert.equal(r.status, 503, 'Corrupt mid-write mission-status.json must return 503, not uncaught 500');
  } finally {
    await new Promise((resolve) => corruptCtrl.server.close(resolve));
  }

  // 4. Quota strictly non-secret + missing file fallback
  assert.deepEqual(readSafeQuota('C:\\Users\\tarun\\nonexistent-quota-file-xyz.json'), { available: false });
  const qRes = await fetch(`${baseUrl}/api/quota`);
  assert.equal(qRes.status, 200);
  const qData = await qRes.json();
  const qRaw = JSON.stringify(qData);
  assert.equal(qRaw.includes('@'), false, 'Quota output must never expose emails');
  assert.equal(/(token|secret|cookie|password|bearer|authorization)/i.test(qRaw), false);

  // 5. Presets structure check
  assert.equal(PRESETS.length, 3);
  const pRes = await fetch(`${baseUrl}/api/presets`);
  assert.equal(pRes.status, 200);
  const pData = await pRes.json();
  assert.deepEqual(
    pData.presets.map((p) => p.id),
    ['gaming', 'morning', 'lab'],
  );
});

test('Real workspace shruti-studio lifecycle on guaranteed non-colliding port (Start -> Telemetry -> HTTP 200 -> Logs -> Graceful Stop)', async () => {
  const freePort = await getFreePort();
  const shrutiTemplate = APPS.find((a) => a.id === 'shruti-studio');
  assert.ok(shrutiTemplate);

  const shrutiCtrl = createControlCenterServer({
    apps: [
      {
        ...shrutiTemplate,
        port: freePort,
        env: { PORT: String(freePort), HOST: '127.0.0.1' },
      },
    ],
    presets: [],
  });

  await new Promise((resolve) => shrutiCtrl.server.listen(0, '127.0.0.1', resolve));
  const shrutiUrl = `http://127.0.0.1:${shrutiCtrl.server.address().port}`;

  try {
    const startRes = await fetch(`${shrutiUrl}/api/apps/shruti-studio/start`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    const startData = await startRes.json();
    assert.equal(startRes.status, 200, `Start failed: ${JSON.stringify(startData)}`);
    assert.equal(startData.ok, true);
    assert.equal(startData.app.status, 'running');
    assert.equal(startData.app.managed, true);
    assert.equal(startData.app.bindHost, '127.0.0.1');
    assert.ok(Number.isInteger(startData.pid) && startData.pid > 0);

    // Live telemetry check (real Windows tasklist RAM MB)
    const appsRes = await fetch(`${shrutiUrl}/api/apps`);
    const appsData = await appsRes.json();
    const liveApp = appsData.apps[0];
    assert.equal(liveApp.status, 'running');
    assert.equal(liveApp.managed, true);
    assert.ok(typeof liveApp.uptimeSec === 'number' && liveApp.uptimeSec >= 0);
    if (process.platform === 'win32') {
      assert.equal(typeof liveApp.ramMb, 'number', `Expected numeric ramMb on Windows, got ${liveApp.ramMb}`);
      assert.ok(liveApp.ramMb > 0);
      assert.ok(appsData.totalRamMb >= liveApp.ramMb);
    }

    // Direct HTTP 200 check
    const appRes = await fetch(`http://127.0.0.1:${freePort}/`);
    assert.equal(appRes.status, 200);
    const appHtml = await appRes.text();
    assert.match(appHtml, /<html|<!doctype html/i);

    // Logs check
    const logsRes = await fetch(`${shrutiUrl}/api/apps/shruti-studio/logs`);
    const logsData = await logsRes.json();
    assert.equal(logsData.ok, true);
    assert.ok(Array.isArray(logsData.lines) && logsData.lines.length > 0);

    // Graceful Stop
    const stopRes = await fetch(`${shrutiUrl}/api/apps/shruti-studio/stop`, {
      method: 'POST',
      headers: CSRF_HEADERS,
    });
    const stopData = await stopRes.json();
    assert.equal(stopRes.status, 200, `Stop failed: ${JSON.stringify(stopData)}`);
    assert.equal(stopData.ok, true);
    assert.equal(stopData.app.status, 'stopped');
    assert.equal(stopData.app.ramMb, null);
    assert.equal(await probeTcpPort(freePort, 250), false, 'Free port must be closed after Stop');
  } finally {
    await shrutiCtrl.stopAllManaged();
    await new Promise((resolve) => shrutiCtrl.server.close(resolve));
  }
});
