import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const DEFAULT_QUOTA_FILE = 'C:\\Users\\tarun\\.codex-switcher\\antigravity-last-known.json';
const DEFAULT_MISSION_STATUS_FILE = path.join(WORKSPACE_ROOT, 'mission-status.json');

export const MAX_LOG_LINES = 40;
export const PORT_PROBE_TIMEOUT_MS = 250;
export const START_WAIT_TIMEOUT_MS = 5000;
export const STOP_WAIT_TIMEOUT_MS = 2500;
export const GRACEFUL_STOP_WINDOW_MS = 800;
export const RAM_SAMPLE_TIMEOUT_MS = 2000;
export const RAM_CACHE_TTL_MS = 1200;
export const RAM_FAILURE_BACKOFF_MS = 4000;
export const CSRF_HEADER_NAME = 'x-control-center-request';
export const CSRF_HEADER_VALUE = '1';

const MAX_JSON_BODY_BYTES = 8192;

const ICON_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/**
 * Lightweight ESM preload hook injected ONLY into managed Node.js child processes
 * spawned by Control Center. Enables genuine graceful SIGTERM delivery on Windows
 * (for SQLite WAL checkpointing on merit-gg-india / log-pose / zeroframe) and
 * automatic self-termination if the Control Center IPC channel disconnects unexpectedly
 * (e.g., Windows console 'X' close / hard parent crash).
 */
const GRACEFUL_SHUTDOWN_HOOK_SRC = `
if (typeof process.send === 'function') {
  let triggered = false;
  const trigger = (sig) => {
    if (triggered) return;
    triggered = true;
    if (process.listenerCount(sig) > 0) {
      process.emit(sig, sig);
    } else if (process.listenerCount('SIGINT') > 0) {
      process.emit('SIGINT', 'SIGINT');
    } else {
      process.exit(0);
    }
  };
  process.on('message', (msg) => {
    if (msg && msg.type === 'control-center:shutdown') {
      trigger(msg.signal || 'SIGTERM');
    }
  });
  process.on('disconnect', () => {
    trigger('SIGTERM');
  });
  process.channel?.unref?.();
}
`;

const GRACEFUL_SHUTDOWN_HOOK_URL =
  'data:text/javascript;base64,' + Buffer.from(GRACEFUL_SHUTDOWN_HOOK_SRC, 'utf8').toString('base64');

/**
 * Verified registry of all 8 local projects (v3 hardened).
 * ALL 8 apps default safely to loopback 127.0.0.1.
 * Mobile-companion apps (log-pose, grand-line-stream-kit, dawn-rider-chennai)
 * expose an explicit opt-in LAN (0.0.0.0) toggle + QR URL in the Control Center UI.
 */
export const APPS = [
  {
    id: 'dentobot-glassbox',
    name: 'DentoBot Glass-Box',
    version: 'v3',
    port: 4173,
    cwd: path.join(WORKSPACE_ROOT, 'dentobot-glassbox'),
    command: process.execPath,
    args: ['node_modules/vite/bin/vite.js', 'preview', '--port', '4173', '--host', '127.0.0.1', '--strictPort'],
    preflightFiles: ['node_modules/vite/bin/vite.js', 'dist/index.html'],
    isVitePreview: true,
    env: {},
    supportsLan: false,
    displayCommand: 'npx vite preview --port 4173 --host 127.0.0.1 --strictPort',
    iconPath: path.join(WORKSPACE_ROOT, 'dentobot-glassbox', 'public', 'images', 'dentobot-hero.jpg'),
    tagline: 'Glass-box dental kinematics keynote & 5 explorable math labs',
    highlights: '3D Kinematics + Labs',
  },
  {
    id: 'log-pose',
    name: 'Log Pose',
    version: 'v3',
    port: 4242,
    cwd: path.join(WORKSPACE_ROOT, 'log-pose', 'server'),
    command: process.execPath,
    args: ['dist/index.js'],
    preflightFiles: ['dist/index.js'],
    env: { PORT: '4242', HOST: '127.0.0.1' },
    supportsLan: true,
    lanEnvKey: 'HOST',
    displayCommand: 'node dist/index.js',
    iconPath: path.join(WORKSPACE_ROOT, 'log-pose', 'client', 'public', 'images', 'icon-192.png'),
    tagline: 'Personal Grand Line compass, focus timer & Web Push habit tracker',
    highlights: 'SQLite + PWA Push + Bridge',
    bridgePeer: 'dawn-rider-chennai',
  },
  {
    id: 'zeroframe',
    name: 'ZeroFrame',
    version: 'v3',
    port: 4410,
    cwd: path.join(WORKSPACE_ROOT, 'zeroframe', 'controller'),
    command: process.execPath,
    args: ['dist/src/index.js'],
    preflightFiles: ['dist/src/index.js'],
    env: { ZEROFRAME_PORT: '4410', ZEROFRAME_HOST: '127.0.0.1', ZEROFRAME_BACKEND: 'auto' },
    supportsLan: false,
    displayCommand: 'node dist/src/index.js',
    iconPath: path.join(WORKSPACE_ROOT, 'zeroframe', 'studio', 'public', 'images', 'icon-192.png'),
    tagline: 'Zero-overhead 320 Hz clip studio, OBS replay daemon & hype scanner',
    highlights: 'Clip Studio + OBS Bridge',
  },
  {
    id: 'hammonds-arena',
    name: "#1 Hammond's Arena",
    version: 'v3',
    port: 4174,
    cwd: path.join(WORKSPACE_ROOT, 'hammonds-arena'),
    command: process.execPath,
    args: ['node_modules/vite/bin/vite.js', 'preview', '--port', '4174', '--host', '127.0.0.1', '--strictPort'],
    preflightFiles: ['node_modules/vite/bin/vite.js', 'dist/index.html'],
    isVitePreview: true,
    env: {},
    supportsLan: false,
    displayCommand: 'npx vite preview --port 4174 --host 127.0.0.1 --strictPort',
    iconPath: path.join(WORKSPACE_ROOT, 'assets', 'icons', 'hammonds-arena-192.png'),
    tagline: 'Wrecking Ball physics sandbox, grapple tech drills & arena lab',
    highlights: 'Physics Grapple Lab',
  },
  {
    id: 'shruti-studio',
    name: '#2 Shruti Studio',
    version: 'v2',
    port: 4244,
    cwd: path.join(WORKSPACE_ROOT, 'shruti-studio'),
    command: process.execPath,
    args: ['scripts/serve-dist.mjs'],
    preflightFiles: ['scripts/serve-dist.mjs', 'dist/index.html'],
    env: { PORT: '4244', HOST: '127.0.0.1' },
    supportsLan: false,
    displayCommand: 'node scripts/serve-dist.mjs',
    iconPath: path.join(WORKSPACE_ROOT, 'assets', 'icons', 'shruti-studio-192.png'),
    tagline: 'Carnatic shruti box, tanpura drone, swara trainer & raga studio',
    highlights: 'Web Audio + Swaras',
  },
  {
    id: 'grand-line-stream-kit',
    name: '#3 Grand Line Stream Kit',
    version: 'v2',
    port: 4246,
    cwd: path.join(WORKSPACE_ROOT, 'grand-line-stream-kit', 'server'),
    command: process.execPath,
    args: ['dist/index.js'],
    preflightFiles: ['dist/index.js'],
    env: { PORT: '4246', HOST: '127.0.0.1' },
    supportsLan: true,
    lanEnvKey: 'HOST',
    displayCommand: 'node dist/index.js',
    iconPath: path.join(WORKSPACE_ROOT, 'grand-line-stream-kit', 'client', 'public', 'images', 'scene-starting.jpg'),
    tagline: 'Director studio, 60 fps OBS browser overlays & phone Stream Deck',
    highlights: 'OBS Overlay + Phone Deck',
  },
  {
    id: 'merit-gg-india',
    name: '#4 Merit.gg India',
    version: 'v2',
    port: 4248,
    cwd: path.join(WORKSPACE_ROOT, 'merit-gg-india', 'server'),
    command: process.execPath,
    args: ['dist/src/index.js'],
    preflightFiles: ['dist/src/index.js'],
    env: { PORT: '4248', HOST: '127.0.0.1' },
    supportsLan: false,
    displayCommand: 'node dist/src/index.js',
    iconPath: path.join(WORKSPACE_ROOT, 'assets', 'icons', 'merit-gg-india-192.png'),
    tagline: 'Zero-politics Indian esports Glicko-2 ladder, blind tryouts & PUGs',
    highlights: 'SQLite WAL + Glicko-2',
  },
  {
    id: 'dawn-rider-chennai',
    name: '#6 Dawn Rider Chennai',
    version: 'v3',
    port: 4175,
    cwd: path.join(WORKSPACE_ROOT, 'dawn-rider-chennai'),
    command: process.execPath,
    args: ['node_modules/vite/bin/vite.js', 'preview', '--port', '4175', '--host', '127.0.0.1', '--strictPort'],
    preflightFiles: ['node_modules/vite/bin/vite.js', 'dist/index.html'],
    isVitePreview: true,
    env: {},
    supportsLan: true,
    lanHostArg: true,
    displayCommand: 'npx vite preview --port 4175 --host 127.0.0.1 --strictPort',
    iconPath: path.join(WORKSPACE_ROOT, 'assets', 'icons', 'dawn-rider-chennai-192.png'),
    tagline: 'Chennai sunrise cycling tracker, ECR routes & ACL comeback planner',
    highlights: 'Offline PWA + ACL Rehab + Bridge',
    bridgePeer: 'log-pose',
  },
];

