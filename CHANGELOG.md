# Changelog — Control Center

All notable changes to **Control Center** (`control-center/server.mjs`, `control-center/index.html`, `control-center/test.mjs`, and `start-control-center.ps1`) are documented in this file.

This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`) and [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Detailed per-release engineering patch logs live under [`docs/patches/`](./docs/patches/README.md).

---

## [Unreleased]

- Sync app cards with latest ZeroFrame v6.4.0 (`ZeroFrame.exe`), Log Pose v5.1.0 (`LogPose.exe`), and natural names for Stream Kit & Chennai Cycling.
- Keep the 1-glance dashboard minimal and clutter-free.

---

## [3.1.0] — 2026-12-14

**Patch log:** [`docs/patches/v3.1.0-t-floor-registry-and-changelog.md`](./docs/patches/v3.1.0-t-floor-registry-and-changelog.md) · **Git tag:** `v3.1.0`

### Changed
- **App Registry & Tests (`server.mjs`, `test.mjs`):** Renamed `#2 Shruti Studio` (`shruti-studio`) to `#2 T-Floor` (`t-floor`, `v4`, port `4244`, icon `assets/icons/t-floor-192.png`, Music + Dance Studio tagline/highlights) and updated the live workspace lifecycle test (`eb30e6e`).
- **Governance:** Established `CHANGELOG.md` and `docs/patches/` release workflow matching the X1 fleet standard.

### Verification
- `node test.mjs`: **`11/11` tests PASS** (including live `t-floor` start → telemetry → HTTP 200 → logs → graceful stop).

---

## [3.0.0] — 2026-12-14

**Baseline commit:** `688faad` · **Latest Audit:** `research/carbon-high-review-dentobot-v3-cc-v2.md`

### Added
- **Zero-Dependency Local Fleet Dashboard (`127.0.0.1:4000`):** Manages all local X1 apps with 1-glance status, RAM/uptime telemetry, presets, and log viewer.
- **Security & Process Safety:** Strict loopback `Host` + `X-Control-Center-Request: 1` + `Sec-Fetch-Site` + `Origin`/`Referer` CSRF/DNS-rebinding guard (`403`), `X-Frame-Options: DENY`.
- **Safe Localhost Defaults + Opt-In LAN/QR:** All apps default to `127.0.0.1`; mobile-companion apps expose per-card `LAN 0.0.0.0` toggle + offline zero-dependency ISO/IEC 18004 SVG QR modal.
- **Managed-Only Stop:** `stopApp()` defaults to `allowExternalKill = false`, plus deterministic `Stop All` aborting in-flight startups with zero survivor processes.
