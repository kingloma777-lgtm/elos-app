# Environment Assessment — Isolated Windows Environment for ELOS 4.2.0

**Report ID:** ELOS-ISO-ASSESS-01
**Phase:** 2 — Read-Only Environment Assessment
**Date:** 2026-12-13, 00:40–00:50 (GMT+2)
**Status:** Assessment complete. **No VM created. No file copied. Original application not launched.**

---

## 0. Bottom line

| Question | Answer |
|---|---|
| Can an isolated Windows environment be prepared **without** weakening the security policy? | **YES** |
| Is the required technology already present and proven working on this host? | **YES** — VirtualBox 7.2.8 running via NEM/WHPX, with a VM already successfully used on 2026-11-08 |
| Is the original application obtainable by the preferred route (installer)? | **YES** — official 4.2.0 setup package found and hashed |
| Is the live database reachable from such a VM? | **NO** — no junctions, no shared folders, no host data path mapping |
| Will ELOS complete startup inside the VM? | **UNKNOWN — likely blocked by licensing.** Projected outcome **B (PARTIALLY READY)** |
| Blocking constraints discovered | **RAM (0.8 GB free of 11.7 GB)** and **no Windows installation media present** |

**No safety constraint was violated.** Every check below was read-only.

---

## 1. Host platform

| Property | Value | Source |
|---|---|---|
| OS | Microsoft Windows 11 **Home Single Language** | `Win32_OperatingSystem.Caption` |
| Version / Build | 10.0.26300 / 26300 | same |
| Architecture | 64-bit | same |
| Installed | 2026-03-18 | same |
| Manufacturer / Model | LENOVO / 83GS | `Win32_ComputerSystem` |
| CPU | 12th Gen Intel Core i5-12450HX, 12 logical / 8 cores | `Win32_Processor`, `VBoxManage list hostinfo` |
| RAM total | **11.7 GB** | `Win32_ComputerSystem.TotalPhysicalMemory` |
| RAM free at assessment | **0.8 GB** | `Win32_OperatingSystem.FreePhysicalMemory` |
| Disk C: | 347.1 GB total, **97.3 GB free** | `Win32_LogicalDisk` |
| Disk D: | 127.6 GB total, **56.3 GB free** | same |
| Hypervisor present | True | `Win32_ComputerSystem.HypervisorPresent` |

### 1.1 Why the CPU reports virtualization as disabled

`Win32_Processor.VirtualizationFirmwareEnabled = False`, `SLAT = False` — but this is **not** a firmware problem:

```
VBS_STATUS (VirtualizationBasedSecurityStatus) = 2   → running
SecurityServicesRunning = 2                          → HVCI / Memory Integrity running
CodeIntegrityPolicyEnforcementStatus = 2             → enforced
```

VBS/HVCI has claimed VT-x, so WMI reports it as unavailable to other consumers. VirtualBox confirms the hardware is capable:

```
Processor supports HW virtualization: yes
Processor supports nested paging: yes
Processor supports unrestricted guest: no
Processor supports nested HW virtualization: no
```

**Consequence:** VT-x cannot be used directly, and nested virtualization is unavailable — but this does not prevent running a VM.

---

## 2. Virtualization options

| Option | Availability on this host | Verdict |
|---|---|---|
| **Hyper-V** | `vmms` **NOT-INSTALLED**. Requires Windows Pro/Enterprise/Edu. Host is **Home**. | **UNAVAILABLE** |
| **Windows Sandbox** | `WindowsSandbox.exe` **ABSENT**. Requires Pro/Enterprise. | **UNAVAILABLE** |
| **VirtualBox** | **7.2.8r173730 installed** at `C:\Program Files\Oracle\VirtualBox`. `VBoxSup` driver **Running/System**, `VBoxNetLwf` Running, `VBoxNetAdp` Running. One VM registered. | **AVAILABLE — selected** |
| **VMware** | No `C:\Program Files\VMware`, no `vmrun` | **NOT INSTALLED** |
| **QEMU** | No `qemu-system-x86_64` | **NOT INSTALLED** |

### 2.1 Proof that VirtualBox actually executes on this host

