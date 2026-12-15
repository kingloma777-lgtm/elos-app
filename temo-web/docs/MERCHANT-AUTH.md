# Merchant authentication

**Decision: the first credential is a one-time code issued by the operator. The
merchant redeems it once and sets their own password. After that, sign-in is
WhatsApp number + password.**

## Why not "a password set on first use"

A password set on first use only works if somebody can prove, at that moment,
that the person on the other end controls the number. With no email and no SMS
gateway, the only channel we have is a human on WhatsApp. So either:

1. the operator invents a password and tells it to the merchant — which means a
   permanent credential travelling in plaintext through a chat app, and being
   known to the operator forever; or
2. the operator issues a short-lived code, the merchant proves control of the
   number by receiving it, and chooses a secret nobody else ever sees.

Option 2 is the same number of steps for the merchant and strictly better for
everybody else.

## Why not "a one-time code every time"

Because we cannot send it. There is no WhatsApp Business API here (the brief
forbids a gateway), no SMS credits, and no email. A code per login would mean the
operator manually issuing one for every sign-in, which turns a self-service panel
into a call centre.

## The flow

```
operator                          merchant
   │  POST /op/accounts/:id/code
   │  → 8 hex chars, stored as sha256, 24h, single use
   │  ─── reads it off the panel and sends it on WhatsApp ───▶
   │                                  GET  /m/first   (number + code)
   │                                  POST /m/first   → session
   │                                  GET  /m/password
   │                                  POST /m/password (scrypt)
   │                                  → normal session from here on
```

Properties:

- **Single use.** `used_at` is set inside the same transaction that creates the
  session, so a code cannot be replayed even by a double submit.
- **24 hours.** Long enough for a merchant who reads WhatsApp tomorrow morning.
- **Hashed at rest.** The database holds `sha256(code)`, so a database dump does
  not yield working codes.
- **Audited.** `merchant.code_issued` and `merchant.code_used` both name the
  account, and the issued code names the operator.
- **Not the password.** The code never becomes a credential; it only opens the
  password-setting screen.
- **Recoverable.** A merchant who forgets the password asks the operator for a
  new code, which is the same audited path. There is no "reset link" to phish.

## What this deliberately is not

Not an identity provider. The WhatsApp number is an identifier we can verify once,
not a claim of legal identity — the operator creates the account from a lead, so
the account already carries a human decision. The panel shows nothing that the
number's owner should not see: branches, licences, payments.
