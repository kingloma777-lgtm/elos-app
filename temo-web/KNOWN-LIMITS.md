# KNOWN-LIMITS.md — the first credential, and where it stops working

This file records one limit honestly, because it is the first thing that will
break as the product grows, and because the fix is a decision about money and a
gateway rather than a decision about code.

## The limit

**The operator-issued first credential works to roughly fifty merchants. Past
that it is manual work, and it degrades in a way that is invisible until it is
already a problem.**

## What the flow actually is

There is no email infrastructure on this host, so a merchant cannot be sent a
link. The first credential is therefore issued by a human:

1. The operator creates the account in `/op/accounts/new`. This writes the
   account, its head-office branch, and its first licence in one transaction.
2. The operator presses **issue a code** on the account page. A single-use code
   is stored as a SHA-256 hash with a 24-hour expiry.
3. The operator reads that code to the merchant — on the phone, or over WhatsApp
   — because there is nowhere else to send it.
4. The merchant signs in at `/m/login` with their WhatsApp number and the code,
   and sets a password.

Step 3 is the whole problem. It is a human in the loop, holding a secret in
their short-term memory and speaking it aloud.

## Why fifty

The arithmetic, not a measurement:

- One issue-and-read-aloud cycle is two to four minutes of operator attention:
  open the account, press the button, read eight characters, confirm the
  merchant wrote them down, wait for them to sign in, answer the first question
  they always ask.
- Fifty merchants is therefore two to three hours of pure credential handling.
  That is a working morning, and it is fine: it happens once, at onboarding, and
  the operator is also the person selling.
- Past fifty, onboarding stops being a task the operator does between other
  things and becomes the thing they do instead of selling. The queue forms, and
  the pressure to work around it forms with it — a code read to the wrong
  number, a code reused, a password set by the operator "to save time", which
  defeats the entire design.

The number is a judgement about attention, not a database limit. The table will
happily hold a hundred thousand codes.

## What breaks, specifically

| Symptom | Why |
| --- | --- |
| Onboarding queue | The operator is the bottleneck; nothing can be issued without them |
| Codes read to the wrong number | A verbal channel has no delivery confirmation |
| Codes that expire before use | 24 hours is short when the merchant has to be called back |
| Shared passwords | The temptation to "just set one for them" grows with the queue |
| Support load | Every failed first sign-in is a phone call, and it is the same call |

None of these are security holes in the code. They are the cost of a human
channel, and they are paid in the operator's time and in mistakes.

## The future path, named and not built

The fix is a delivery channel, and the cheapest one that needs no new
infrastructure is **SMS OTP through a gateway**:

- the operator creates the account and presses **send** instead of **read out**;
- the gateway delivers a six-digit code to the WhatsApp number already on file;
- the merchant enters it, sets a password, and is in — with no human in the
  middle and a delivery receipt to prove it.

The schema is already shaped for it: `login_codes` stores a hash and an expiry
and does not care how the plaintext reached the merchant, and `accounts.whatsapp`
is the unique identity the code would be sent to.

**It is not built, and this file exists so that nobody believes it is.** Building
it requires three things this phase does not have: a gateway account with a
per-message cost, a decision about who pays for failed deliveries, and a rate
limit that is per-number rather than per-IP so an SMS bill cannot be run up by
an attacker. Those are commercial and operational decisions, not code.

Until then: fifty merchants is the honest ceiling, and the operator-issued code
is the correct mechanism below it.
