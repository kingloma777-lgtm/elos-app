# Branch sync (documented, not built)

The server never carries shop data. That is the product promise on the landing
page and the reason the licensing API is the only thing the desktop app talks to.

## v1: same-network direct sync

Branches on the same local network sync **directly**, machine to machine. One
branch (normally the HQ) runs as the sync host; the others connect to it over the
LAN. The server is not in the path, holds no copy, and cannot read the traffic.

Requirements:

- all branches on the same subnet, or a router that allows the chosen port
  between them;
- a fixed address for the host (DHCP reservation or a static IP);
- the host machine switched on during the sync window.

This is the supported case in v1.

## Cross-network branches: a tunnel is required

Two branches on different networks (different cities, or one on a mobile router)
cannot reach each other directly. They need a private link between the two
networks. Any of these works and none of them is built here:

- WireGuard on the two routers (preferred: small, fast, no account needed);
- Tailscale or ZeroTier (easier: no port forwarding, but a third party holds the
  coordination service);
- a site-to-site VPN if the ISP or router offers one.

Once the tunnel is up, sync behaves exactly like the same-network case: direct,
encrypted by the tunnel, never through Temo's server.

## Why not build a relay

A relay is the obvious engineering answer and the wrong product answer: every
sale would pass through a server we run, which is precisely the thing this
product promises not to do. It would also put a queue and a persistent connection
on a host that allows neither.

## What the server does know

Account, branch names, licence state, payments. Nothing about what was sold, to
whom, or for how much. If a future feature needs a number that only exists in the
shop's data (for example "total sales this month" on the merchant dashboard), that
number must be computed on the shop's machine and pushed as a summary — a
deliberate design change, not a quiet addition.