/**
 * 1-Click Ecosystem Launch Presets.
 */
export const PRESETS = [
  {
    id: 'gaming',
    name: 'Gaming & Stream Mode',
    icon: '🎮',
    description: 'ZeroFrame clip studio, Grand Line Stream Kit overlays & Hammond’s Arena',
    appIds: ['zeroframe', 'grand-line-stream-kit', 'hammonds-arena'],
  },
  {
    id: 'morning',
    name: 'Morning Routine Mode',
    icon: '🌅',
    description: 'Log Pose habits + Dawn Rider Chennai ride tracker (Dawn Rider → Log Pose Bridge)',
    appIds: ['log-pose', 'dawn-rider-chennai'],
  },
  {
    id: 'lab',
    name: 'Lab Demo Mode',
    icon: '🔬',
    description: 'DentoBot Glass-Box 3D surgical kinematics + Log Pose companion',
    appIds: ['dentobot-glassbox', 'log-pose'],
  },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Detects non-internal IPv4 addresses on this machine for opt-in LAN / QR sharing.
 * Prioritizes standard Wi-Fi / Ethernet RFC1918 subnets over virtual adapters.
 */
export function getLanIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    const lowerName = name.toLowerCase();
    const isVirtual = /(vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|tailscale|zerotier)/i.test(lowerName);
    for (const entry of list) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const addr = entry.address;
      if (!addr || addr.startsWith('169.254.')) continue;

      let score = 0;
      if (!isVirtual) score += 20;
      if (/^192\.168\./.test(addr)) score += 10;
      else if (/^10\./.test(addr)) score += 8;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score += 6;
      if (/(wi-?fi|wlan|ethernet)/i.test(lowerName)) score += 5;

      candidates.push({ addr, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const ordered = [];
  for (const c of candidates) {
    if (!seen.has(c.addr)) {
      seen.add(c.addr);
      ordered.push(c.addr);
    }
  }
  return ordered;
}

/**
 * Validates that an HTTP Host header is strictly loopback (127.0.0.1, localhost, or [::1])
 * and matches the server's listening port (blocking DNS rebinding attacks).
 */
export function isLoopbackHostHeader(hostHeader, expectedPort = null) {
  if (typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim();
  if (!trimmed) return false;

  const match = trimmed.match(/^(\[::1\]|127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i);
  if (!match) return false;

  const portPart = match[2];
  if (expectedPort !== null && expectedPort !== undefined) {
    const actualPort = portPart ? Number(portPart) : 80;
    if (actualPort !== Number(expectedPort)) return false;
  } else if (portPart) {
    const portNum = Number(portPart);
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return false;
  }

  return true;
}

/**
 * Validates that an Origin or Referer URL strictly points to loopback on the same port.
 */
export function isValidLoopbackOrigin(originOrReferer, expectedPort = null) {
  if (typeof originOrReferer !== 'string') return false;
  const trimmed = originOrReferer.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') {
    return false;
  }

  if (expectedPort !== null && expectedPort !== undefined) {
    const actualPort = url.port ? Number(url.port) : 80;
    if (actualPort !== Number(expectedPort)) return false;
  }

  return true;
}

/**
 * Probes a single TCP host:port with strict timeout.
 */
function probeTcpHost(host, port, timeoutMs = PORT_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let socket;
    try {
      socket = net.createConnection({ host, port });
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/**
 * Fast dual-stack TCP port probe checking both IPv4 127.0.0.1 and IPv6 ::1 cleanly.
 * Resolves `true` immediately as soon as either loopback family accepts a connection.
 */
export function probeTcpPort(port, timeoutMs = PORT_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const hosts = ['127.0.0.1', '::1'];
    const sockets = [];
    let settled = false;
    let remaining = hosts.length;

    const cleanup = () => {
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
    };

    const onSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(true);
    };

    const onFailure = () => {
      if (settled) return;
      remaining -= 1;
      if (remaining <= 0) {
        settled = true;
        cleanup();
        resolve(false);
      }
    };

    for (const host of hosts) {
      let socket;
      try {
        socket = net.createConnection({ host, port });
      } catch {
        onFailure();
        continue;
      }
      sockets.push(socket);
      let done = false;
      const failOnce = () => {
        if (done) return;
        done = true;
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        onFailure();
      };
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => {
        if (done) return;
        done = true;
        onSuccess();
      });
      socket.once('timeout', failOnce);
      socket.once('error', failOnce);
    }
  });
}

/**
 * Checks app preflight artifacts before spawning:
 * - working directory exists
 * - entrypoint script exists
 * - all preflight files (including `dist/index.html` on Vite preview apps) exist
 */
export function checkAppPreflight(app) {
  if (!app || typeof app !== 'object') {
    return { ok: false, error: 'Invalid app configuration.' };
  }
  if (!app.cwd || !fs.existsSync(app.cwd)) {
    return { ok: false, error: `Working directory missing: ${app.cwd}` };
  }

  const requiredSet = new Set();
  if (Array.isArray(app.args) && app.args[0]) {
    requiredSet.add(app.args[0]);
  }
  if (Array.isArray(app.preflightFiles)) {
    for (const rel of app.preflightFiles) {
      if (rel) requiredSet.add(rel);
    }
  }
  // Automatically enforce dist/index.html preflight for any Vite preview app
  const isVite =
    Boolean(app.isVitePreview) ||
    (Array.isArray(app.args) &&
      app.args.some((a) => typeof a === 'string' && a.includes('vite')) &&
      app.args.includes('preview'));
  if (isVite) {
    requiredSet.add('dist/index.html');
  }

  for (const rel of requiredSet) {
    const fullPath = path.resolve(app.cwd, rel);
    if (!fs.existsSync(fullPath)) {
      const isDistHtml = rel.replace(/\\/g, '/').endsWith('dist/index.html');
      const hint = isDistHtml
        ? `Built Vite bundle missing (${rel}): ${fullPath} — run npm run build first.`
        : `Required entrypoint missing (${rel}): ${fullPath}`;
      return { ok: false, error: hint, missingPath: fullPath };
    }
  }

  return { ok: true };
}

/**
 * Parses Windows `tasklist /FO CSV /NH` output into a Map<pid, ramMb>.
 * Example line: "node.exe","25568","Console","1","70,156 K"
 */
export function parseTasklistCsvRamMb(csvOutput) {
  const ramByPid = new Map();
  if (typeof csvOutput !== 'string' || !csvOutput.trim()) return ramByPid;

  for (const rawLine of csvOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const matches = line.match(/"([^"]*)"/g);
    if (!matches || matches.length < 5) continue;
    const fields = matches.map((part) => part.slice(1, -1));
    const pid = Number(fields[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const kbDigits = fields[4].replace(/[^\d]/g, '');
    if (!kbDigits) continue;
    const kb = Number(kbDigits);
    if (!Number.isFinite(kb) || kb <= 0) continue;
    ramByPid.set(pid, Math.max(1, Math.round(kb / 1024)));
  }

  return ramByPid;
}

/**
 * Non-blocking Windows working-set RAM sampler for managed Node.js PIDs.
 * Returns `{ ok: true, map }` on success or `{ ok: false, map: null }` on error/timeout
 * so callers can retain last-known-good RAM values instead of wiping to 0 MB.
 */
function sampleNodeProcessesRamMb() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: true, map: new Map() });
      return;
    }
    const imageName = path.basename(process.execPath) || 'node.exe';
    execFile(
      'tasklist',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: RAM_SAMPLE_TIMEOUT_MS },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') {
          resolve({ ok: false, map: null });
          return;
        }
        resolve({ ok: true, map: parseTasklistCsvRamMb(stdout) });
      },
    );
  });
}

/**
 * Locale-independent parser for Windows `netstat -ano` output.
 * Identifies TCP listening sockets by checking the Foreign Address column
 * (`0.0.0.0:0`, `[::]:0`, or `*:*`) rather than English-only `'LISTENING'`.
 * Handles both IPv4 (`127.0.0.1:4173`, `0.0.0.0:4242`) and IPv6 (`[::1]:4173`, `[::]:4173`).
 */
