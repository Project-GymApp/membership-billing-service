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
  gym. Only the relay, the expiry sweeper and readiness run without a gym, and the tenant tables read
  empty to them. An architecture test forbids any other route to the database.
- **Peers' answers are validated.** Every answer from People, Organization, Catalog and Auth is read
  through its DTO; one that cannot be read never reaches a sale.
- **Money is never trusted from the request.** The confirmed `amount` is compared with the total this
  service computed from Catalog's terms; it never sets a price.
- **Idempotency keys** are scoped per gym; a key reused for another body is refused, not replayed.
- **Logs** carry identifiers only - never names, amounts, codes or reasons.