This is the decisive evidence. The existing VM `kali-linux-2026.1-virtualbox-amd64` (config `D:\kali-linux-2026.1-virtualbox-amd64`, state `saved`, last state change **2026-11-08 12:23:30**) has a log proving a successful boot under the current security posture:

```
Using execution engine 1
HM: HMR3Init: Attempting fall back to NEM: VT-x is not available
NEM:  info: Found optional import WinHvPlatform.dll!WHvQueryGpaRangeDirtyBitmap
NEM:  info: Found optional import WinHvPlatform.dll!WHvResumePartitionTime
...
NEM:  info: Found optional import vid.dll!VidGetHvPartitionId
```

**Interpretation:** VirtualBox detected that VT-x was taken by VBS, fell back to **NEM (Windows Hypervisor Platform)**, loaded `WinHvPlatform.dll`, and the guest ran to a saved state. This is a legitimate, Microsoft-supported coexistence path. **Nothing was disabled to achieve it** — VBS/HVCI remain active.

This is exactly the property the task requires: a real Windows environment where legitimate Windows APIs, **including `reg.exe`**, work normally, without touching the sandbox policy.

### 2.2 Existing VM — must not be disturbed

| Property | Value |
|---|---|
| Name | `kali-linux-2026.1-virtualbox-amd64` |
| UUID | `e0b26239-4e20-4e3d-bff0-e44798844d54` |
| State | **saved** (suspended with saved state) |
| RAM allocated | 4686 MB |
| CPUs | 2 |
| Disk location | `D:\kali-linux-2026.1-virtualbox-amd64` |

**Risk:** this VM holds 4.6 GB of RAM allocation and is in a suspended state. It must be left untouched; the new VM must be created with a **distinct name and separate disk path**.

### 2.3 Host-only network already present

`Ethernet 2` = **192.168.56.1** — the VirtualBox Host-Only adapter. An isolated network segment already exists and can host the new VM with **no route to the internet**.

---

## 3. Resource feasibility

| Resource | Requirement (Windows 11 guest + ELOS) | Available | Verdict |
|---|---|---|---|
| Disk | 50–64 GB dynamic VDI | C: 97.3 GB free | **FEASIBLE** (allocate 60 GB dynamic) |
| RAM | 4 GB min, 8 GB recommended | **0.8 GB free / 11.7 GB total** | **CONSTRAINT** — host apps must be closed first |
| CPU | 2 vCPU | 12 logical | FEASIBLE |
| VT-x | required | present, owned by VBS → NEM | **FEASIBLE (proven)** |
| Nested virt | not required | unavailable | acceptable |
| Installation media | Windows 11 x64 ISO | **NONE FOUND** | **GAP — must be obtained** |

### 3.1 RAM is the binding constraint

The host has 11.7 GB total and **0.8 GB free** at assessment time. A Windows 11 guest cannot run in that state. Before any VM launch, the host must free memory. Known consumers observed:

- 4 `electron.exe` processes belonging to the rebuilt app (`D:\temo\elos-app`, user-data-dir `%APPDATA%\elos-app`, started 2026-12-12 20:23) — **~86 MB reported working set, but Electron reserves considerably more**.
- The suspended Kali VM reserves 4686 MB of allocation, though it does not consume it while suspended.

**This is an operational precondition, not a blocker.** Closing the stray rebuilt-app instance and other applications will recover several GB. It must be done by the user, not silently by this audit.

### 3.2 Missing installation media

