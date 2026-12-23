# Security notes

- **The service key.** `keys/` is ignored by git. The private key never leaves the process: it signs
  60-second assertions only, and is never logged. Auth holds only the public half, so a leaked Auth
  configuration cannot impersonate this service.
- **Two kinds of token, never interchangeable.** `/api/v1` takes a staff session (a `tenant` claim, no
  `token_use`); `/internal/v1` takes a C21 service token for audience `billing` with the route's scope,
  and reads the gym from `X-Virtue-Tenant-Id` only after it.
- **Forwarding sessions.** Organization's C5 and C6 accept the staff member's session, so this service
  forwards it; the gym then comes from that session, never from this service.
- **The gym is the session's.** No request parameter selects a gym; every table forces row-level
  security, and a record of another gym answers exactly as an unknown one.
- **One gym per transaction.** Every query runs inside `TenantTransaction`, which sets the gym
  transaction-locally before anything else, so a query that forgets its tenant filter still sees one
  gym. Only the relay, the expiry sweeper, the completion worker and readiness run without a gym, and the tenant tables read
  empty to them. An architecture test forbids any other route to the database.
- **Peers' answers are validated.** Every answer from People, Organization, Catalog and Auth is read
  through its DTO; one that cannot be read never reaches a sale.
- **Money is never trusted from the request.** A sale's price comes from the quote this service
  recorded from Catalog's terms and Organization's fee; the `amount` taken is compared with the
  quote's total and never sets a price. A quote is the gym's own (RLS), expires after 30 minutes and
  serves one sale, so it cannot be replayed at an old price.
- **Only the payment part approves a payment** (017 FR-025). C41-C43 take a service token with their own
  scopes; a client's or a staff member's session is `401` there, and coming back from the payment page
  proves nothing. The approved amount and currency are compared with the order's: one that differs is kept
  as money without a sale, never sold.
- **A client's order is their own.** `/api/v1/me/order` reads the gym and the client from the session and
  takes no identifier of either. The total a client sends only has to match; it never sets a price.
- **The payment address is the payment part's.** It must be `https` (`http` at `localhost`), without
  credentials; the browser receives it with the gym and the order, which are not secrets, and no amount.
- **Idempotency keys** are scoped per gym; a key reused for another body is refused, not replayed.
- **Logs** carry identifiers only - never names, amounts, codes or reasons.
