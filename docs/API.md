# HTTP API

Version 1 of the deployed Express backend contract. Route behaviour is based on
`src/routes`, `src/services`, and `src/repositories`; `BACKEND.md` and
`STATE_MACHINES.md` explain the design and lifecycle.

The machine-readable contract is [`openapi.yaml`](../openapi.yaml). Read this
alongside `BACKEND.md` for the schema and service rules, and
`STATE_MACHINES.md` for the lifecycle.

---

## 1. Conventions

### 1.1 Naming and casing

The current API uses `snake_case` for transaction and checkout fields and
`camelCase` account fields. Follow each route's documented shape. A future
version should unify these before claiming a camelCase-only contract.

| Layer | Casing |
| --- | --- |
| JSON on the wire | Route-specific; see below |
| SQL columns, ledger accounts | `snake_case` |

### 1.2 Money

Every transaction money field is an integer number of kobo named `*_kobo`.
Create accepts `amount_kobo` as a positive, safe JSON integer. A frontend that
collects Naira text must parse it at the UI boundary using decimal-string logic,
reject more than two fractional digits and unsafe values, then send integer
kobo. Do not use floating-point arithmetic for money.

### 1.3 Timestamps

ISO-8601 UTC with an explicit `Z`: `2026-10-03T21:47:57.428Z`. The one exception
is the evidence `timestamp` field, which is the same format.

### 1.4 Errors

Backend errors use `{ "error": { "code": string, "message": string } }`.
Validation failures may additionally include a `fields` array. Clients should
render `error.message`, not coerce the whole `error` object to a string.

```json
{ "error": { "code": "UNAUTHENTICATED", "message": "Authentication required" } }
```

| Status | Raised when |
| --- | --- |
| `422` | Validation failed, or the body was not the expected shape |
| `401` | No session, or the session is unreadable |
| `403` | Caller lacks a required role/capability, or origin is not allowed |
| `404` | Not found, **or** the caller is not a party (deliberately identical) |
| `409` | Illegal transition, duplicate email/phone, dispute already open |
| `429` | Throttled — sign-in, or recovery sends |
| `500` | Unexpected. Logged server-side, reported generically as `"Internal server error"` |

A `404` never distinguishes "no such transaction" from "not your transaction".
Distinguishing them enumerates references, so a caller who guesses a reference
learns nothing about whether it exists.

Common error code → status mapping:

| `code` | Status |
| --- | --- |
| `VALIDATION` | 422 |
| `NOT_FOUND` | 404 |
| `FORBIDDEN` | 403 |
| `CONFLICT` | 409 |
| `INVALID_TRANSITION` | 409 |

### 1.5 Authentication

Authenticated account, transaction, evidence, and admin routes require the
session cookie. Public exceptions include auth and health routes,
`GET /checkout/:token`, and provider webhooks, which use their own verification.

| Property | Value |
| --- | --- |
| Name | `verispon_session` |
| Value | `base64url(payload).base64url(hmac_sha256(payload))` |
| Payload | `{ accountId, issuedAt }` |
| Lifetime | 7 days |
| Flags | `HttpOnly`, `Path=/`, `SameSite` follows `SESSION_SAME_SITE` (the Render blueprint sets `none`); `Secure` in production or with `SameSite=None` |

`SESSION_SECRET` must be at least 32 characters. Without it, production **fails
closed**: every session is rejected rather than falling back to a default.

The cookie contains only the account ID and issue time; the account is re-read
from the store on every request, so a soft-deleted account stops working
immediately without a revocation list. Roles are never taken from the cookie.

### 1.6 Idempotency

Mutating transaction, dispute, evidence-upload, and webhook operations that call
`idempotencyContext` require an `Idempotency-Key` header. Reusing a key with a
different request body returns `409`. Some account mutations and evidence
deletion do not yet use this mechanism.

---

## 2. Reference formats

Public references are short and quoted aloud in WhatsApp messages. Current
repositories generate random six-digit references; they are not database
sequences.