export function parseNetstatListeningPids(stdout, port, excludePid = process.pid) {
  const pids = new Set();
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const targetPort = Number(port);
  if (!Number.isInteger(targetPort) || targetPort <= 0) return [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    const proto = cols[0].toUpperCase();
    if (proto !== 'TCP' && proto !== 'TCPV6') continue;

    const localAddr = cols[1];
    const foreignAddr = cols[2];
    const pid = Number(cols[cols.length - 1]);

    // Locale-independent listening check: TCP listeners always have zero foreign endpoint
    const isZeroForeign =
      foreignAddr === '0.0.0.0:0' ||
      foreignAddr === '[::]:0' ||
      foreignAddr === '*:*' ||
      foreignAddr === '0.0.0.0:*' ||
      foreignAddr === '[::]:*';
    if (!isZeroForeign) continue;

    const lastColon = localAddr.lastIndexOf(':');
    if (lastColon === -1) continue;
    const localPort = Number(localAddr.slice(lastColon + 1));
    if (localPort !== targetPort) continue;

    if (Number.isInteger(pid) && pid > 4 && pid !== excludePid) {
      pids.add(pid);
    }
  }

  return [...pids];
}

/**
 * Finds listening PIDs bound to a specific TCP port on Windows via `netstat -ano`
 * (covers both IPv4 and IPv6 without assuming English locale strings).
 */
function findListeningPidsForPort(port) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
    execFile('netstat', ['-ano'], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(parseNetstatListeningPids(stdout, port, process.pid));
    });
  });
}

/**
 * Verifies whether an external process's executable name and command line belong
 * to the configured app inside this workspace. Fails CLOSED when commandLine is
 * missing, inaccessible, or outside workspaceRoot.
 */
export function isWorkspaceCommandLine(procName, commandLine, app, workspaceRoot = WORKSPACE_ROOT) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) return false;
  if (!app || !workspaceRoot) return false;

  const isWin = process.platform === 'win32';
  const norm = (str) => {
    const unified = String(str).replace(/\\/g, '/');
    return isWin ? unified.toLowerCase() : unified;
  };

  if (procName) {
    const actualExe = norm(path.basename(procName));
    const expectedExe = norm(path.basename(app.command || process.execPath));
    const allowedExes = new Set([expectedExe, 'node.exe', 'node']);
    if (!allowedExes.has(actualExe)) return false;
  }

  const normCmd = norm(commandLine);
  const normRoot = norm(path.resolve(workspaceRoot)).replace(/\/+$/, '');
  if (!normRoot || !normCmd.includes(normRoot)) {
    return false;
  }

  const normCwd = app.cwd ? norm(path.resolve(app.cwd)).replace(/\/+$/, '') : '';
  const normEntry =
    app.cwd && Array.isArray(app.args) && app.args[0]
      ? norm(path.resolve(app.cwd, app.args[0]))
      : '';
  const normId = app.id ? norm(app.id) : '';

  return Boolean(
    (normCwd && normCmd.includes(normCwd)) ||
    (normEntry && normCmd.includes(normEntry)) ||
    (normId && normCmd.includes(`/${normId}`)),
  );
}

/**
 * Queries OS process metadata (Name, CommandLine) for a PID to verify workspace ownership
 * before any confirmed external termination.
 */
function inspectProcessMetadata(pid) {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
      resolve(null);
      return;
    }
    if (process.platform === 'win32') {
      const psScript = `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object ProcessId, Name, CommandLine | ConvertTo-Json -Compress`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, timeout: 3000 },
        (err, stdout) => {
          if (err || !stdout || !stdout.trim()) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(stdout.trim());
            const rec = Array.isArray(parsed) ? parsed[0] : parsed;
            if (!rec || typeof rec !== 'object') {
              resolve(null);
              return;
            }
            resolve({
              pid: Number(rec.ProcessId) || pid,
              name: typeof rec.Name === 'string' ? rec.Name : '',
              commandLine: typeof rec.CommandLine === 'string' ? rec.CommandLine : '',
            });
          } catch {
            resolve(null);
          }
        },
      );
      return;
    }

    execFile('ps', ['-p', String(pid), '-o', 'comm=,args='], { timeout: 2000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) {
        resolve(null);
        return;
      }
      const line = stdout.trim();
      const firstSpace = line.indexOf(' ');
      const name = firstSpace === -1 ? line : line.slice(0, firstSpace);
      const commandLine = firstSpace === -1 ? line : line.slice(firstSpace + 1).trim();
      resolve({ pid, name, commandLine });
    });
  });
}

/**
 * Attempts soft/non-forced termination first (used for external or non-IPC processes).
 */
function softTerminateProcess(pid) {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      resolve(false);
      return;
    }
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T'], { windowsHide: true, timeout: 2000 }, (err) => {
        resolve(!err);
      });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
        resolve(true);
      } catch {
        resolve(false);
      }
    }
  });
}

/**
 * Kills a PID and its entire process tree forcefully as escalation after graceful window expires.
 */
function killProcessTree(pid) {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      resolve(false);
      return;
    }
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 3000 }, (err) => {
        resolve(!err);
      });
    } else {
      try {
        process.kill(pid, 'SIGKILL');
        resolve(true);
      } catch {
        resolve(false);
      }
    }
  });
}

function clamp01(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(0, Math.min(1, val));
}

function roundPct(fraction) {
  const clamped = clamp01(fraction);
  if (clamped === null) return null;
  return Math.round(clamped * 1000) / 10;
}

function safeIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

function extractModelQuota(modelObj) {
  if (!modelObj || typeof modelObj !== 'object') return null;

  const fiveHourSrc = modelObj.five_hour && typeof modelObj.five_hour === 'object'
    ? modelObj.five_hour
    : modelObj;
  const weeklySrc = modelObj.weekly && typeof modelObj.weekly === 'object'
    ? modelObj.weekly
    : null;

  const fiveHourPct = roundPct(fiveHourSrc.remaining_fraction);
  const weeklyPct = weeklySrc ? roundPct(weeklySrc.remaining_fraction) : null;

  if (fiveHourPct === null && weeklyPct === null) return null;

  return {
    fiveHour: fiveHourPct === null
      ? null
      : {
          remainingPct: fiveHourPct,
          resetAt: safeIsoTimestamp(fiveHourSrc.reset_time),
        },
    weekly: weeklyPct === null
      ? null
      : {
          remainingPct: weeklyPct,
          resetAt: safeIsoTimestamp(weeklySrc.reset_time),
        },
  };
}

function parseSafeQuotaRaw(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { available: false };
  }

  const candidates = Object.values(parsed).filter(
    (entry) => entry && typeof entry === 'object' && entry.quotas && typeof entry.quotas === 'object',
  );
  if (candidates.length === 0) {
    return { available: false };
  }

  // Prefer entries that include both five_hour and weekly quota buckets, newest first.
  const scored = candidates
    .map((entry) => {
      const g = entry.quotas['gemini-4-neon-high'];
      const c = entry.quotas['claude-opus-5-5-high'];
      const hasBuckets = Boolean((g?.five_hour && g?.weekly) || (c?.five_hour && c?.weekly));
      const hasModels = Boolean(g || c);
      const ts = Date.parse(entry.checked_at || '') || 0;
      return { entry, hasBuckets, hasModels, ts };
    })
    .filter((item) => item.hasModels)
    .sort((a, b) => {
      if (a.hasBuckets !== b.hasBuckets) return a.hasBuckets ? -1 : 1;
      return b.ts - a.ts;
    });

  if (scored.length === 0) {
    return { available: false };
  }

  const chosen = scored[0].entry;
  const gemini = extractModelQuota(chosen.quotas['gemini-4-neon-high']);
  const claude = extractModelQuota(chosen.quotas['claude-opus-5-5-high']);

  if (!gemini && !claude) {
    return { available: false };
  }

  return {
    available: true,
    label: 'A7',
    checkedAt: safeIsoTimestamp(chosen.checked_at),
    models: {
      'gemini-4-neon-high': gemini,
      'claude-opus-5-5-high': claude,
    },
  };
}

/**
 * Synchronous read-only, strictly non-secret A7 quota reader (kept exported for direct unit tests).
 * NEVER exposes tokens, emails, account keys, or raw file contents.
 */
export function readSafeQuota(quotaFilePath = DEFAULT_QUOTA_FILE) {
  try {
    if (!quotaFilePath || !fs.existsSync(quotaFilePath)) {
      return { available: false };
    }
    const raw = fs.readFileSync(quotaFilePath, 'utf8');
    return parseSafeQuotaRaw(raw);
  } catch {
    return { available: false };
  }
}

/**
 * Asynchronous read-only, strictly non-secret A7 quota reader for the HTTP request path.
 */
export async function readSafeQuotaAsync(quotaFilePath = DEFAULT_QUOTA_FILE) {
  try {
    if (!quotaFilePath) return { available: false };
    const raw = await fsp.readFile(quotaFilePath, 'utf8');
    return parseSafeQuotaRaw(raw);
  } catch {
    return { available: false };
  }
}

