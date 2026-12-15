# ELOS 4.2.0 — Simplest Safe Execution Method (No VM)

**Report ID:** ELOS-ISO-FEAS-02
**Type:** Read-only feasibility investigation
**Date:** 2026-12-13, 00:46–00:58 (GMT+2)
**Result:** **C — BLOCKED.** No host-based option satisfies all constraints. The specific blockers are identified in §8.

---

## 0. What I did and did not do

| Action | Status |
|---|---|
| Read application source (`D:\elos-full`) | done |
| Read installer format (signature scan, no extraction) | done |
| Read ACLs, accounts, registry references | done |
| Create a VM | **not done** |
| Download any Windows media | **not done** |
| Install any software | **not done** |
| Extract installer contents | **not done** |
| Create a user account | **not done** |
| Change any configuration | **not done** |
| Launch ELOS | **not done** |
| Write to `D:\ELOS_Data\elos.db` | **not done** — hash unchanged |

Live DB at start and end of investigation: `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4`, 2,527,232 bytes.

---

## 1. The two facts that decide everything

Everything below follows from two properties of the application, both verified in source.

### 1.1 `reg.exe` is spawned unconditionally at startup

`hasRegistry()` is not configurable — it is a hard-coded platform test:

```js
// main/platform.js:312
function hasRegistry(platform = current()) { return isWindows(platform); }
```

`getMachineId()` reads a local file first and only falls back to the registry — **but it always calls `_persistMachineId()`, which writes the registry on every run**:

```js
// license.js — getMachineId()
if (found) {
  this._cachedMachineId = found;
  this._persistMachineId(found);     // ← unconditional
  ...
}

// license.js — _persistMachineId()
if (platform.hasRegistry()) {
  try { platform.writeActivationRegistry('MachineId', id); } catch (e) {}
}
```

`_persistMachineId` → `reg add "HKCU\Software\ELOS\Activation" /v MachineId …`.

**Consequence:** there is no supported configuration — no environment variable, no flag, no data path, no marker file — that prevents the application from spawning `reg.exe` on Windows. It happens on every start.

All four registry call sites are wrapped in `try { … } catch (_) {}`, so the *application* survives a blocked `reg.exe`. But the host's execution sandbox terminates the **launching command** when the spawn is intercepted. That is what ended the earlier attempts, and the block notice explicitly forbids retrying through another shell or script.

### 1.2 The machine identity is derived from physical hardware

```js
// main/platform.js:349 — hardwareFingerprint()
const cpu  = runPS('(Get-CimInstance -ClassName Win32_Processor).ProcessorId');
const mb   = runPS('(Get-CimInstance -ClassName Win32_BaseBoard).SerialNumber');
const disk = runPS('(Get-CimInstance -ClassName Win32_DiskDrive | Sort-Object Index | Select-Object -First 1).SerialNumber');
// → sha256(cpu + mb + disk + 'ELOS-MACHINE-ID-SALT-2024').substring(0,32).toUpperCase()
```

**Consequence:** on this machine, the ID is the same 32-character value for **every** Windows user, **every** data directory, and **every** `--user-data-dir`. A new user profile does not produce a new identity — it produces the identical ID, because the inputs are physical.

This is not a bug to work around; it is the intended anti-cloning design. But it means the constraint *"do not reuse host machine identity"* is **unsatisfiable by any process running on this host**.

---

## 2. Option 1 — Portable or extracted application

### Verified

| Question | Finding |
|---|---|
| Installer type | **NSIS** (`Nullsoft.NSIS.exehead` signature present) |
| Contents extractable without installing? | Technically yes in principle (NSIS is a known archive format), **but no extraction tool is present** — no 7-Zip; WinRAR ships only `Rar.exe`/`UnRAR.exe`, which cannot open NSIS. Installing one is forbidden by this task. |
| Are the payload strings visible? | **No** — the NSIS data block is compressed; scanning the file tail found none of `Software\ELOS`, `app.asar`, `resources`, or the uninstall key. Contents cannot be characterised without extraction. |
| Does extraction matter? | **No.** The installed application already exists at `C:\Program Files\ELOS\ELOS Accounting` and is byte-identical to the shipped `app.asar` (274/274 files, established in Phase 3). Extraction would reproduce a copy of something already present and hash-verified. |
| Does the app need install-time registry entries? | **No.** A full-text scan of the codebase found **zero** `HKLM` / `HKEY_LOCAL_MACHINE` references. The only key used anywhere is `HKCU\Software\ELOS\Activation`, and it is created **at runtime** by `reg add`, not by the installer. |
| Separate user-data directory via supported Electron option? | **Yes.** `app.getPath('userData')` is used for `data-path.json`, `startup.log`, and cache policy. The standard Chromium switch `--user-data-dir=<path>` relocates all of it. Additionally `app.requestSingleInstanceLock()` is scoped to that path, so a second instance with a different `--user-data-dir` does not fight the first. |
| Disposable database directory? | **Yes.** `ELOS_DATA_PATH` takes absolute priority when the directory is writable (`main/data-path.js:66–73`). |