| Kind | Format | Example | Source |
| --- | --- | --- | --- |
| Account | `VSP-` + 6 digits | `VSP-123456` | `PostgresAccountRepository` |
| Transaction | `VSP-` + 6 digits | `VSP-654321` | `PostgresTransactionRepository` |
| Checkout token | 32 lowercase hex chars | `d6a6e1cebffb33dca49fb6a0607abe11` | `newCheckoutToken()` |

References should be treated as opaque strings. The checkout token is validated
against `^[0-9a-f]{32}$` and nothing else; a malformed token is a `404`, never a
`500`.

---

## 3. Auth

### `POST /api/auth/register`

```json
{
  "name": "Amina Bello",
  "email": "amina@example.com",
  "phone": "2348030000001",
  "passcode": "123456",
  "roles": ["BUYER"]
}
```

| Field | Rules |
| --- | --- |
| `name` | ≥ 2 characters after trimming |
| `email` | must match an email pattern; lowercased; unique |
| `phone` | E.164 digits, no leading `+`; unique; any of the supported countries |
| `passcode` | exactly 6 digits |
| `roles` | An optional array containing `BUYER` and/or `SELLER`; never `ADMIN` |

`ADMIN` is refused — `SELF_ASSIGNABLE_ROLES` is `["BUYER", "SELLER"]` because the
admin console does not exist. An account may hold both roles; see §4.

`201` sets the session cookie and returns:

```json
{
  "account": {
    "id": "…",
    "reference": "VSP-123456",
    "name": "Amina Bello",
    "email": "amina@example.com",
    "phone": "2348030000001",
    "roles": ["BUYER"],
    "capabilities": [],
    "email_verified_at": null,
    "phone_verified_at": null
  }
}
```

`roles` defaults to `["BUYER"]`; only `BUYER` and `SELLER` are self-assignable.
Never returns the passcode or its digest.

### `POST /api/auth/login`

```json
{ "identifier": "2348030000001", "passcode": "123456" }
```

`identifier` is a phone number in any accepted format or an email address. The
server classifies it.

`200` with the same account shape as register. `401` for **every** credential failure —
unknown account, wrong passcode, and malformed identifier alike. A message that
distinguished them would let a caller enumerate which numbers are registered.

A missing account still pays for a scrypt verification against a decoy digest, so
the response time does not reveal whether the account exists.

Throttled before hashing: 5 failures per identifier per 15 min, 60 per source
address per 15 min. `429` with `Retry-After`. See `BACKEND.md` §7.2 for why the
per-address limit is far higher than the per-identifier one.

### `POST /api/auth/logout`

No body. Clears the cookie and returns `204`.

### `POST /api/auth/recover`

```json
{ "identifier": "2348030000001" }
```

Sends a six-digit code over WhatsApp. Ten-minute life, one live code per account,
older codes invalidated, digest stored rather than the code.

`202` regardless of whether the account exists, for the same enumeration reason
as login. `429` after 3 sends per identifier per hour.

### `POST /api/auth/recover/verify`

```json
{ "identifier": "2348030000001", "code": "123456", "new_passcode": "654321" }
```

The replacement passcode field is `new_passcode`.
`200` and a fresh session on success. `422` on a bad shape, `401` on a wrong code.

### `GET /api/auth/me`

Requires a valid session. Returns the safe account projection used by the
dashboard: `id`, `reference`, `name`, `email`, `phone`, `roles`, `capabilities`,
`email_verified_at`, and `phone_verified_at`. Dates are ISO-8601 UTC or `null`.
Passcodes, digests, and session tokens are never included in the JSON body.

---

## 4. Transactions

### `GET /api/transactions`

Query parameters:

| Name | Type | Notes |
| --- | --- | --- |
| `state` | repeated | One or more `AnyTransactionState` values |
| `search` | string | Matches title and reference |
| `limit` | number | Default 20 |
| `offset` | number | Default 0 |

Scope comes from the session. There is no parameter that can widen it: the query
filters on `buyer.accountId = $account OR seller.accountId = $account`.

`200`:

```json
{
  "transactions": [ /* TransactionRecord */ ],
  "total": 8
}
```

