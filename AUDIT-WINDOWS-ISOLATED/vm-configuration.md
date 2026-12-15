# VM Configuration — PROPOSED, NOT CREATED

**Status: `NOT EXECUTED`.** This document is the design submitted for approval. No VM, virtual disk, ISO, or snapshot was created. `VBoxManage createvm` was never invoked.

## Host baseline

| Property | Value |
|---|---|
| Hypervisor | VirtualBox **7.2.8r173730** |
| Backend | **NEM / WHPX** (VT-x owned by VBS) — proven by the Kali VM log |
| Host OS | Windows 11 Home Single Language, build 26300 |
| CPU | i5-12450HX, 12 logical / 8 cores |
| RAM | 11.7 GB total, **0.8 GB free** |
| Disk C: | 97.3 GB free |
| Disk D: | 56.3 GB free |

## Proposed specification

| Item | Value | Rationale |
|---|---|---|
| Name | `elos-audit-original` | distinct from `kali-linux-2026.1-virtualbox-amd64` |
| Guest OS | Windows 11 x64 (evaluation / unactivated) | requires approval |
| vCPU | 4 | NEM does not support nested virt; 4 is ample |
| RAM | 4096 MB | **host must free memory first** |
| Disk | 60 GB VDI, dynamically allocated | Windows 11 min ~40 GB + ELOS 360 MB |
| Disk path | `D:\VMs\elos-audit-original\` | separate from `D:\kali-linux-2026.1-virtualbox-amd64\` |
| Firmware | UEFI | Windows 11 requirement |
| TPM | vTPM 2.0 | Windows 11 requirement |
| Graphics | VBoxSVGA, 128 MB | adequate for Electron |
| Network | Host-Only `192.168.56.0/24` only | no internet, no production reach |
| Shared folders | **none** | no host filesystem channel |
| Guest Additions | **not installed** | removes sharing mechanism |
| Clipboard / drag-drop | disabled | no data channel |
| Snapshots | 2 checkpoints | clean OS, then pre-launch |

## Planned command sequence (NOT executed)

```bash
VB="C:/Program Files/Oracle/VirtualBox/VBoxManage.exe"

# 1. create VM and disk
"$VB" createvm --name elos-audit-original --ostype Windows11_64 --register
"$VB" createmedium disk --filename "D:/VMs/elos-audit-original/elos-audit-original.vdi" \
        --size 61440 --format VDI --variant Standard

# 2. attach storage + UEFI + TPM
"$VB" storagectl elos-audit-original --name SATA --add sata --controller IntelAhci
"$VB" storageattach elos-audit-original --storagectl SATA --port 0 --device 0 \
        --type hdd --medium "D:/VMs/elos-audit-original/elos-audit-original.vdi"
"$VB" modifyvm elos-audit-original --firmware efi --tpm-type 2.0

# 3. resources
"$VB" modifyvm elos-audit-original --cpus 4 --memory 4096 --vram 128 --graphicscontroller vboxsvga

# 4. network — host-only ONLY, no NAT, no bridged
"$VB" modifyvm elos-audit-original --nic1 hostonly --hostonlyadapter1 "VirtualBox Host-Only Ethernet Adapter"
"$VB" modifyvm elos-audit-original --nic2 none

# 5. sharing disabled
"$VB" modifyvm elos-audit-original --clipboard-mode disabled --draganddrop disabled

# 6. attach install media (path pending approval)
"$VB" storageattach elos-audit-original --storagectl SATA --port 1 --device 0 \
        --type dvddrive --medium "<WINDOWS_11_ISO_PATH>"

# 7. snapshot after OS install
"$VB" snapshot elos-audit-original take "clean-os" --description "fresh Windows, no ELOS"
```

## Installer transfer (single file crosses the boundary)

The vendor installer is the **only** file that enters the guest:

| File | Size | SHA-256 |
|---|---|---|
| `ELOS-Accounting-V4-4.2.0-Setup.exe` | 104,076,860 | `D315805CBEA41E1B1F5D4D5707762588475CB54B0AD0E684979CB37C8FC5EE58` |

Proposed method: build a one-shot ISO containing only this file, attach it as a second DVD, copy inside the guest, then detach and delete. **Not** a shared folder — a shared folder would create exactly the host-filesystem channel the design forbids.

## Post-install verification (before any launch)

| # | Check | Pass condition |
|---|---|---|
| 1 | `VBoxManage showvminfo --machinereadable` | `nic1="hostonly"`, `nic2="none"` |
| 2 | `VBoxManage sharedfolder list` | empty |
| 3 | Guest `ping 1.1.1.1` | fails |
| 4 | Guest DNS for production hosts | fails to resolve |
| 5 | Guest `Test-Path D:\ELOS_Data` | `False` |
| 6 | Guest `ELOS Accounting.exe` SHA-256 | `F87987B2…` |
| 7 | Guest `resources\app.asar` SHA-256 | `74A8D2D8…` |
| 8 | Guest resolved ELOS data path | guest-local |
| 9 | Host live DB SHA-256 | `438adf5a…` unchanged |

**If any check fails, ELOS must not be launched.**

## Preconditions not yet met

| # | Precondition | Owner |
|---|---|---|
| 1 | Windows 11 x64 ISO obtained (~5.5 GB download, or supplied path) | **user approval required** |
| 2 | Host RAM freed (0.8 GB free → ≥5 GB free) | **user action required** |
| 3 | Installer transfer method approved | **user approval required** |
| 4 | Acceptance that an unactivated/evaluation guest is sufficient | **user confirmation required** |

## Risks specific to this configuration

| # | Risk | Mitigation |
|---|---|---|
| 1 | `VirtualBoxVM.exe` blocked by the host sandbox | expected not to be — spawned by `VBoxSVC` service, outside the agent process tree — but unproven; report, never work around |
| 2 | Guest thrashing at 4 GB with 0.8 GB host free | free memory first |
| 3 | Accidental disturbance of the suspended Kali VM | distinct name, distinct disk path |
| 4 | NEM performance overhead | acceptable for UI comparison |
| 5 | vTPM/UEFI edge cases on VirtualBox 7.2 under NEM | fall back to BIOS if Windows 11 setup refuses; document |

## Explicitly NOT done

- No `createvm`, `createmedium`, `modifyvm`, `snapshot`, `startvm` executed.
- No ISO downloaded.
- No file copied to or from any guest.
- No existing VM started, modified, or resumed.
