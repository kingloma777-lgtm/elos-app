# Security Verification — Policy Unchanged

Captured: 2026-12-13 00:40–00:50 GMT+2

## Purpose

Prove that preparing the isolated environment neither required nor caused any weakening of the host's security posture, and that no blacklist entry was touched.

## Recorded baseline (read-only queries)

| Control | Value | Meaning |
|---|---|---|
| `Win32_DeviceGuard.VirtualizationBasedSecurityStatus` | **2** | VBS **running** |
| `Win32_DeviceGuard.SecurityServicesRunning` | **2** | HVCI / Memory Integrity **running** |
| `Win32_DeviceGuard.SecurityServicesConfigured` | 2 | configured |
| `Win32_DeviceGuard.CodeIntegrityPolicyEnforcementStatus` | **2** | **enforced** |
| `Win32_ComputerSystem.HypervisorPresent` | True | Windows hypervisor active |

## `reg.exe` blacklist

| Action taken | Status |
|---|---|
| Removed `reg.exe` from any blacklist | **NO** |
| Attempted to bypass the block | **NO** |
| Re-ran a blocked command through another shell | **NO** |
| Modified Windows registry to force compatibility | **NO** |
| Modified `app.asar`, the executable, or installed files | **NO** |

The block remains fully in force on the host. The proposed VM does not interact with it: guest processes are not host processes, and the guest registry is the guest's own. The host policy is neither consulted nor altered.

## Why NEM/WHPX does not weaken security

VirtualBox's fallback to NEM means it **uses** the Windows hypervisor rather than competing with it. `WinHvPlatform.dll` is a Microsoft-supplied API. VBS and HVCI remain enabled and enforcing — evidenced by `VBS_STATUS = 2` and `SecurityServicesRunning = 2` recorded **after** the Kali VM had already run under NEM (its saved state dates from 2026-11-08, before this assessment).

In other words: the coexistence path was already in production use on this machine, with the security posture intact.

## Changes made to the host by this assessment

| Category | Count |
|---|---|
| Files modified in the ELOS installation | 0 |
| Registry writes | 0 |
| Security policy changes | 0 |
| Blacklist changes | 0 |
| Live database writes | 0 |
| Files created outside `D:\temo\AUDIT-WINDOWS-ISOLATED\` | 0 |

## Live database — before/after

| | At assessment start | At assessment end |
|---|---|---|
| SHA-256 | `438adf5a7485a5f9139c902a135371149e6721b86901e5eac5241faa15b7b9b4` | identical |
| Size | 2,527,232 | identical |
| mtime | 2026-12-13 00:33:02 | identical |

## Limitation

`Get-WindowsOptionalFeature` requires elevation and returned `The requested operation requires elevation`. Feature state was therefore established by other read-only means: service presence (`vmms` not installed), binary presence (`WindowsSandbox.exe` absent), edition (`Windows 11 Home`), and `VBoxManage` behaviour. No elevation was requested, because requesting it would itself be a change in operating conditions.