List entries are a compact projection containing `id`, `reference`, `title`,
`state`, the caller's transaction `role`, `counterparty_name`, `amount_kobo`,
and `updated_at`. Results are ordered by `updated_at` descending. The total is
the count before pagination. The checkout capability is not included in list
responses.

### `POST /api/transactions`

Opens a transaction. Either side may open one; `initiator_role` explicitly
chooses the initiating side and the backend verifies it against stored roles.

```json
{
  "title": "Black shoe, size 42",
  "description": "Genuine leather, worn twice.",
  "amount_kobo": 2000000,
  "initiator_role": "BUYER",
  "counterparty_reference": "VSP-123456",
  "photos_enabled": true,
  "delivery": {
    "method": "SELLER_RIDER",
    "pickup_address": "University of Lagos",
    "destination_address": "14 Glover Road, Lagos",
    "delivery_window": "Tuesday morning"
  }
}
```

| Field | Rules |
| --- | --- |
| `title` | 3–140 characters after trimming |
| `description` | optional, ≤ 2000 characters |
| `amount_kobo` | positive, safe integer |
| `initiator_role` | required `BUYER` or `SELLER`; must be assigned to the caller |
| `counterparty_reference` | non-empty reference; counterparty must hold the opposite role and be verified |
| `photos_enabled` | optional boolean, defaults to `false`; accepted from either role |
| `delivery` | optional; accepted only for seller initiation and persisted on the transaction |

`photosEnabled` turns on the condition-photo pair. When it is `true` the seller
must upload an `ITEM_BEFORE_TRANSACTION` before the transaction can move to
`AWAITING_PAYMENT` — a missing photo on that transition is `400`. When it is
`false` nothing is gated. The after photo (`ITEM_RECEIVED`, at `receipt`) is
prompted and never blocks. A before/after mismatch moves no money and changes no
state; it is evidence for dispute assessment. See `BACKEND.md` §6.3.

`initiator_role` is a request, not authority: the backend checks the role against
the caller's stored account roles. An account with both roles must choose the
side that applies to this deal.

Consequences worth knowing before you build against it:

- The client never sends buyer/seller account IDs. The backend assigns the
  caller and resolves the counterparty reference to the opposite role.
- `delivery` from a buyer is rejected. Only the seller may propose delivery
  details, and these are returned to both parties in their authenticated detail.

`201`:

The created transaction projection is returned directly (not wrapped in a
`transaction` property). Its money and delivery fields use snake_case.

Refusals:

| Condition | Status | Body |
| --- | --- | --- |
| Invalid request shape | `422` | validation error object |
| Caller lacks `initiator_role` | `403` | role not assigned |
| Delivery from a buyer | `422` | seller-only delivery message |
| No eligible counterparty | `404` | generic not found |

Fees are computed server-side and frozen onto the row. A client sending
`buyerFeeKobo` is ignored. Every transaction is issued a checkout link at creation
— see §5.

### `GET /api/transactions/:id`

`:id` accepts a UUID.

`200`:

```json
{
  "id": "…",
  "reference": "VSP-654321",
  "role": "seller",
  "counterparty": { "id": "…", "reference": "VSP-123456", "name": "Amina Bello", "verified": true }
}
```

The detail projection is returned directly, not wrapped in `transaction`.
`role` is the caller's side on this transaction. Delivery details and the
persisted delivery event history are included in this party-scoped response.

Two rules that are not obvious from the shape:

- **`counterparty` carries no contact details.** No phone, no email. Both parties
  transact through Verispon and talk on WhatsApp; exposing contact details would
  invite settling outside the platform.
- **`404` for a non-party**, identical to a missing transaction.

---

## 5. The payment link

### What it is

Every transaction is issued an unguessable token at creation. The token is the
**capability** that grants access to the checkout page: `/checkout/:token` needs no
account, because the buyer may be paying for the first time. It lives 24 hours.

The token is deliberately *not* the public reference. References are shorter and
less secret than the token, so a reference cannot be what a buyer clicks in a
message from a stranger.

### Storage shape

