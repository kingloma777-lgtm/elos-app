# SHA-256 Baseline — Original ELOS Application

Captured: 2026-12-13 00:40–00:50 GMT+2
Method: `Get-FileHash -Algorithm SHA256` (read-only)

## Installer (preferred acquisition route)

| File | Size (bytes) | SHA-256 |
|---|---|---|
| `C:\Users\eslam\Downloads\ELOS-Accounting-V4-4.2.0-Setup.exe` | 104,076,860 | `D315805CBEA41E1B1F5D4D5707762588475CB54B0AD0E684979CB37C8FC5EE58` |

Version metadata: FileVersion 4.2.0 · ProductVersion 4.2.0 · ProductName "ELOS Accounting" · Company "ELOS Development Team" · Modified 2026-12-03 22:47:12.

## Installed application (reference for post-install comparison)

| Item | Value |
|---|---|
| Path | `C:\Program Files\ELOS\ELOS Accounting` |
| File count | 76 |
| Total size | 359,752,164 bytes |

| File | Size (bytes) | SHA-256 |
|---|---|---|
| `ELOS Accounting.exe` | 188,830,208 | `F87987B2A0519030DDBBD31EAAA04D04CE6443D16A6ABD984EF2905E33118403` |
| `resources\app.asar` | 78,319,954 | `74A8D2D8D245A23D6DF162954F7929FC54D6EFA6070A10FB974554D54A2C72F9` |

## Live database (must remain unchanged)

| Item | Value |
|---|---|
| Path | `D:\ELOS_Data\elos.db` |
| Size | 2,527,232 bytes |
| SHA-256 | `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4` |
| mtime | 2026-12-13 00:33:02 |

## Use

After installing ELOS inside the guest, re-hash the guest's `ELOS Accounting.exe` and `resources\app.asar`. They must equal the values above. A mismatch means the installer produced a different build and must be investigated before any comparison is trusted.

## Limitations

- Only the executable and `app.asar` were hashed individually; the remaining 74 files are covered by the aggregate count and total size.
- Hashing reads file content only; no file attribute, timestamp, or ACL was altered.
