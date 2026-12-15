# Database Isolation

Captured: 2026-12-13 00:40–00:50 GMT+2

## The protected asset

| Property | Value |
|---|---|
| Path | `D:\ELOS_Data\elos.db` |
| Size | 2,527,232 bytes |
| SHA-256 | `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4` |
| mtime | 2026-12-13 00:33:02 |
| WAL | `elos.db-wal` 0 bytes |
| SHM | `elos.db-shm` 32,768 bytes |
| Tables / integrity | 114 / ok (verified in Phase 3) |

**Unchanged across this assessment** — identical hash, size and mtime at start and end.

## All data-capable paths on the host

| Path | Contents | VM exposure |
|---|---|---|
| `D:\ELOS_Data\elos.db` | **live database** | **FORBIDDEN** |
| `D:\ELOS_Data\elos.dat` | 513 bytes, install marker | forbidden |
| `D:\ELOS_Data\.tsd` | 161 bytes, trial state | forbidden |
| `D:\ELOS_Data\trial-contact.json` | 61 bytes | forbidden |
| `D:\ELOS_Data\backups\` | `daily\`, `pre-join\` | forbidden (business data) |
| `D:\ELOS_Data\data\` | older data root, own `elos.db` (2,473,984 bytes, 2026-12-09) | forbidden |
| `D:\ELOS_Data\node_modules\` | `better-sqlite3` native module | forbidden |
| `%APPDATA%\ELOS\machine.id` | 32 bytes, machine identity | **must not be transferred** |
| `%LOCALAPPDATA%\ELOS\.tsd` | 161 bytes, trial state | **must not be transferred** |
| `%APPDATA%\elos-accounting\` | Electron profile | forbidden |

## Reparse-point inspection

```
Get-ChildItem 'D:\ELOS_Data' -Force | Where-Object { $_.Attributes -band ReparsePoint }
→ NONE
```

No junction, symbolic link, or reparse point exists at the top level of the live data root. `node_modules` carries attributes `d-a-r---` (directory + archive + readonly) — a **real directory**, not a link.

**Conclusion:** there is currently no mechanism by which a guest could be silently redirected into live data. Isolation therefore depends only on not creating one.

## Guest data path resolution

`main/data-path.js` resolves the data directory in this order:

1. `ELOS_DATA_PATH` environment variable, if the directory is writable (`:66–73`);
2. a remembered pointer file (`:79–93`);
3. an existing database found on a fixed drive (`:96–100`);
4. a fresh `\ELOS_Data` on a fixed drive (`:105–115`);
5. the system drive fallback (`:118–120`).

In a clean guest with no pointer file, no existing database, and no host path visible, this resolves to the **guest's own** `C:\ELOS_Data` (or a secondary guest volume if one exists). It cannot resolve to `D:\ELOS_Data`, because that path does not exist in the guest and no channel exposes it.

**Verification required after install (before launch):** read the resolved path from the guest and confirm it is a guest-local path. Do not assume.

## Database content policy

| Item | Decision |
|---|---|
| Copy live business data into the VM | **NO** — not authorized |
| Copy the Phase-3 snapshot (`original.snapshot.db`) | **NO** at this stage |
| Use a fresh, disposable database initialized by ELOS | **YES — preferred** |
| Use the SQLite backup API if a snapshot is later needed | permitted, against a **copy**, never the live file |

Starting clean is deliberate: it exercises first-run provisioning in the original application, which is itself a behaviour the rebuilt system is known to fail (Phase-3 finding P0-01). A clean database therefore produces *more* audit value than a copy of live data.

## Verification checklist (post-creation, pre-launch)

| # | Check | Pass condition |
|---|---|---|
| 1 | `VBoxManage sharedfolder list elos-audit-original` | empty |
| 2 | Guest drive letters | no drive maps to a host path |
| 3 | Guest: `Test-Path D:\ELOS_Data` | `False` |
| 4 | Guest: resolved ELOS data path | guest-local |
| 5 | Host: live DB SHA-256 | unchanged |
| 6 | Guest network | host-only, no internet |