No `.iso` file exists on `D:\`, `Downloads`, or `Documents`. Internet is reachable (`1.1.1.1:443` → True, `www.microsoft.com:443` → True), so a Windows 11 evaluation image can be downloaded — but that is a **~5.5 GB download and a licensing decision** that requires explicit approval before I initiate it.

**Note:** the guest does not need to be activated to run ELOS for UI comparison; an evaluation/unactivated install is sufficient for a disposable test environment. This must be confirmed as acceptable before proceeding.

---

## 4. Original application identity

### 4.1 Installed application

| Property | Value |
|---|---|
| Install path | `C:\Program Files\ELOS\ELOS Accounting` |
| File count | **76** |
| Total size | **359,752,164 bytes** |
| Executable | `ELOS Accounting.exe` — 188,830,208 bytes, 2026-12-03 22:47:08 |
| Executable SHA-256 | `F87987B2A0519030DDBBD31EAAA04D04CE6443D16A6ABD984EF2905E33118403` |
| `resources\app.asar` | 78,319,954 bytes, 2026-12-03 22:47:08 |
| `app.asar` SHA-256 | `74A8D2D8D245A23D6DF162954F7929FC54D6EFA6070A10FB974554D54A2C72F9` |
| Version | **4.2.0** (confirmed from installer metadata) |

### 4.2 Installer — preferred acquisition route (Section 4.1 of the brief)

**Found and verified:**

| Property | Value |
|---|---|
| Path | `C:\Users\eslam\Downloads\ELOS-Accounting-V4-4.2.0-Setup.exe` |
| Size | 104,076,860 bytes |
| Modified | 2026-12-03 22:47:12 |
| SHA-256 | `D315805CBEA41E1B1F5D4D5707762588475CB54B0AD0E684979CB37C8FC5EE58` |
| FileVersion | **4.2.0** |
| ProductVersion | 4.2.0 |
| ProductName | ELOS Accounting |
| CompanyName | ELOS Development Team |

**This removes the need to copy installed application files at all.** The VM installs from the vendor package, producing its own clean installation. The installed copy on the host is used only as a reference for post-install integrity comparison (file count, sizes, hashes) — never copied, never modified.

This is the safest possible answer to Section 4: **route 1 (legitimate installer) is available**, so routes 2 and 3 are unnecessary.

### 4.3 `reg.exe` execution context (carried forward)

Unchanged from the Phase-3 diagnosis, restated for completeness:

| File:line | Call |
|---|---|
| `main/platform.js:310` | `ACTIVATION_REG_KEY = 'HKCU\\Software\\ELOS\\Activation'` |
| `main/platform.js:317` | `exec('reg query "HKCU\\Software\\ELOS\\Activation" /v <name>')` |
| `main/platform.js:327` | `exec('reg add "…" /v <name> /t REG_SZ /d <data> /f')` |

Callers: `license.js:160` (`TS` write), `:165` (`TS` read), `:356` (`MachineId` read), `:374` (`MachineId` write).

**Why a VM resolves this without touching policy:** the block observed on the host is applied by the agent's execution sandbox to processes in *its own* process tree. Inside a guest OS, `reg.exe` is a guest process operating on the guest's registry. The host policy is neither consulted nor weakened — it remains fully in force for the host, VBS/HVCI included.

---

## 5. Data paths — and what can read/write ELOS data

### 5.1 Live database (must never be touched)

| Property | Value |
|---|---|
| Path | `D:\ELOS_Data\elos.db` |
| Size | 2,527,232 bytes |
| SHA-256 at assessment | `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4` |
| mtime | 2026-12-13 00:33:02 |
| WAL / SHM | `elos.db-wal` 0 bytes, `elos.db-shm` 32,768 bytes |
| Tables / integrity | 114 / ok (verified in Phase 3) |

**The hash and mtime are identical before and after this assessment — the assessment wrote nothing.**

### 5.2 All discovered data-capable paths

| Path | Nature | Risk |
|---|---|---|
| `D:\ELOS_Data\` | **Live** data root: `elos.db`, `elos.dat`, `.tsd`, `trial-contact.json`, `backups\`, `data\`, `node_modules\` | **PROTECTED — never mount into VM** |
| `D:\ELOS_Data\data\` | Older data root (2026-12-09) with its own `elos.db` (2,473,984 bytes) | historical; also excluded |
| `D:\ELOS_Data\backups\` | `daily\`, `pre-join\` | contains business data — excluded |
| `%APPDATA%\ELOS\machine.id` | 32 bytes, machine identity | **host-specific — must not be reused** |
| `%APPDATA%\elos-accounting\` | Electron profile (Cache, Local Storage, Network) | excluded |
| `%LOCALAPPDATA%\ELOS\.tsd` | 161 bytes, trial state | host-specific — must not be reused |
| `C:\Program Files\ELOS\ELOS Accounting\` | installed binaries + `app.asar` | reference only, never modified |

### 5.3 Junction / symlink / mapped-drive check

```
Reparse points directly under D:\ELOS_Data : NONE
```

No junction, symbolic link, or reparse point exists at the top level of the live data root. `node_modules` is a real directory (`d-a-r---` = directory+archive+readonly, **not** a link).

**Implication for the VM:** there is no existing mechanism by which a guest could be silently redirected into live data. Isolation depends only on not creating such a mechanism — which the proposed design forbids.

---

## 6. Network exposure — production endpoints discovered

This is the most important isolation finding, and it changes the network design.

`D:\elos-full\config.js` (byte-identical to the shipped `app.asar`) contains **production endpoints compiled into the application**:

```js
const publicRuntimeDefaults = Object.freeze({
  NODE_ENV: defaultNodeEnv,
  SUPABASE_URL: 'https://oiyvpocbwmysuuwezagm.supabase.co',
  ELOS_SYNC_PROXY_URL: 'https://crm.elos-system.com/proxy',
});
```

| Endpoint | Purpose | Consequence if reachable |
|---|---|---|
| `https://oiyvpocbwmysuuwezagm.supabase.co` | **production cloud database** | the app would sync against live production data |
| `https://crm.elos-system.com/proxy` | production sync/licence proxy | trial claim + telemetry would hit production |

