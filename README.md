# Control Center — Zero-Dependency Local Fleet Dashboard & Launcher

A hardened, zero-external-npm-dependency local dashboard (`http://127.0.0.1:4000`) for starting, stopping, monitoring, and sharing local web/Node apps on Windows.

## Highlights
- **Zero npm dependencies:** Runs directly on Node.js built-ins (`http`, `child_process`, `net`, `fs`, `path`).
- **Loopback-First Security (`v3` Hardened):**
  - Strict loopback `Host` validation, `X-Control-Center-Request: 1`, `Sec-Fetch-Site`, and `Origin`/`Referer` CSRF & DNS-rebinding guards (`403` on cross-origin requests), plus `X-Frame-Options: DENY`.
  - All managed apps default strictly to `127.0.0.1`.
- **Opt-In LAN (`0.0.0.0`) & Offline SVG QR Code:** Mobile-companion apps expose an explicit per-card LAN toggle with an embedded zero-dependency ISO/IEC 18004 SVG QR code modal.
- **Safe Process Management:** `stopApp()` defaults to `allowExternalKill = false` so external servers are never accidentally killed; deterministic `Stop All` aborts in-flight startups with zero orphan processes.
- **Live Telemetry & Presets:** Windows RAM/uptime telemetry, generation-isolated log viewer, and 1-click multi-app launch presets.

## Folder Structure

```text
control-center/
├── server.mjs               # Zero-dep HTTP API, process manager, CSRF guard & QR generator
├── index.html               # Single-file dashboard UI
├── start-control-center.ps1 # Windows PowerShell 5.1 launcher
├── test.mjs                 # Automated security, lifecycle & telemetry test suite (11 tests)
├── docs/patches/            # Per-release engineering patch logs
├── CHANGELOG.md             # SemVer changelog
└── LICENSE                  # MIT License
```

## Quick Start (Windows PowerShell 5.1)

Requires **Node.js 20+**.

```powershell
# Start the dashboard on http://127.0.0.1:4000
node .\server.mjs

# Or launch with auto-open browser via PowerShell
powershell -ExecutionPolicy Bypass -File .\start-control-center.ps1
```

## Run Tests

```powershell
node .\test.mjs
```

## Changelog & License
- **Changelog:** [CHANGELOG.md](./CHANGELOG.md) · [docs/patches/README.md](./docs/patches/README.md)
- **License:** [MIT License](./LICENSE)