### Unverified assumptions
- That the NSIS installer contains no post-install custom action required for the app to start (cannot be confirmed without extraction or installation).
- That the installer's payload equals the installed tree (strongly implied by the byte-identical `app.asar`, but not proven for all 76 files).

### Remaining risks
- A portable copy still runs on this hardware → same machine ID (§1.2).
- A portable copy still spawns `reg.exe` at startup → same sandbox block (§1.1).

### Required user actions
None — because the option cannot proceed regardless.

### Can it launch the original UI?
**No.** Not because of packaging, but because the launched process will always attempt `reg.exe`, and this sandbox terminates the launch on that spawn.

---

## 3. Option 2 — Separate Windows user profile

### Verified

| Aspect | Finding |
|---|---|
| Electron user data | **Separated.** `%APPDATA%` is per-user; `%APPDATA%\ELOS\machine.id`, `%APPDATA%\elos-accounting`, `%LOCALAPPDATA%\ELOS\.tsd` all become profile-local. |
| `HKCU` registry | **Separated.** A new profile gets its own hive, so `HKCU\Software\ELOS\Activation` would be fresh — including the trial `TS` value. |
| Machine identity | **NOT separated.** Hardware-derived (§1.2) → identical 32-char ID in every profile. |
| Application installation | **Shared.** `C:\Program Files\ELOS` is machine-wide. |
| Live data access | **NOT isolated — and this is disqualifying.** |

**ACL evidence on the live data root:**

```
D:\ELOS_Data  NT AUTHORITY\Authenticated Users:(I)(M)
              NT AUTHORITY\Authenticated Users:(I)(OI)(CI)(IO)(M)
              BUILTIN\Users:(I)(RX)
```

`Authenticated Users` holds **(M) = Modify** — inherited, not explicit. A newly created local account is an authenticated user, so it would have **read *and write*** access to `D:\ELOS_Data\elos.db`.

This is exactly the trap the task warned about: *"Do not assume that changing the database path alone provides complete isolation."* A second profile changes the *path the app uses*, but nothing about the *filesystem permissions that protect the live file*.

| Other shared state | Shared? |
|---|---|
| Services | yes |
| Network stack and internet route | yes |
| `C:\ProgramData` | yes |
| Machine-wide policy (including the `reg.exe` block) | yes — applies to any process I spawn, under any account |

### Unverified assumptions
- That a second account could be created without elevation (it cannot — `New-LocalUser` requires admin; current token is a filtered administrator token).

### Remaining risks
- **Live data is writable by the test account** — the single most important constraint fails outright.
- The sandbox block is machine-level, so a different account does not escape it.
- Machine identity is unchanged.

### Required user actions
Creating the account (admin elevation) — but there is no reason to, because the option fails isolation and fails launch.

### Can it launch the original UI?
**No** — same `reg.exe` block, plus it would place live data at risk.

---

## 4. Option 3 — Existing lightweight isolation capabilities

### Verified inventory

| Capability | Present? | Why it cannot help |
|---|---|---|
| Windows Sandbox | **No** — `WindowsSandbox.exe` absent; edition-locked to Pro/Enterprise | unavailable on Windows 11 Home |
| Hyper-V | **No** — `vmms` not installed; Pro/Enterprise only | unavailable |
| Windows Defender Application Guard | No | Enterprise only |
| AppContainer / UWP sandboxing | No | requires repackaging the app — forbidden |
| `runas /trustlevel` | Deprecated | does not virtualise registry or filesystem |
| UAC file/registry virtualisation | No | applies only to legacy 32-bit apps without manifests |
| Restricted tokens | No | no filesystem/registry virtualisation |
| MSIX / Dynamic Dependency | No | requires repackaging |

