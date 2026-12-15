# NOT-BUILT.md

Deliberately absent from v1. Each line says what is missing and why, so nobody
mistakes the gap for an oversight.

- **Payment gateway and card handling** — no card data ever reaches this server: a gateway would pull PCI scope onto a shared host, and a merchant account is a commercial step that has not happened yet. Money arrives by InstaPay, Vodafone Cash or bank transfer, and an operator confirms the reference by hand.
- **Mobile app backend** — there is no mobile client yet. Every table that could ever hold shop data already reserves `store_id`, so adding one later is a new table and a new route, not a rewrite.
- **Sync relay** — branch-to-branch sync is direct between the shops, so the server never carries a single sale. A relay would put shop data on the server, which is the one thing this product promises not to do.
- **Cross-network sync** — v1 supports direct sync on the same local network. Two branches on different networks need a tunnel (WireGuard, Tailscale or similar) between them; that is documented in `docs/SYNC.md` as a deployment requirement and is not built here.

Also not built, on purpose: no background worker, no queue, no websocket
channel, no Redis. The host gives one HTTP request and a five-minute cron, and
the design fits inside that rather than pretending otherwise.
