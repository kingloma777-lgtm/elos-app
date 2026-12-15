# Network Isolation

Captured: 2026-12-13 00:40–00:50 GMT+2

## Production endpoints compiled into the original application

Source: `D:\elos-full\config.js` (byte-identical to the shipped `app.asar`).

```js
const publicRuntimeDefaults = Object.freeze({
  NODE_ENV: defaultNodeEnv,
  SUPABASE_URL: 'https://oiyvpocbwmysuuwezagm.supabase.co',
  ELOS_SYNC_PROXY_URL: 'https://crm.elos-system.com/proxy',
});
```

| Endpoint | Role | Must be unreachable from the VM |
|---|---|---|
| `oiyvpocbwmysuuwezagm.supabase.co` | production cloud database | **YES** |
| `crm.elos-system.com/proxy` | production sync + trial-claim proxy | **YES** |

Call sites that use the proxy base:

| File:line | Call |
|---|---|
| `license.js:204` | `POST <proxyBase>/api/trial-claim` |
| `license.js:619` | `fetch(url, …)` — sync transport |
| `license.js:682` | `fetch(url, …)` — sync transport |
| `main/windows.js:747` | `licenseManager.refreshTrialTelemetry({ proxyBase, … })` |

## Host network state

| Interface | Address | Note |
|---|---|---|
| `Wi-Fi` | 192.168.1.4 | host internet route |
| `Ethernet 2` | **192.168.56.1** | **VirtualBox Host-Only adapter** |
| `Ethernet` | 169.254.227.8 | link-local, unused |

Internet reachability from the host: `1.1.1.1:443` → **True**, `www.microsoft.com:443` → **True**.

## Required VM network design

| Setting | Value | Reason |
|---|---|---|
| Adapter 1 | **Host-Only, `192.168.56.0/24`** | reachable for management only |
| Adapter 2 | **none** | — |
| NAT | **disabled** | would grant internet → production exposure |
| Bridged | **disabled** | would place guest on the LAN |
| Shared folders | **none** | no host filesystem channel |
| Guest Additions | **not installed** | removes the sharing mechanism entirely |
| Clipboard / drag-drop | **disabled** | no data channel |

## Expected consequences inside the guest

| Question | Answer |
|---|---|
| VM can reach internet | **No** |
| VM can reach production Supabase | **No** |
| VM can reach production proxy | **No** |
| VM can reach host `D:\ELOS_Data` | **No** |
| ELOS will attempt external calls | **Yes** — trial claim + sync, both will fail |

## Verification to perform after VM creation (before installing ELOS)

1. In the guest: `ping 1.1.1.1` → must fail.
2. In the guest: `Resolve-DnsName oiyvpocbwmysuuwezagm.supabase.co` → must fail to resolve.
3. In the guest: `Resolve-DnsName crm.elos-system.com` → must fail to resolve.
4. `VBoxManage showvminfo elos-audit-original --machinereadable` → confirm `nic1="hostonly"`, `nic2="none"`.
5. Confirm no shared folder: `VBoxManage sharedfolder list elos-audit-original` → empty.

**If any check fails, ELOS must not be launched.**

## Licensing boundary — stated, not crossed

With the network severed, ELOS's trial-claim will fail. The outcome inside the guest is **unknown** and is the principal open question of this task. Two possibilities exist and neither is assumed:

- the app grants a trial anchored on the guest's fresh registry `TS`, and startup completes;
- the app refuses to proceed and displays a server-unreachable state.

**Prohibited under all circumstances** (Section 6 and constraint 9): forging a licence response, patching verification, replaying the host's `machine.id` / `.tsd` / registry `TS`, or injecting production credentials. If licensing blocks startup, that is the documented boundary — outcome **B** — and the audit stops there.

## Note on `ELOS_DETACHED_CLONE`

`main/detached-guard.js` supports `ELOS_DETACHED_CLONE=1`, which blanks the service URLs (vendor diagnostic mode). **Not proposed for use**: it alters application behaviour, and Section 11 forbids changing licensing logic. Recorded for completeness only.