**Windows 11 Home has no built-in isolation primitive that provides a separate registry *and* filesystem *and* normal Windows API behaviour.** That combination is precisely what a VM provides and what Home edition omits.

### Can it launch the original UI?
**No** — nothing available.

---

## 5. Option 4 — Existing vendor diagnostic capabilities

This is the most interesting option, and it is genuinely well-designed — but it does not solve the launch problem.

### Verified: the vendor ships a documented detached mode

`main/detached-guard.js` implements a marker-file mechanism (`.ELOS_DETACHED` inside the data directory). Its own header describes exactly our scenario — a developer taking a copy of a customer's database to inspect a fault.

When the marker is present, at boot it:

```js
process.env.ELOS_DETACHED_CLONE = '1';
for (const key of ['ELOS_SYNC_PROXY_URL', 'SUPABASE_SHOP_ID', 'SUPABASE_URL']) delete process.env[key];
```

and it logs the channels it cuts:

| Channel cut | Effect |
|---|---|
| Cloud backup upload (`cloud-backup.js`) | database file is **not** uploaded |
| Mobile sync (`supabase-sync.js`) | no rows pushed to the customer's account |
| Branch sync | no branch traffic |
| Auto-registration on the service | no registration |
| Licence seat transfer / migration (`license.js`) | no seat movement |

This directly addresses the production-network constraint: it removes the hard-coded `https://oiyvpocbwmysuuwezagm.supabase.co` and `https://crm.elos-system.com/proxy` from the environment **before** any network call, and the comment explains the ordering trap (`config.js` re-injects production URLs unless `ELOS_DETACHED_CLONE` is set first).

**What it does *not* do:** it does not disable local licence validation, does not change business logic, and — critically — **does not avoid `reg.exe`**. `_persistMachineId` still runs.

### Other vendor-supported levers

| Lever | Supported? | Effect |
|---|---|---|
| `ELOS_DATA_PATH` | Yes, documented in `data-path.js` | relocates the database |
| `--user-data-dir` | Yes, standard Electron switch | relocates profile data |
| `.ELOS_DETACHED` marker | Yes, vendor diagnostic | cuts all five network channels |
| CLI capture mode (`--capture`, `--capture-login`) | **No — does not exist in the original.** A `process.argv` scan of `D:\elos-full\main.js` returned nothing; those flags exist only in the rebuilt app. | n/a |

### Unverified assumptions
- That detached mode leaves the UI fully navigable (it should — it only removes network channels).
- That the app starts without a valid licence when the proxy is empty. **Unknown.** It may fall to trial, or refuse.

### Remaining risks
- `reg.exe` still spawned → sandbox still terminates the launch.
- Machine identity still the host's (§1.2).
- Activating detached mode means **creating a marker file** — i.e. changing configuration, which this task forbids ("Do not create accounts, extract files, change configuration…"). Reported only, not applied.

### Required user actions
Would require creating `.ELOS_DETACHED` and setting `ELOS_DATA_PATH` — both are configuration changes, outside this task's scope.

### Can it launch the original UI?
**No** — it solves the network problem cleanly, but not the `reg.exe` problem.

---

## 6. Comparison table

| Alternative | No VM required | No security-policy changes | Live data isolated | Production network blocked | Licensing preserved | Practical |
|---|---|---|---|---|---|---|
| **1. Portable / extracted app** | ✅ Yes | ✅ Yes | ⚠️ Partial — `ELOS_DATA_PATH` only; same filesystem, ACL grants Modify to all users | ⚠️ Partial — needs detached marker; otherwise production URLs are injected | ⚠️ Partial — local validation intact, seat transfer would be cut | ❌ **No** — spawns `reg.exe`; reuses host machine ID |
| **2. Separate Windows profile** | ✅ Yes | ✅ Yes | ❌ **No** — `Authenticated Users:(M)` on `D:\ELOS_Data` | ❌ No — same network stack | ✅ Yes — untouched | ❌ **No** — live data writable; `reg.exe` still blocked |
| **3. Existing isolation features** | ✅ Yes | ✅ Yes | — | — | — | ❌ **No** — nothing available on Windows 11 Home |
| **4. Vendor diagnostic mode** | ✅ Yes | ✅ Yes | ✅ Yes — with `ELOS_DATA_PATH` | ✅ **Yes** — all 5 channels cut by design | ⚠️ Partial — seat transfer cut; local validation unchanged | ❌ **No** — `reg.exe` still spawned; activating it is a config change |