`license.js` calls `POST <proxyBase>/api/trial-claim` (`:204`) and two further `fetch` calls (`:619`, `:682`) using this base.

### 6.1 Mandatory network verdict

**The VM must have no internet route.** If it does, launching ELOS would contact production Supabase and the production proxy — violating constraint 9 (no production credentials / live data) and Section 6 of the brief.

**Design:** attach the VM **only** to the existing host-only adapter (`192.168.56.1`, `Ethernet 2`), or to an internal network with no NIC bridging. This yields:

| Question | Answer under this design |
|---|---|
| Can the VM reach the internet? | **No** |
| Can it reach production Supabase / proxy? | **No** |
| Can it reach the host? | Yes, on 192.168.56.0/24 only — and the host shares no folder |
| Can it reach `D:\ELOS_Data`? | **No** — no shared folder, no mapped drive, no guest additions sharing |
| Will ELOS attempt external calls? | **Yes** — trial claim and sync will be attempted and will fail |

### 6.2 Predicted licensing behaviour — stated honestly, not tested

With no network, ELOS will attempt `/api/trial-claim` and sync and receive connection failures. The four registry calls are `try/catch`-wrapped and degrade silently. The licence screen may then:

- fall back to a trial period anchored on the guest's fresh `TS` value, or
- refuse to proceed with a "cannot reach server" state.

**I do not know which, and I will not guess.** This is the single largest unknown, and it determines whether the outcome is **A (READY)** or **B (PARTIALLY READY)**. It can only be resolved by the approved smoke test in Phase 8.

**What will not be done, under any circumstance:** forging a licence response, patching verification, reusing the host's `machine.id` / `.tsd` / registry `TS`, or injecting production credentials. If licensing blocks startup, that is the boundary — documented and stopped at.

### 6.3 A note on `ELOS_DETACHED_CLONE`

`main/detached-guard.js` supports `ELOS_DETACHED_CLONE=1`, which blanks the service URLs — a vendor-provided diagnostic mode. It is **not** proposed for use: it changes application behaviour, and Section 11 forbids altering licensing logic. Recorded for completeness only.

---

## 7. Validation matrix (Section 7 of the brief)

Rows verifiable **now**, without creating anything:

| Requirement | Evidence | Status |
|---|---|---|
| VM is isolated | VirtualBox 7.2.8 + NEM/WHPX proven by Kali log; host-only adapter available | **VERIFIED (design)** |
| Live database is inaccessible | no junction/symlink under `D:\ELOS_Data`; no shared folder will be configured; VM has no host path mapping | **VERIFIED (pre-condition)** |
| No shared folders | to be asserted in `vm-configuration.md` at creation time | **PENDING (not created)** |
| Original installation unchanged | exe + asar SHA-256 recorded; installer route means no copying occurs | **VERIFIED (baseline)** |
| Security policy unchanged | VBS=2, HVCI=2, CodeIntegrity=2 recorded; nothing modified; `reg.exe` not removed from any list | **VERIFIED** |
| Test data directory separate | guest resolves its own `C:\ELOS_Data` by `data-path.js` logic; no host path reachable | **VERIFIED (design)** |
| No production credentials | fresh guest install; host `machine.id`, `.tsd`, registry `TS` **not** transferred | **VERIFIED (design)** |
| Network boundaries known | host-only / no internet; production endpoints identified and blocked by absence of route | **VERIFIED** |