function sendJson(res, statusCode, payload, pretty = false) {
  const body = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      return { ok: false, statusCode: 413, error: 'Request body too large.' };
    }
    chunks.push(chunk);
  }

  if (total === 0) {
    return { ok: true, data: {} };
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return { ok: true, data: {} };
  }

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, statusCode: 400, error: 'JSON body must be an object.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, statusCode: 400, error: 'Malformed JSON body.' };
  }
}

function buildLaunchArgsAndEnv(app, bindLan) {
  const args = Array.isArray(app.args) ? [...app.args] : [];
  const env = { ...(app.env || {}) };
  const bindHost = bindLan ? '0.0.0.0' : '127.0.0.1';

  if (app.supportsLan) {
    if (app.lanEnvKey) {
      env[app.lanEnvKey] = bindHost;
    }
    if (app.lanHostArg) {
      const hostIdx = args.indexOf('--host');
      if (hostIdx !== -1 && hostIdx + 1 < args.length) {
        args[hostIdx + 1] = bindHost;
      } else {
        args.push('--host', bindHost);
      }
    }
  }

  return { args, env, bindHost };
}

export function createControlCenterServer(options = {}) {
  const appsList = Array.isArray(options.apps) ? options.apps : APPS;
  const appMap = new Map(appsList.map((app) => [app.id, app]));
  const allowedIcons = new Map(
    appsList.filter((app) => app.iconPath).map((app) => [app.id, app.iconPath]),
  );

  const presetsList = Array.isArray(options.presets) ? options.presets : PRESETS;
  const presetMap = new Map(presetsList.map((preset) => [preset.id, preset]));

  const workspaceRoot = options.workspaceRoot ?? WORKSPACE_ROOT;
  const quotaFilePath = options.quotaFilePath ?? DEFAULT_QUOTA_FILE;
  const missionStatusFilePath = options.missionStatusFilePath ?? DEFAULT_MISSION_STATUS_FILE;
  const indexHtmlPath = options.indexHtmlPath ?? path.join(__dirname, 'index.html');

  const ramSampler = typeof options.ramSampler === 'function' ? options.ramSampler : sampleNodeProcessesRamMb;
  const ramCacheTtlMs = options.ramCacheTtlMs ?? RAM_CACHE_TTL_MS;
  const ramFailureBackoffMs = options.ramFailureBackoffMs ?? RAM_FAILURE_BACKOFF_MS;
  const startWaitTimeoutMs = options.startWaitTimeoutMs ?? START_WAIT_TIMEOUT_MS;
  const stopWaitTimeoutMs = options.stopWaitTimeoutMs ?? STOP_WAIT_TIMEOUT_MS;
  const gracefulStopWindowMs = options.gracefulStopWindowMs ?? GRACEFUL_STOP_WINDOW_MS;
  const processInspector = typeof options.processInspector === 'function'
    ? options.processInspector
    : inspectProcessMetadata;

  // Managed runtime state per app ID
  const managed = new Map();
  const logsByApp = new Map(appsList.map((app) => [app.id, []]));
  const currentGenByApp = new Map();
  const bindLanPrefs = new Map(appsList.map((app) => [app.id, false]));

  // Coalesced single-flight start/stop state + Stop-All gate
  const inFlightStarts = new Map();
  const inFlightStops = new Map();
  let launchGenerationSeq = 0;
  let stopAllActive = false;
  let stopAllInFlight = null;

  // Resilient RAM cache with failure backoff (never wipes to 0 MB on timeout/error)
  let ramCache = { fetchedAt: 0, lastFailureAt: 0, map: new Map(), stale: false };
  let ramInFlight = null;

  // In-memory async icon cache + deduplicated cold reads
  const iconCache = new Map();
  const iconReadsInFlight = new Map();

  // Cached last-known-good mission-status.json for resilient mid-write reads
  let lastKnownMissionStatus = null;

  async function getRamMapForPids(pids) {
    if (!pids || pids.length === 0) {
      return new Map();
    }
    const now = Date.now();

    // Enforce failure cooldown so tasklist timeouts never trigger a spawn storm
    if (ramCache.lastFailureAt > 0 && now - ramCache.lastFailureAt < ramFailureBackoffMs) {
      return ramCache.map;
    }

    // Enforce normal TTL cache unconditionally (no allPidsInCache bypass)
    if (ramCache.fetchedAt > 0 && now - ramCache.fetchedAt < ramCacheTtlMs) {
      return ramCache.map;
    }

    if (!ramInFlight) {
      ramInFlight = Promise.resolve()
        .then(() => ramSampler(pids))
        .then((result) => {
          const sampledAt = Date.now();
          const validResult =
            result && typeof result === 'object' && result.ok === true && result.map instanceof Map;
          if (validResult) {
            ramCache = {
              fetchedAt: sampledAt,
              lastFailureAt: 0,
              map: result.map,
              stale: false,
            };
          } else {
            // Retain last-known-good map and engage failure backoff
            ramCache = {
              fetchedAt: ramCache.fetchedAt,
              lastFailureAt: sampledAt,
              map: ramCache.map,
              stale: true,
            };
          }
          return ramCache.map;
        })
        .catch(() => {
          ramCache = {
            fetchedAt: ramCache.fetchedAt,
            lastFailureAt: Date.now(),
            map: ramCache.map,
            stale: true,
          };
          return ramCache.map;
        })
        .finally(() => {
          ramInFlight = null;
        });
    }

    return ramInFlight;
  }

  function appendLog(appId, stream, chunk) {
    const buffer = logsByApp.get(appId);
    if (!buffer) return;
    const text = String(chunk).replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
    for (const line of lines) {
      const trimmed = line.trimEnd();
      if (!trimmed) continue;
      buffer.push(`[${stamp}] [${stream}] ${trimmed}`);
      if (buffer.length > MAX_LOG_LINES) {
        buffer.splice(0, buffer.length - MAX_LOG_LINES);
      }
    }
  }

  function appendLogIfCurrent(appId, generationId, stream, chunk) {
    if (currentGenByApp.get(appId) !== generationId) return;
    appendLog(appId, stream, chunk);
  }

  /**
   * Gracefully stops a managed child (SIGTERM via IPC on Windows or native SIGTERM on POSIX)
   * with a ~800ms grace window for SQLite WAL checkpointing before escalating to tree force-kill.
   */
  async function stopManagedProcess(info, appId, generationId) {
    if (!info || info.exited || !info.pid) return false;

    appendLogIfCurrent(
      appId,
      generationId,
      'sys',
      `Sending graceful SIGTERM to PID ${info.pid} (${gracefulStopWindowMs}ms WAL grace)...`,
    );

    let sentGraceful = false;
    if (info.child && info.child.connected && typeof info.child.send === 'function') {
      try {
        info.child.send({ type: 'control-center:shutdown', signal: 'SIGTERM' });
        sentGraceful = true;
      } catch {
        sentGraceful = false;
      }
    }

    if (!sentGraceful) {
      if (process.platform !== 'win32') {
        try {
          info.child ? info.child.kill('SIGTERM') : process.kill(info.pid, 'SIGTERM');
          sentGraceful = true;
        } catch {
          sentGraceful = false;
        }
      } else {
        await softTerminateProcess(info.pid);
      }
    }

    // Wait up to gracefulStopWindowMs for clean shutdown & SQLite WAL checkpoint
    if (!info.exited && info.exitPromise) {
      await Promise.race([info.exitPromise, sleep(gracefulStopWindowMs)]);
    } else if (!info.exited) {
      await sleep(gracefulStopWindowMs);
    }

    if (info.exited) {
      appendLogIfCurrent(
        appId,
        generationId,
        'sys',
        `PID ${info.pid} exited gracefully (code=${info.exitCode ?? 'null'}).`,
      );
      return true;
    }

    appendLogIfCurrent(
      appId,
      generationId,
      'sys',
      `Grace window elapsed; escalating to process tree termination for PID ${info.pid}...`,
    );
    await killProcessTree(info.pid);
    if (info.exitPromise) {
      await Promise.race([info.exitPromise, sleep(500)]);
    }
    return true;
  }

  function formatAppRecord(app, running, ramByPid, lanIps) {
    const procInfo = managed.get(app.id);
    const isManagedAlive = Boolean(procInfo && !procInfo.exited);
    const logs = logsByApp.get(app.id) || [];
    const pid = isManagedAlive ? procInfo.pid : null;
    const startedAt = isManagedAlive ? new Date(procInfo.startedAt).toISOString() : null;
    const uptimeSec = isManagedAlive
      ? Math.max(0, Math.floor((Date.now() - procInfo.startedAt) / 1000))
      : null;
    const ramMb = isManagedAlive && pid && ramByPid ? (ramByPid.get(pid) ?? null) : null;

    const supportsLan = Boolean(app.supportsLan);
    const bindLanPref = Boolean(supportsLan && bindLanPrefs.get(app.id));
    const bindLan = isManagedAlive ? Boolean(procInfo.bindLan) : bindLanPref;
    const bindHost = isManagedAlive ? procInfo.bindHost : (bindLanPref ? '0.0.0.0' : '127.0.0.1');
    const lanUrls = supportsLan ? lanIps.map((ip) => `http://${ip}:${app.port}`) : [];
    const lanUrl = lanUrls[0] || null;

    return {
      id: app.id,
      name: app.name,
      version: app.version,
      port: app.port,
      url: `http://127.0.0.1:${app.port}`,
      iconUrl: `/icons/${app.id}`,
      tagline: app.tagline,
      highlights: app.highlights,
      bridgePeer: app.bridgePeer || null,
      command: app.displayCommand,
      status: running ? 'running' : 'stopped',
      managed: isManagedAlive,
      external: running && !isManagedAlive,
      starting: inFlightStarts.has(app.id),
      stopping: inFlightStops.has(app.id),
      supportsLan,
      bindLanPref,
      bindLan,
      bindHost,
      lanBound: Boolean(isManagedAlive && procInfo.bindLan),
      lanUrl,
      lanUrls,
      pid,
      startedAt,
      uptimeSec,
      ramMb,
      ramStale: Boolean(isManagedAlive && ramCache.stale),
      logCount: logs.length,
    };
  }

  async function buildAppStatus(app) {
    const procInfo = managed.get(app.id);
    const pids = procInfo && !procInfo.exited && procInfo.pid ? [procInfo.pid] : [];
    const lanIps = getLanIpv4Addresses();
    const [running, ramByPid] = await Promise.all([
      probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS),
      getRamMapForPids(pids),
    ]);
    return formatAppRecord(app, running, ramByPid, lanIps);
  }

  function buildBridgeInfo(items) {
    const dawnApp = items.find((item) => item.id === 'dawn-rider-chennai');
    const logPoseApp = items.find((item) => item.id === 'log-pose');
    const sourceRunning = dawnApp?.status === 'running';
    const targetRunning = logPoseApp?.status === 'running';
    return {
      id: 'dawn-rider-log-pose',
      label: 'Dawn Rider → Log Pose Bridge',
      sourceAppId: 'dawn-rider-chennai',
      sourcePort: 4175,
      sourceUrl: 'http://127.0.0.1:4175',
      sourceRunning,
      targetAppId: 'log-pose',
      targetPort: 4242,
      targetUrl: 'http://127.0.0.1:4242',
      targetRunning,
      ready: sourceRunning && targetRunning,
      summary: 'Dawn Rider (:4175) sunrise rides & ACL check-ins sync straight into Log Pose (:4242) daily habits.',
      presetId: 'morning',
    };
  }

  async function listAppsStatus() {
    const managedPids = [];
    for (const app of appsList) {
      const procInfo = managed.get(app.id);
      if (procInfo && !procInfo.exited && procInfo.pid) {
        managedPids.push(procInfo.pid);
      }
    }

    const lanIps = getLanIpv4Addresses();
    const [openFlags, ramByPid] = await Promise.all([
      Promise.all(appsList.map((app) => probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS))),
      getRamMapForPids(managedPids),
    ]);

    const items = appsList.map((app, idx) => formatAppRecord(app, openFlags[idx], ramByPid, lanIps));
    const runningCount = items.filter((item) => item.status === 'running').length;
    const totalRamMb = items.reduce(
      (sum, item) => sum + (typeof item.ramMb === 'number' ? item.ramMb : 0),
      0,
    );

    return {
      version: 'v3',
      runningCount,
      totalCount: items.length,
      totalRamMb,
      ramStale: ramCache.stale,
      lanIps,
      timestamp: new Date().toISOString(),
      bridge: buildBridgeInfo(items),
      apps: items,
    };
  }

  async function listPresetsStatus() {
    const status = await listAppsStatus();
    const statusById = new Map(status.apps.map((item) => [item.id, item]));
    const presets = presetsList.map((preset) => {
      const apps = preset.appIds
        .map((id) => statusById.get(id))
        .filter(Boolean)
        .map((item) => ({
          id: item.id,
          name: item.name,
          port: item.port,
          status: item.status,
          managed: item.managed,
          external: item.external,
          url: item.url,
        }));
      const runningCount = apps.filter((item) => item.status === 'running').length;
      return {
        id: preset.id,
        name: preset.name,
        icon: preset.icon,
        description: preset.description,
        appIds: [...preset.appIds],
        runningCount,
        totalCount: preset.appIds.length,
        allRunning: runningCount === preset.appIds.length && preset.appIds.length > 0,
        apps,
      };
    });

    return {
      ok: true,
      presets,
      bridge: status.bridge,
    };
  }

  /**
   * Starts an app with single-flight coalescing: concurrent startApp(id) calls
   * share the same in-flight promise (zero 409 conflicts on overlapping presets).
   */
  async function startApp(appId, opts = {}) {
    const app = appMap.get(appId);
    if (!app) {
      return { statusCode: 404, body: { ok: false, error: `Unknown app: ${appId}` } };
    }

    if (stopAllActive) {
      return { statusCode: 409, body: { ok: false, error: 'Stop All is currently in progress.' } };
    }

    // Coalesce concurrent startApp calls onto the same in-flight Promise
    const existingStart = inFlightStarts.get(appId);
    if (existingStart) {
      const shared = await existingStart.promise;
      return {
        statusCode: shared.statusCode,
        body: { ...shared.body, coalesced: true },
      };
    }

    // Wait for any in-flight stop on this app before launching
    const existingStop = inFlightStops.get(appId);
    if (existingStop) {
      await existingStop.catch(() => {});
      if (stopAllActive) {
        return { statusCode: 409, body: { ok: false, error: 'Stop All is currently in progress.' } };
      }
      const coalescedAfterStop = inFlightStarts.get(appId);
      if (coalescedAfterStop) {
        const shared = await coalescedAfterStop.promise;
        return { statusCode: shared.statusCode, body: { ...shared.body, coalesced: true } };
      }
    }

    if (typeof opts.bindLan === 'boolean' && app.supportsLan) {
      bindLanPrefs.set(appId, opts.bindLan);
    }
    const effectiveBindLan = Boolean(app.supportsLan && bindLanPrefs.get(appId));

    const abortController = new AbortController();
    const { signal } = abortController;
    const generationId = ++launchGenerationSeq;

    const startPromise = (async () => {
      try {
        if (signal.aborted) {
          return {
            statusCode: 499,
            body: { ok: false, aborted: true, error: `${app.name} start was cancelled.` },
          };
        }

        const alreadyOpen = await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS);
        if (signal.aborted) {
          return {
            statusCode: 499,
            body: { ok: false, aborted: true, error: `${app.name} start was cancelled.` },
          };
        }

        if (alreadyOpen) {
          return {
            statusCode: 200,
            body: { ok: true, alreadyRunning: true, app: await buildAppStatus(app) },
          };
        }

        const preflight = checkAppPreflight(app);
        if (!preflight.ok) {
          return {
            statusCode: 500,
            body: { ok: false, error: preflight.error },
          };
        }

        // Advance launch generation so stale exit/output logs from earlier runs never bleed in
        currentGenByApp.set(appId, generationId);
        const logBuf = logsByApp.get(appId);
        if (logBuf) logBuf.length = 0;

        const { args: launchArgs, env: launchEnv, bindHost } = buildLaunchArgsAndEnv(app, effectiveBindLan);
        appendLogIfCurrent(
          appId,
          generationId,
          'sys',
          `Starting ${app.name} on ${bindHost}:${app.port}${effectiveBindLan ? ' [LAN 0.0.0.0]' : ''}...`,
        );

        const isNodeRuntime = app.command === process.execPath;
        const spawnArgs = isNodeRuntime
          ? ['--import', GRACEFUL_SHUTDOWN_HOOK_URL, ...launchArgs]
          : launchArgs;
        const spawnStdio = isNodeRuntime ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'];

        const child = spawn(app.command, spawnArgs, {
          cwd: app.cwd,
          env: { ...process.env, ...launchEnv },
          windowsHide: true,
          stdio: spawnStdio,
        });

        let resolveExit;
        const exitPromise = new Promise((resolve) => {
          resolveExit = resolve;
        });

        const info = {
          pid: child.pid ?? null,
          child,
          startedAt: Date.now(),
          exited: false,
          exitCode: null,
          exitSignal: null,
          generationId,
          bindLan: effectiveBindLan,
          bindHost,
          exitPromise,
          resolveExit,
        };
        managed.set(appId, info);

        child.stdout?.on('data', (chunk) => appendLogIfCurrent(appId, generationId, 'out', chunk));
        child.stderr?.on('data', (chunk) => appendLogIfCurrent(appId, generationId, 'err', chunk));

        child.on('error', (err) => {
          info.exited = true;
          info.resolveExit?.();
          appendLogIfCurrent(appId, generationId, 'err', `Spawn error: ${err.message}`);
        });

        child.on('exit', (code, sig) => {
          info.exited = true;
          info.exitCode = code;
          info.exitSignal = sig;
          info.resolveExit?.();
          appendLogIfCurrent(
            appId,
            generationId,
            'sys',
            `Process exited (code=${code ?? 'null'}, signal=${sig ?? 'none'})`,
          );
          if (managed.get(appId) === info) {
            managed.delete(appId);
          }
        });

        // If Stop All / Stop aborted right as we spawned, clean up immediately
        if (signal.aborted) {
          await stopManagedProcess(info, appId, generationId);
          if (managed.get(appId) === info) managed.delete(appId);
          return {
            statusCode: 499,
            body: { ok: false, aborted: true, error: `${app.name} start was cancelled.` },
          };
        }

        // Wait up to startWaitTimeoutMs for the port to open
        const deadline = Date.now() + startWaitTimeoutMs;
        let opened = false;
        while (Date.now() < deadline) {
          if (signal.aborted || info.exited) break;
          const portOpen = await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS);
          // Re-check exited & aborted AFTER probeTcpPort to eliminate EADDRINUSE hijack race
          if (signal.aborted || info.exited) break;
          if (portOpen) {
            await sleep(40);
            if (signal.aborted || info.exited) break;
            opened = true;
            break;
          }
          await sleep(100);
        }

        if (signal.aborted) {
          if (!info.exited && info.pid) {
            await stopManagedProcess(info, appId, generationId);
          }
          if (managed.get(appId) === info) {
            managed.delete(appId);
          }
          return {
            statusCode: 499,
            body: {
              ok: false,
              aborted: true,
              error: `${app.name} start was cancelled.`,
              app: await buildAppStatus(app),
            },
          };
        }

        if (!opened) {
          if (!info.exited && info.pid) {
            await stopManagedProcess(info, appId, generationId);
          }
          if (managed.get(appId) === info) {
            managed.delete(appId);
          }
          const reason = info.exited
            ? `${app.name} exited early (code ${info.exitCode ?? 'unknown'}).`
            : `${app.name} did not open port ${app.port} within ${startWaitTimeoutMs / 1000}s.`;
          return {
            statusCode: 500,
            body: {
              ok: false,
              error: reason,
              logs: [...(logsByApp.get(appId) || [])],
              app: await buildAppStatus(app),
            },
          };
        }

        // Trigger a fresh RAM sample for the newly launched PID (unless in failure backoff),
        // without wiping existing cached PIDs.
        if (ramCache.lastFailureAt === 0 || Date.now() - ramCache.lastFailureAt >= ramFailureBackoffMs) {
          ramCache.fetchedAt = 0;
        }

        appendLogIfCurrent(appId, generationId, 'sys', `Ready on http://${bindHost}:${app.port}`);
        return {
          statusCode: 200,
          body: {
            ok: true,
            started: true,
            pid: info.pid,
            bindHost,
            bindLan: effectiveBindLan,
            app: await buildAppStatus(app),
          },
        };
      } finally {
        if (inFlightStarts.get(appId)?.generationId === generationId) {
          inFlightStarts.delete(appId);
        }
      }
    })();

    inFlightStarts.set(appId, {
      promise: startPromise,
      abortController,
      generationId,
      bindLan: effectiveBindLan,
    });

    return startPromise;
  }

  async function setAppLanMode(appId, { bindLan, restart = false } = {}) {
    const app = appMap.get(appId);
    if (!app) {
      return { statusCode: 404, body: { ok: false, error: `Unknown app: ${appId}` } };
    }
    if (!app.supportsLan) {
      return {
        statusCode: 400,
        body: { ok: false, error: `${app.name} is loopback-only (127.0.0.1) and does not expose LAN binding.` },
      };
    }
    if (typeof bindLan !== 'boolean') {
      return { statusCode: 400, body: { ok: false, error: 'bindLan must be a boolean.' } };
    }

    bindLanPrefs.set(appId, bindLan);

    const procInfo = managed.get(appId);
    const isManagedRunning = Boolean(procInfo && !procInfo.exited);
    let restarted = false;

    if (restart && isManagedRunning && Boolean(procInfo.bindLan) !== bindLan) {
      const stopRes = await stopApp(appId, { allowExternalKill: false });
      if (stopRes.statusCode !== 200) {
        return stopRes;
      }
      const startRes = await startApp(appId, { bindLan });
      if (startRes.statusCode !== 200) {
        return startRes;
      }
      restarted = true;
    }

    const status = await buildAppStatus(app);
    return {
      statusCode: 200,
      body: {
        ok: true,
        bindLan,
        bindHost: bindLan ? '0.0.0.0' : '127.0.0.1',
        restarted,
        needsRestart: Boolean(isManagedRunning && !restarted && Boolean(procInfo.bindLan) !== bindLan),
        app: status,
      },
    };
  }

  async function startPreset(presetId) {
    const preset = presetMap.get(presetId);
    if (!preset) {
      return {
        statusCode: 404,
        body: { ok: false, error: `Unknown preset: ${presetId}` },
      };
    }

    // Parallel non-blocking launch for every app in the preset (overlapping starts coalesce cleanly)
    const settled = await Promise.all(
      preset.appIds.map(async (appId) => {
        const res = await startApp(appId);
        const appMeta = appMap.get(appId);
        const ok = res.statusCode === 200 && Boolean(res.body.ok);
        return {
          id: appId,
          name: appMeta?.name ?? appId,
          port: appMeta?.port ?? null,
          url: appMeta ? `http://127.0.0.1:${appMeta.port}` : null,
          ok,
          statusCode: res.statusCode,
          started: Boolean(res.body.started),
          alreadyRunning: Boolean(res.body.alreadyRunning),
          coalesced: Boolean(res.body.coalesced),
          pid: res.body.pid ?? res.body.app?.pid ?? null,
          status: res.body.app?.status ?? (ok ? 'running' : 'stopped'),
          error: ok ? null : (res.body.error || 'Failed to start'),
        };
      }),
    );

    const startedCount = settled.filter((r) => r.started).length;
    const alreadyRunningCount = settled.filter((r) => r.alreadyRunning).length;
    const runningCount = settled.filter((r) => r.ok).length;
    const failedCount = settled.length - runningCount;
    const allOk = failedCount === 0;
    const updated = await listAppsStatus();

    return {
      statusCode: allOk || runningCount > 0 ? 200 : 500,
      body: {
        ok: allOk,
        preset: {
          id: preset.id,
          name: preset.name,
          icon: preset.icon,
          description: preset.description,
          appIds: [...preset.appIds],
        },
        summary: {
          total: settled.length,
          running: runningCount,
          started: startedCount,
          alreadyRunning: alreadyRunningCount,
          failed: failedCount,
        },
        results: settled,
        bridge: updated.bridge,
        apps: updated.apps,
      },
    };
  }

  /**
   * Stops all managed (or in-flight starting) apps belonging to a preset cleanly,
   * without touching external unmanaged processes.
   */
  async function stopPreset(presetId) {
    const preset = presetMap.get(presetId);
    if (!preset) {
      return {
        statusCode: 404,
        body: { ok: false, error: `Unknown preset: ${presetId}` },
      };
    }

    const settled = await Promise.all(
      preset.appIds.map(async (appId) => {
        const res = await stopApp(appId, { allowExternalKill: false });
        const appMeta = appMap.get(appId);
        const externalSkipped = res.statusCode === 409 && Boolean(res.body.externalBlocked);
        const ok = res.statusCode === 200 && Boolean(res.body.ok);
        return {
          id: appId,
          name: appMeta?.name ?? appId,
          port: appMeta?.port ?? null,
          ok,
          externalSkipped,
          statusCode: res.statusCode,
          status: res.body.app?.status ?? (ok ? 'stopped' : 'running'),
          error: ok || externalSkipped ? null : (res.body.error || 'Failed to stop'),
        };
      }),
    );

    const stoppedCount = settled.filter((r) => r.ok).length;
    const skippedExternalIds = settled.filter((r) => r.externalSkipped).map((r) => r.id);
    const failedCount = settled.filter((r) => !r.ok && !r.externalSkipped).length;
    const updated = await listAppsStatus();

    return {
      statusCode: failedCount === 0 ? 200 : 500,
      body: {
        ok: failedCount === 0,
        preset: {
          id: preset.id,
          name: preset.name,
          icon: preset.icon,
          description: preset.description,
          appIds: [...preset.appIds],
        },
        summary: {
          total: settled.length,
          stopped: stoppedCount,
          skippedExternal: skippedExternalIds.length,
          failed: failedCount,
        },
        skippedExternalIds,
        results: settled,
        bridge: updated.bridge,
        apps: updated.apps,
      },
    };
  }

  /**
   * Stops a single app.
   * Defaults strictly to `allowExternalKill = false` (managed-only).
   * External processes are ONLY terminated if BOTH `allowExternalKill: true` AND
   * `confirmExternal: true` are passed AND every listening PID's commandline is
   * verified to belong to this workspace.
   */
  async function stopApp(appId, { allowExternalKill = false, confirmExternal = false } = {}) {
    const app = appMap.get(appId);
    if (!app) {
      return { statusCode: 404, body: { ok: false, error: `Unknown app: ${appId}` } };
    }

    const existingStop = inFlightStops.get(appId);
    if (existingStop) {
      return existingStop;
    }

    const stopPromise = (async () => {
      try {
        // Cancel and await any in-flight start so it cannot finish booting after Stop
        const activeStart = inFlightStarts.get(appId);
        let cancelledStart = false;
        if (activeStart) {
          cancelledStart = true;
          activeStart.abortController.abort();
          await activeStart.promise.catch(() => {});
        }

        const procInfo = managed.get(appId);
        let killedAny = cancelledStart;
        const rootPid = procInfo?.pid ?? null;

        if (procInfo && !procInfo.exited && procInfo.pid) {
          await stopManagedProcess(procInfo, appId, procInfo.generationId);
          killedAny = true;
        }
        if (procInfo && managed.get(appId) === procInfo) {
          managed.delete(appId);
        }

        // Wait briefly for OS socket release after managed termination
        if (killedAny) {
          const deadline = Date.now() + stopWaitTimeoutMs;
          let escalatedGrandchildren = false;
          while (Date.now() < deadline) {
            if (!(await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS))) {
              break;
            }
            if (!escalatedGrandchildren && rootPid) {
              escalatedGrandchildren = true;
              await killProcessTree(rootPid);
            }
            await sleep(100);
          }
        }

        // Check whether an unmanaged external process owns the port
        const stillOpen = await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS);
        if (stillOpen && !killedAny) {
          const wantsExternal = Boolean(allowExternalKill && confirmExternal);
          if (!wantsExternal) {
            const status = await buildAppStatus(app);
            return {
              statusCode: 409,
              body: {
                ok: false,
                externalBlocked: true,
                error: `${app.name} on :${app.port} is an external process not started by Control Center. Explicit confirmation & workspace verification required to stop it.`,
                app: status,
              },
            };
          }

          // Caller explicitly confirmed external stop: locate and strictly verify workspace ownership
          const externalPids = await findListeningPidsForPort(app.port);
          if (externalPids.length === 0) {
            const status = await buildAppStatus(app);
            return {
              statusCode: 403,
              body: {
                ok: false,
                externalRefused: true,
                error: `Refused to stop external listener on :${app.port}: unable to verify process ownership.`,
                app: status,
              },
            };
          }

          for (const pid of externalPids) {
            const meta = await processInspector(pid);
            const verified = Boolean(
              meta && isWorkspaceCommandLine(meta.name, meta.commandLine, app, workspaceRoot),
            );
            if (!verified) {
              const status = await buildAppStatus(app);
              appendLog(
                appId,
                'sys',
                `Refused external kill for PID ${pid} (not verified as belonging to this workspace).`,
              );
              return {
                statusCode: 403,
                body: {
                  ok: false,
                  externalRefused: true,
                  error: `Refused to stop external PID ${pid} on :${app.port}: process is not verified as belonging to this workspace.`,
                  app: status,
                },
              };
            }
          }

          for (const pid of externalPids) {
            appendLog(appId, 'sys', `Stopping verified external workspace PID ${pid} on :${app.port}...`);
            await softTerminateProcess(pid);
          }

          // Give verified external workspace processes graceful WAL window before escalating
          const graceDeadline = Date.now() + gracefulStopWindowMs;
          let closedGracefully = false;
          while (Date.now() < graceDeadline) {
            if (!(await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS))) {
              closedGracefully = true;
              break;
            }
            await sleep(100);
          }

          if (!closedGracefully) {
            for (const pid of externalPids) {
              await killProcessTree(pid);
            }
            const hardDeadline = Date.now() + stopWaitTimeoutMs;
            while (Date.now() < hardDeadline) {
              if (!(await probeTcpPort(app.port, PORT_PROBE_TIMEOUT_MS))) {
                break;
              }
              await sleep(100);
            }
          }
          killedAny = true;
        }

        const status = await buildAppStatus(app);
        if (status.status === 'running') {
          return {
            statusCode: 500,
            body: {
              ok: false,
              error: `Port ${app.port} is still open after stop attempt.`,
              app: status,
            },
          };
        }

        if (killedAny) {
          appendLog(appId, 'sys', 'Stopped cleanly.');
        }

        return {
          statusCode: 200,
          body: { ok: true, stopped: true, cancelledStart, app: status },
        };
      } finally {
        inFlightStops.delete(appId);
      }
    })();

    inFlightStops.set(appId, stopPromise);
    return stopPromise;
  }

  /**
   * Aborts all in-flight starts and gracefully stops all managed processes.
   * Used on SIGINT/SIGTERM/SIGHUP/SIGBREAK shutdown and test teardown.
   */
  async function stopAllManaged() {
    const cancelledIds = [...inFlightStarts.keys()];
    for (const entry of inFlightStarts.values()) {
      entry.abortController.abort();
    }
    if (cancelledIds.length > 0) {
      await Promise.allSettled([...inFlightStarts.values()].map((e) => e.promise));
    }

    const managedIds = [...managed.keys()];
    await Promise.all(
      managedIds.map(async (id) => {
        const procInfo = managed.get(id);
        if (procInfo && managed.get(id) === procInfo) {
          managed.delete(id);
        }
        if (procInfo && !procInfo.exited && procInfo.pid) {
          await stopManagedProcess(procInfo, id, procInfo.generationId);
        }
      }),
    );

    return [...new Set([...cancelledIds, ...managedIds])];
  }

  /**
   * Deterministic Stop All:
   * 1. Gates new starts while Stop All is running.
   * 2. Aborts and awaits every in-flight start (zero survivor processes!).
   * 3. Gracefully stops all managed apps (never blindly kills external processes).
   */
  async function stopAllApps() {
    if (stopAllInFlight) {
      return stopAllInFlight;
    }

    stopAllActive = true;
    stopAllInFlight = (async () => {
      try {
        const cancelledIds = [...inFlightStarts.keys()];
        for (const entry of inFlightStarts.values()) {
          entry.abortController.abort();
        }

        const targetIds = new Set([...cancelledIds, ...managed.keys()]);
        const results = await Promise.all(
          [...targetIds].map((id) => stopApp(id, { allowExternalKill: false })),
        );

        // Defensive second sweep in case a start registered right before abort
        if (inFlightStarts.size > 0 || managed.size > 0) {
          await stopAllManaged();
        }

        const targetList = [...targetIds];
        const stoppedIds = targetList.filter((_, idx) => results[idx]?.statusCode === 200);
        const updated = await listAppsStatus();
        const skippedExternalIds = updated.apps
          .filter((item) => item.status === 'running' && item.external)
          .map((item) => item.id);

        return {
          statusCode: 200,
          body: {
            ok: true,
            stoppedIds,
            cancelledIds,
            skippedExternalIds,
            ...updated,
          },
        };
      } finally {
        stopAllActive = false;
        stopAllInFlight = null;
      }
    })();

    return stopAllInFlight;
  }

  async function getCachedIcon(iconId) {
    if (iconCache.has(iconId)) {
      return iconCache.get(iconId);
    }
    if (iconReadsInFlight.has(iconId)) {
      return iconReadsInFlight.get(iconId);
    }
    const iconFile = allowedIcons.get(iconId);
    if (!iconFile) return null;

    const readPromise = (async () => {
      try {
        const data = await fsp.readFile(iconFile);
        const ext = path.extname(iconFile).toLowerCase();
        const mime = ICON_MIME_TYPES[ext] || 'application/octet-stream';
        const entry = { data, mime };
        iconCache.set(iconId, entry);
        return entry;
      } catch {
        return null;
      } finally {
        iconReadsInFlight.delete(iconId);
      }
    })();

    iconReadsInFlight.set(iconId, readPromise);
    return readPromise;
  }

  async function readMissionStatusResilient() {
    if (!missionStatusFilePath) return { found: false };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await fsp.readFile(missionStatusFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        lastKnownMissionStatus = parsed;
        return { found: true, data: parsed, stale: false };
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          return { found: false };
        }
        // Transient mid-write partial JSON: retry once briefly before falling back
        if (attempt === 0) {
          await sleep(40);
          continue;
        }
        if (lastKnownMissionStatus !== null) {
          return { found: true, data: lastKnownMissionStatus, stale: true };
        }
        return { found: true, parseError: true };
      }
    }
    return { found: false };
  }

  function validateRequestSecurity(req, method) {
    const addr = server.address();
    const listeningPort = addr && typeof addr === 'object' ? addr.port : null;

    // 1. Strict loopback Host header validation (blocks DNS rebinding on all routes)
    if (!isLoopbackHostHeader(req.headers.host, listeningPort)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Forbidden: non-loopback or mismatched Host header rejected.',
      };
    }

    // 2. Strict CSRF / Origin / custom header defense on ALL mutating requests
    if (method !== 'GET' && method !== 'HEAD') {
      if (method === 'OPTIONS') {
        return {
          ok: false,
          statusCode: 403,
          error: 'Forbidden: cross-origin preflight rejected.',
        };
      }

      const csrfHeader = req.headers[CSRF_HEADER_NAME];
      if (csrfHeader !== CSRF_HEADER_VALUE) {
        return {
          ok: false,
          statusCode: 403,
          error: 'Forbidden: missing required X-Control-Center-Request: 1 header.',
        };
      }

      const secFetchSite = req.headers['sec-fetch-site'];
      if (typeof secFetchSite === 'string') {
        const normalizedSite = secFetchSite.trim().toLowerCase();
        if (normalizedSite && normalizedSite !== 'same-origin' && normalizedSite !== 'none') {
          return {
            ok: false,
            statusCode: 403,
            error: `Forbidden: cross-origin request rejected (Sec-Fetch-Site: ${normalizedSite}).`,
          };
        }
      }

      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (!isValidLoopbackOrigin(origin, listeningPort)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Forbidden: cross-origin Origin header rejected.',
          };
        }
      } else if (req.headers.referer !== undefined) {
        if (!isValidLoopbackOrigin(req.headers.referer, listeningPort)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Forbidden: cross-origin Referer header rejected.',
          };
        }
      }
    }

    return { ok: true };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const security = validateRequestSecurity(req, method);
      if (!security.ok) {
        sendJson(res, security.statusCode, { ok: false, error: security.error });
        return;
      }

      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      // UI entry (async read)
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        let html;
        try {
          html = await fsp.readFile(indexHtmlPath);
        } catch {
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end('index.html not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'same-origin',
          'Content-Length': html.length,
        });
        res.end(html);
        return;
      }

      // Branded SVG favicon so browsers never log a 404 on /favicon.ico or /favicon.svg
      if (method === 'GET' && (pathname === '/favicon.svg' || pathname === '/favicon.ico')) {
        const favSvg = Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0f172a" stroke="#2c3852" stroke-width="2"/><path d="M18 5L8 18h7l-1 9 10-13h-7l1-9z" fill="#38bdf8"/></svg>',
          'utf8',
        );
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
          'Content-Length': favSvg.length,
        });
        res.end(favSvg);
        return;
      }

      // Safe allowlisted icons cached in memory: /icons/:id
      if (method === 'GET' && pathname.startsWith('/icons/')) {
        const iconId = pathname.slice('/icons/'.length);
        if (!allowedIcons.has(iconId)) {
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end('Icon not found');
          return;
        }
        const cached = await getCachedIcon(iconId);
        if (!cached) {
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end('Icon file missing');
          return;
        }
        res.writeHead(200, {
          'Content-Type': cached.mime,
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'Content-Length': cached.data.length,
        });
        res.end(cached.data);
        return;
      }

      // GET /api/apps
      if (method === 'GET' && pathname === '/api/apps') {
        const payload = await listAppsStatus();
        sendJson(res, 200, payload);
        return;
      }

      // GET /api/presets
      if (method === 'GET' && pathname === '/api/presets') {
        const payload = await listPresetsStatus();
        sendJson(res, 200, payload);
        return;
      }

      // POST /api/presets/:presetId/(start|stop)
      const presetActionMatch = pathname.match(/^\/api\/presets\/([a-z0-9-]+)\/(start|stop)$/);
      if (presetActionMatch && method === 'POST') {
        const [, presetId, action] = presetActionMatch;
        const result = action === 'start' ? await startPreset(presetId) : await stopPreset(presetId);
        sendJson(res, result.statusCode, result.body);
        return;
      }

      // GET /api/mission-status (async read + resilient JSON parse)
      if (method === 'GET' && pathname === '/api/mission-status') {
        const ms = await readMissionStatusResilient();
        if (!ms.found) {
          sendJson(res, 404, { ok: false, error: 'mission-status.json not found' });
          return;
        }
        if (ms.parseError) {
          sendJson(res, 503, { ok: false, error: 'mission-status.json is currently updating; retry shortly.' });
          return;
        }
        sendJson(res, 200, ms.data, true);
        return;
      }

      // GET /api/quota (async read, strictly non-secret)
      if (method === 'GET' && pathname === '/api/quota') {
        const quota = await readSafeQuotaAsync(quotaFilePath);
        sendJson(res, 200, quota);
        return;
      }

      // POST /api/apps/stop-all
      if (method === 'POST' && pathname === '/api/apps/stop-all') {
        const result = await stopAllApps();
        sendJson(res, result.statusCode, result.body);
        return;
      }

      // App-specific routes: /api/apps/:id/(start|stop|lan|logs)
      const appActionMatch = pathname.match(/^\/api\/apps\/([a-z0-9-]+)\/(start|stop|lan|logs)$/);
      if (appActionMatch) {
        const [, appId, action] = appActionMatch;

        if (action === 'start' && method === 'POST') {
          const bodyRes = await readJsonBody(req);
          if (!bodyRes.ok) {
            sendJson(res, bodyRes.statusCode, { ok: false, error: bodyRes.error });
            return;
          }
          const result = await startApp(appId, {
            bindLan: typeof bodyRes.data.bindLan === 'boolean' ? bodyRes.data.bindLan : undefined,
          });
          sendJson(res, result.statusCode, result.body);
          return;
        }

        if (action === 'stop' && method === 'POST') {
          const bodyRes = await readJsonBody(req);
          if (!bodyRes.ok) {
            sendJson(res, bodyRes.statusCode, { ok: false, error: bodyRes.error });
            return;
          }
          const confirmExternal = bodyRes.data.confirmExternal === true;
          const result = await stopApp(appId, {
            allowExternalKill: confirmExternal,
            confirmExternal,
          });
          sendJson(res, result.statusCode, result.body);
          return;
        }

        if (action === 'lan' && method === 'POST') {
          const bodyRes = await readJsonBody(req);
          if (!bodyRes.ok) {
            sendJson(res, bodyRes.statusCode, { ok: false, error: bodyRes.error });
            return;
          }
          const result = await setAppLanMode(appId, {
            bindLan: bodyRes.data.bindLan,
            restart: bodyRes.data.restart === true,
          });
          sendJson(res, result.statusCode, result.body);
          return;
        }

        if (action === 'logs' && method === 'GET') {
          const app = appMap.get(appId);
          if (!app) {
            sendJson(res, 404, { ok: false, error: `Unknown app: ${appId}` });
            return;
          }
          const status = await buildAppStatus(app);
          sendJson(res, 200, {
            ok: true,
            id: app.id,
            name: app.name,
            status: status.status,
            managed: status.managed,
            bindHost: status.bindHost,
            bindLan: status.bindLan,
            pid: status.pid,
            uptimeSec: status.uptimeSec,
            ramMb: status.ramMb,
            lines: [...(logsByApp.get(appId) || [])],
          });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  });

  return {
    server,
    stopAllManaged,
    stopAllApps,
    listAppsStatus,
    listPresetsStatus,
    startPreset,
    stopPreset,
    startApp,
    stopApp,
    setAppLanMode,
    getIconCacheSize: () => iconCache.size,
  };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const HOST = process.env.HOST || '127.0.0.1';
  const PORT = Number(process.env.PORT || 4000);
  const ctrl = createControlCenterServer();

  let shuttingDown = false;
  async function handleShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Control Center] Received ${signal}. Gracefully stopping managed apps...`);
    try {
      await ctrl.stopAllManaged();
    } catch {
      // Best-effort cleanup
    }
    ctrl.server.close(() => {
      console.log('[Control Center] Stopped cleanly.');
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2500).unref();
  }

  // Handle Ctrl+C (SIGINT), SIGTERM, Windows console 'X' close (SIGHUP), and Ctrl+Break (SIGBREAK)
  process.on('SIGINT', () => void handleShutdown('SIGINT'));
  process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
  process.on('SIGHUP', () => void handleShutdown('SIGHUP'));
  if (process.platform === 'win32') {
    process.on('SIGBREAK', () => void handleShutdown('SIGBREAK'));
  }

  ctrl.server.listen(PORT, HOST, () => {
    console.log('');
    console.log('==============================================================');
    console.log('  LOCAL CONTROL CENTER v3  //  Hardened · 8 Projects · Presets');
    console.log(`  URL: http://${HOST}:${PORT}  (Loopback-only + CSRF protected)`);
    console.log('  Press Ctrl+C or close window to stop (zero orphan children)');
    console.log('==============================================================');
    console.log('');
  });
}