No row is practical. Three of four fail on the same point; Option 2 fails on two.

---

## 7. Per-alternative summary

| | Can launch the UI? | Deciding factor |
|---|---|---|
| Option 1 | **No** | `reg.exe` spawn + host machine ID |
| Option 2 | **No** | live data ACL + `reg.exe` spawn |
| Option 3 | **No** | no capability exists on Home |
| Option 4 | **No** | `reg.exe` spawn (network problem *is* solved) |

---

## 8. Final decision

### **C — BLOCKED**

No host-based option satisfies all mandatory constraints. Three constraints prevent it, and they are independent:

### Constraint A — the sandbox's `reg.exe` interception (blocks all four options)

> *"Do not weaken the existing execution sandbox or security policy."*

The application spawns `reg.exe` on **every** startup via `_persistMachineId`, and `hasRegistry()` is a hard-coded `isWindows()` test with no override. There is no supported way to prevent that spawn without modifying the application — which is forbidden. The block notice also forbids retrying through another shell or script.

**This is the constraint that ends the investigation.** Every option runs on this host, under this sandbox, and therefore hits the same wall.

### Constraint B — host machine identity is unavoidable on the host

> *"Do not reuse host machine identity, trial state, registry activation values, or production credentials."*

The machine ID is `sha256(ProcessorId + BaseBoardSerial + DiskSerial + salt)` — a function of **physical hardware**. A different user, a different data directory, and a different `--user-data-dir` all produce the **same** ID. Only different hardware (a VM, or another machine) yields a different identity.

**This constraint cannot be satisfied by any process on this host, by construction.**

### Constraint C — Option 2 leaves live data writable

> *"Do not assume that changing the database path alone provides complete isolation."*

`D:\ELOS_Data` grants `NT AUTHORITY\Authenticated Users:(M)` — **Modify**, inherited. A second local account would have write access to the live database. Path redirection is not isolation.

### Why this is not a solvable engineering problem here

The honest framing: this is not a packaging or configuration puzzle. Two of the three blockers are **properties of the host** (a process-creation policy, and a hardware-derived identity), and the third is a **permission on the live data folder**. None can be changed without violating a constraint in this brief. The brief's own instruction applies:

> *"If a proposed method requires violating any of these constraints, STOP and report the blocker. Do not attempt an alternative that silently weakens the same protection."*

I am stopping.

---

## 9. What would actually work

For completeness — not a recommendation to act, and not executed:

| Path | Satisfies all constraints? | Note |
|---|---|---|
| **Windows VM** (previous assessment, `ELOS-ISO-ASSESS-01`) | **Yes**, subject to licensing | different virtual hardware → new machine ID; own registry; own filesystem; host-only network; `reg.exe` works normally because it is a guest process |
| A **different physical machine** | Yes | same reasoning, less controllable |
| Modifying the app to skip the registry | No — forbidden | would also be a code change |
| Weakening the sandbox blacklist | No — forbidden | and would not fix identity |

**The VM remains the only path that satisfies every constraint in both briefs.** The blocker there is not isolation — it is licensing over a severed network, which is outcome **B**, not **C**.

---

## 10. Assumptions and limits of this report

**Assumptions**
1. That a blocked `reg.exe` spawn causes the sandbox to terminate the launching command (observed twice; mechanism inferred, not documented).
2. That `--user-data-dir` is honoured (standard Electron behaviour; not tested by launching).
3. That the installed tree equals the installer payload (supported by the byte-identical `app.asar`, not proven file-by-file).

**Not verified**
- Whether ELOS starts successfully under detached mode with an empty proxy.
- Whether the NSIS installer contains post-install custom actions.
- Whether a second account could be created (requires elevation, not attempted).

**Explicitly not claimed**
- That any option here can launch the original UI. None can.
- That UI parity has been established. It has not, and this investigation did not attempt it.

---

*End of report — ELOS-ISO-FEAS-02. Awaiting approval; no environment, account, or configuration has been created or changed.*