**Per Section 7: the application must not be launched until every row is verified.** Two rows remain open because they can only be satisfied by the VM existing. That is why this phase stops here.

---

## 8. Proposed design — for approval, not yet executed

### 8.1 VM specification

| Item | Proposed value |
|---|---|
| Hypervisor | VirtualBox 7.2.8 (NEM/WHPX backend) |
| Name | `elos-audit-original` (distinct from the Kali VM) |
| Guest OS | Windows 11 x64 (evaluation or unactivated — to be approved) |
| vCPU | 4 |
| RAM | 4096 MB (**requires host memory to be freed first**) |
| Disk | 60 GB dynamically allocated VDI at `D:\VMs\elos-audit-original\` |
| Firmware | UEFI (Windows 11 requirement) |
| TPM | vTPM 2.0 (Windows 11 requirement) |
| Network | **Host-only `192.168.56.0/24` only** — no NAT, no bridged |
| Shared folders | **NONE** |
| Guest Additions | **not installed** (no host filesystem channel) |
| Clipboard / drag-drop | **disabled** |
| Snapshot | clean checkpoint before ELOS installation; second checkpoint before launch |

### 8.2 Sequence (each step gated on approval)

1. User frees host RAM and confirms the stray rebuilt-app instance may be closed.
2. User approves obtaining Windows 11 x64 media (~5.5 GB download) **or** supplies an ISO.
3. Create VM per 8.1. Assert no shared folders, host-only NIC.
4. Install Windows. Confirm guest has **no internet route** (`ping 1.1.1.1` fails; DNS unresolved).
5. Take **checkpoint 1** (clean OS).
6. Transfer `ELOS-Accounting-V4-4.2.0-Setup.exe` into the guest — **the only file that crosses the boundary**, via a one-shot ISO or a temporarily attached read-only virtual CD. Not a shared folder.
7. Install ELOS in the guest. Verify installed file count and `app.asar` SHA-256 match `74A8D2D8…` and exe matches `F87987B2…`.
8. Confirm resolved data path is inside the guest (e.g. `C:\ELOS_Data`), and that no path resolves to `D:\ELOS_Data`.
9. Take **checkpoint 2**.
10. **Smoke test only** (Section 8): launch, observe startup, record registry behaviour, licensing behaviour, DB initialization, navigation. No transactions.
11. Capture screenshots to `screenshots/`.

### 8.3 Files that will cross the host→guest boundary

Exactly one:

| File | SHA-256 |
|---|---|
| `ELOS-Accounting-V4-4.2.0-Setup.exe` | `D315805CBEA41E1B1F5D4D5707762588475CB54B0AD0E684979CB37C8FC5EE58` |

**No database. No `machine.id`. No `.tsd`. No `elos.dat`. No `trial-contact.json`. No credentials.** The guest starts from a clean, disposable database initialized by ELOS itself.

---

## 9. Outcome classification

Per Section 10, the projected outcome is:

### **B. PARTIALLY READY** (projected)

| Criterion | Status |
|---|---|
| Isolation technology available and proven | **YES** |
| Can be built without violating any constraint | **YES** |
| Can be built without changing the security policy | **YES** |
| ELOS will launch and complete startup | **UNKNOWN** — licensing over a severed network is the open question |

**It is not C (BLOCKED)**: no constraint must be violated, and the policy stays intact.

**It cannot yet be declared A (READY)**: nothing has been created, and startup is unproven.

---

## 10. What was executed, verified, inspected, untested

### Executed (commands run)
`Get-CimInstance` (OS, ComputerSystem, Processor, LogicalDisk), `Get-Service`, `Test-Path`, `Get-ChildItem`, `Get-FileHash`, `Get-Item`, `Get-NetIPConfiguration`, `Test-NetConnection`, `Get-ChildItem` on VBox logs, `VBoxManage --version / list vms / list runningvms / list hostinfo / showvminfo --machinereadable`.

### Verified (directly evidenced)
- Windows 11 **Home**; Hyper-V and Windows Sandbox unavailable by edition.
- VirtualBox 7.2.8 installed; `VBoxSup` driver running; **NEM/WHPX fallback proven by an existing VM's log**.
- VT-x present but owned by VBS (VBS=2, HVCI=2).
- 11.7 GB RAM total, **0.8 GB free**; C: 97.3 GB free, D: 56.3 GB free.
- Internet reachable from the host.
- **No Windows ISO present.**
- Installer present, version 4.2.0, hashed.
- Installed app: 76 files, 359,752,164 bytes, exe + asar hashed.
- No junctions/symlinks under `D:\ELOS_Data`.
- Production Supabase URL and production proxy URL compiled into the app.
- Live DB hash and mtime unchanged across the assessment.

### Inspected only (not executed)
- `config.js` runtime defaults; `license.js` fetch call sites; `main/platform.js` registry calls; `main/data-path.js` resolution order.
- Kali VM configuration (read via `showvminfo`, never started).

### Untested
- Whether ELOS completes startup in a network-severed guest.
- Whether a trial period is granted on a fresh machine.
- Whether the installer provisions `node_modules` (better-sqlite3) inside the guest.
- Guest performance under NEM with 4 vCPU.
- Whether the host sandbox interferes with `VBoxManage startvm` (expected not to — `VirtualBoxVM.exe` is spawned by the `VBoxSVC` service, outside the agent's process tree — but **unproven**).

---

## 11. Assumptions

1. The Kali VM's successful boot under NEM is representative of what a new VM will do.
2. An unactivated or evaluation Windows 11 guest is acceptable for a disposable test environment.
3. The vendor installer, when run in a clean guest, produces an installation functionally equivalent to the host's (to be proven by hash comparison in step 7).
4. Licensing will fail closed rather than silently contacting production — reinforced by the absence of a network route.
5. The user can free sufficient host RAM.

## 12. Unresolved risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| R1 | Licensing blocks startup entirely → no UI to compare | **High** | Documented as outcome B; stop at the boundary |
| R2 | Host RAM (0.8 GB free) insufficient; VM will not start or will thrash | **High** | Free memory before creation; 4 GB allocation |
| R3 | No Windows ISO; download requires approval and ~5.5 GB | Medium | Awaiting approval |
| R4 | Guest may still reach production if a NAT adapter is added by mistake | **High** | Host-only only; verify with `ping`/DNS test at step 4 |
| R5 | Installer may require internet for activation/updates | Medium | Observe; if it blocks, that is a documented boundary |
| R6 | Host sandbox may block `VirtualBoxVM.exe` | Low | Will surface at first `startvm`; report, do not work around |
| R7 | Accidental disturbance of the suspended Kali VM | Medium | Distinct name, distinct disk path, never touch `D:\kali-linux-2026.1-virtualbox-amd64` |

---

## 13. Decision requested

Per Section 11 — *"First deliver the read-only environment assessment. Do not create the VM or copy application files until the assessment identifies a safe, feasible approach and presents the proposed steps for approval"* — I am stopping here.

**Three approvals are needed before I proceed:**

1. **Windows 11 media** — approve a ~5.5 GB download of a Windows 11 x64 evaluation ISO, or supply an ISO path. Without media, no VM can be created.
2. **Host memory** — confirm I may close the stray rebuilt-app Electron instance (started 2026-12-12 20:23, `%APPDATA%\elos-app`) and that other applications will be closed, to free RAM for a 4 GB guest.
3. **Installer transfer method** — approve moving `ELOS-Accounting-V4-4.2.0-Setup.exe` into the guest via a one-shot read-only virtual CD (not a shared folder).

**Nothing has been created, copied, or launched. The live database is byte-identical to its state at the start of this assessment.**

---

*End of assessment — ELOS-ISO-ASSESS-01*