```ts
checkout?: {
  token: string;      // 32 lowercase hex, issued once, never rotated
  expiresAt: string;  // ISO-8601, fixed at creation + 24h, never extended
  openedAt?: string;  // stamped on the first successful render
}
```

### Availability

`checkoutAvailability(link, state, now)` returns one of four values. The state of
the transaction **outranks the clock**, because telling a buyer to ask for a new
link for money they have already sent is the worse lie.

| Availability | When | What the page says |
| --- | --- | --- |
| `open` | Not paid, not closed, before `expiresAt` | The deal and how to pay |
| `expired` | Deadline passed, transaction still payable | Ask the seller for a new link |
| `paid` | `state = FUNDED` | Already paid for |
| `closed` | Cancelled, refunded, completed, disputed, under review, or no link / malformed deadline | No longer open for payment |

A record with **no** checkout is `closed`, never `open` by default. A malformed
`expiresAt` is `closed`, never open forever.

### `GET /checkout/:token`

A public JSON endpoint used by the frontend's checkout page: `noindex`,
`no-store`, no session. It returns the item, amount and fee breakdown, checkout
availability, expiry, and limited delivery information. It does not return
buyer/seller identity, account references, phone numbers, email addresses, or
pickup/destination addresses. The checkout token is a bearer capability: do not
log or cache it.

It **cannot mark a transaction paid**. `FUNDED` is engine-only, because "the money
arrived" is a fact about a bank, not something a browser may assert.

| Condition | Result |
| --- | --- |
| Token is not 32 lowercase hex | `404` |
| No transaction has that token | `404` |
| Otherwise | `200` |

`404` for a malformed token is deliberate. A page that looks live but cannot take
money is worse than a plain dead link.

The first successful render stamps `checkout.openedAt`, so a seller can tell a
buyer who never looked from one who looked and walked away. It is idempotent and
never touches the state machine.

### 5.4 Rules for anyone reusing this token

- Never put `checkout.token` in a listing, feed, log line, analytics event, or
  error report.
- Only a party to the transaction may see it in the authenticated API.
- Never rotate it. A rotated token is a link in an old WhatsApp message that now
  404s, and there is no way to tell the seller which one.
- Never extend `expiresAt`. A link that can be revived is a link that never
  expired.

---

## 6. Lifecycle, evidence and disputes

### `POST /api/transactions/:id/transition`

```json
{ "to": "RELEASED", "note": "Item as described." }
```

The route, in order:

1. Resolve the session account. **No body field may name the actor.**
2. Load the transaction. `404` if absent or if the caller is not a party.
3. Refuse `to` that is not a known state → `400`.
4. Refuse `to` when `isEngineOnly(to)` → `403` with
   `"Verispon makes that change once payment or settlement is confirmed."`
   Engine-only states are `FUNDED`, `COMPLETED`, `REFUNDED`,
   `PARTIALLY_REFUNDED`, `UNDER_REVIEW`, `RETURN_IN_PROGRESS`.
5. Call the repository, which re-checks the transition against the current state
   under a lock, rejects a repeat of the current state, and appends the timeline
   entry.

`200` with `{ "transaction_id": "...", "state": "..." }`. `409` on an illegal transition, including
repeating the state already held.

### Evidence routes

- `PUT` → upload evidence (multipart)
- `GET` → list evidence plus the stage the current state expects
- `DELETE` → remove one item

Disputes use the distinct `POST /api/transactions/:id/dispute` route. There is no
POST handler on the evidence path.

| Condition | Status |
| --- | --- |
| Not the buyer | `409` `"Only the buyer raises a dispute…"` |
| Nothing held, or money already left | `409` `"There is nothing to dispute here…"` |
| A dispute is already open | `409` |
| Opened | `201` with the updated transaction |

Only the buyer may raise one, ever: a dispute pauses the seller's payout, so
letting a seller open it would let them withhold money they are owed by raising a
claim. The seller can submit a dispute response through
`POST /api/transactions/:id/dispute/response`, as well as add evidence.

`PUT` is `multipart/form-data`:

| Field | Notes |
| --- | --- |
| `files` | Repeatable. At least one required. |
| `type` | An `EvidenceType`. Required. |
| `description` | Optional, maximum 1000 characters. |

