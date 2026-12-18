# NOT-BUILT.md

Deliberately absent from v1. Each line says what is missing and why, so nobody
mistakes the gap for an oversight.

- **Payment gateway and card handling** — no card data ever reaches this server: a gateway would pull PCI scope onto a shared host, and a merchant account is a commercial step that has not happened yet. Money arrives by InstaPay, Vodafone Cash or bank transfer, and an operator confirms the reference by hand.
- **Mobile app backend** — there is no mobile client yet. Every table that could ever hold shop data already reserves `store_id`, so adding one later is a new table and a new route, not a rewrite.
- **Plaintext sync relay** — the hub (`/api/hub/*`, see API.md / HUB-API.md) relays and stores *client-encrypted ciphertext only*: the server holds no key, cannot decrypt a backup or a sync envelope, and refuses plaintext envelopes. What remains deliberately absent is any form of server-readable shop data, key escrow, or support recovery of a lost client key — losing the key material makes hub backups unreadable, by design.
- **Cross-network branch pairing** — a new branch joins with a one-time code issued by HQ and syncs through the encrypted hub; there is no direct cross-network (WAN) peer channel between branches, because opening inbound ports on shop routers is a support and security liability the hub design deliberately avoids.
- **Hub housekeeping** — sync envelopes are auto-pruned only after every other branch of the account has acked them past the retention grace (a long-offline branch still never silently loses history; it blocks cleanup/quota and is named as a blocker, and a branch behind the compaction floor gets an explicit `history_gap` + snapshot-restore path — see API.md). Still absent: blob files orphaned by account/branch deletion are not swept yet, raw backup uploads are buffered in memory (≤200 MiB) rather than streamed to disk, and there is no push/websocket channel: sync pull is polling.

Also not built, on purpose: no background worker, no queue, no websocket
channel, no Redis. The host gives one HTTP request and a five-minute cron, and
the design fits inside that rather than pretending otherwise.
