# Control Center Patch Update Logs & Release Process

This directory stores detailed per-version engineering patch logs for every **Control Center** release.

## Patch Index

| Version | Date | Scope | Git Tag | Patch Log |
| :---: | :---: | :--- | :---: | :--- |
| **v3.1.0** | 2026-12-14 | T-Floor Registry Rename, Live Lifecycle Test Update & SemVer Changelog Governance | `v3.1.0` | [v3.1.0-t-floor-registry-and-changelog.md](./v3.1.0-t-floor-registry-and-changelog.md) |
| **v3.0.0** | 2026-12-14 | Hardened Zero-Dep Local Fleet Dashboard, CSRF/DNS-Rebinding Guard, Opt-In LAN/QR & Managed-Only Stop | `v3.0.0` | Baseline commit (`688faad`) |

---

## Mandatory Release & Version Control Workflow

1. **Bump SemVer (`MAJOR.MINOR.PATCH`)** following Keep a Changelog.
2. **Update Changelogs:** Add an entry to `control-center/CHANGELOG.md`, create `control-center/docs/patches/vX.Y.Z-<slug>.md`, update this index table, and update the root `CHANGELOG.md` fleet matrix.
3. **Verify (only when no game is running):** `node test.mjs` (`0` failures).
4. **Commit & Tag:** `git commit -m "release(vX.Y.Z): <summary>"` and `git tag -a vX.Y.Z -m "Control Center vX.Y.Z"`, then `git push origin main --tags`.