Limits, from `validateEvidenceSubmission`:

| Kind | Per file | Per submission |
| --- | --- | --- |
| Image (JPEG/PNG/WebP) | 5 MB | 5 images |
| PDF | 10 MB | — |
| Video (MP4/QuickTime/WebM) | 25 MB | — |
| **Total** | — | **50 MB** |

The declared `content-type` is **not trusted**. The decoded bytes are what is
size-checked and what is written. The filename is never used as a path segment;
the stored name is generated. `201` returns `{ "evidence": [{ "id": "…", "url": "/api/evidence/…" }] }`.
Evidence list items additionally include `type`, `stage`, `uploader_name`,
`content_type`, `bytes`, `description`, and `created_at`. The URL is an
authenticated API route, not a storage URL.

`DELETE` takes `?evidenceId=`. Only the uploader may remove their own item, and
only before `RELEASED` or `COMPLETED` — once money has moved, the record of what
was submitted is the record of what was agreed.

### `GET /api/evidence/:transactionId/:filename`

Streams one stored file. Requires a session **and** party membership: `404`
otherwise, on the same reasoning as every other resource route.

The identifier is resolved through the evidence row; storage keys are never
returned. Served with `Cache-Control: private, no-store`.

**This route is the one most likely to be missed when writing an authorisation
matrix.** Evidence is what a dispute is decided on; a presigned object URL alone
would leak it to anyone who obtained the link.

---

## 7. Deployment health

- `GET /health` proves only that the Node process can answer HTTP (`200
  {"status":"ok"}`). It does not check dependencies.
- `GET /health/ready` checks database connectivity, the expected 12 migrations,
  and Cloudinary configuration. It returns `200 {"status":"ready"}` only when
  all checks pass; otherwise it returns `503` with a safe reason.

## 8. Not implemented or unavailable

Documented because a client will want them, and because building against a wish
produces a broken integration.

| Route | Purpose | Blocker |
| --- | --- | --- |
| `POST /api/internal/deliveries/events` | Rider/courier tracking event | Rider identity undecided |
| `POST /api/internal/deliveries/events` | Rider/courier tracking event | No route |

Nomba payment and payout callback routes, admin routes, and the WhatsApp webhook
are present in this backend source. Their production operation still depends on
correct provider credentials, signatures, database availability, and configured
deployment environment. A route existing in source does not prove that a
provider has been configured to call it.

---

## 9. WhatsApp

The backend implements `GET` and `POST /api/whatsapp/webhook`. The GET route
handles provider verification; POST validates the Meta signature, deduplicates
inbound message IDs, and delegates supported commands to backend services.
Outbound messages are queued for the worker. Production use requires the Meta
webhook settings and outbound credentials described in `README.md`.

---

## 10. Full route index

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | — | Create an account, start a session |
| `POST` | `/api/auth/login` | — | Sign in |
| `POST` | `/api/auth/logout` | session | Clear the session |
| `POST` | `/api/auth/recover` | — | Issue a recovery code |
| `POST` | `/api/auth/recover/verify` | — | Set a new passcode |
| `GET` | `/api/auth/me` | session | Read the safe account profile |
| `GET` | `/api/transactions` | session | List the caller's transactions |
| `POST` | `/api/transactions` | session | Open a transaction |
| `GET` | `/api/transactions/:id` | party | Read one transaction |
| `POST` | `/api/transactions/:id/transition` | party | Request a state change |
| `GET` | `/api/transactions/:id/evidence` | party | List evidence + expected stage |
| `PUT` | `/api/transactions/:id/evidence` | party | Upload evidence (multipart) |
| `DELETE` | `/api/transactions/:id/evidence` | party, uploader | Remove one item |
| `POST` | `/api/transactions/:id/dispute` | buyer | Open a dispute |
| `POST` | `/api/transactions/:id/dispute/response` | seller | Respond to a dispute |
| `GET` | `/api/evidence/:transactionId/:filename` | party | Stream one evidence file |
| `GET` | `/checkout/:token` | token | Public, privacy-limited checkout JSON |