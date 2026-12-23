# Virtue Membership & Billing Service

The gym's money with its clients: an enrollment that records the enrollment, the first membership, its
charges and the payment in one transaction or not at all; renewals paid now or on account; automatic
expiry; payments with receipts; the gym's payment methods. Staff use a `/api/v1` API; Reporting reads
C14-C16.

Specification: `specs/008-membership-billing` in the Virtue SaaS repository (`spec.md`, `plan.md`,
`research.md` R-401-R-416, `data-model.md`, `contracts/`, `quickstart.md`).

## Architecture

NestJS 11 on Node 24 · PostgreSQL through TypeORM 1.1 (own `DataSource`, no `@nestjs/typeorm`) · RabbitMQ through `amqplib` · People, Organization and Catalog through `@nestjs/axios` · `jose` ·
`@nestjs/config`, `class-validator`, `@nestjs/terminus`, `prom-client`.

| Port | Surface |
|---|---|
| `8087` | `/api/v1` (staff sessions) · `/api/v1/me` (client sessions) · `/internal/v1` C14-C16 for Reporting, C33 for Scheduling, C41-C43 for the payment part (C21 service tokens, audience `billing`) |
| `8187` | `/health/live`, `/health/ready` (own database; no membership overdue for expiry by 10 minutes), `/metrics` |

```text
src/
  sales/            quote previews and recorded quotes, enrollments, renewals, payments; idempotency;
                    one transaction per sale; sale-records writes it, for the desk and for an order alike;
                    sale-facts reads People, Organization and Catalog before it
  memberships/      reads, authorized branches, ending; the expiry sweeper; shared records
  charges/          outstanding and overdue, voiding, payment reads, receipts
  orders/           a client's order (017): figures, placing, dropping; what the desk reads of it;
                    order-records is the only place that locks a client's open order
  online-payments/  what the payment part announces (C41-C43); the completion service and worker that turn
                    an approval into its sale; money that could not become one
  payment-methods/  the gym's payment methods
  billing-reports/  C14-C16 and Reporting's additions
  clients/          one client per peer over a shared PeerCaller; this service's own C21 tokens;
                    every answer validated (dto/)
  pricing/          money in cents, discounts, membership end dates (pure functions)
  common/           guards (staff sessions, @RequiresPermission, C21 service tokens), filters, pipes,
                    validators, parseAs, request interfaces
  messaging/        outbox writer, relay, broker (exchange virtue.billing); outbox entity
  database/         DataSource, TenantTransaction, naming strategy, migrations (sql/ carries the SQL):
                    001 roles · 002 payment methods · 003 memberships · 004 charges, payments, receipts
                    005 idempotency · 006 outbox, expiry schedule · 007 quotes · 008 included activities
                    009 orders, online payments and their work
  security/  health/  observability/  config/
```

Each feature folder follows the template of Virtue SaaS `specs/011-nestjs-refactor/contracts/service-template.md`:
one building block per file, DTOs in `dto/`, entities in `entities/`, exported types in
`interfaces/`. `tests/architecture/structure.spec.ts` holds it.

### Persistence

Every unit of work runs through `TenantTransaction`: `run(tenantId, em => ...)` opens a transaction
whose first statement fixes the gym (`set_config('virtue.tenant_id', ..., true)`), so row-level
security sees exactly one gym; `system(em => ...)` fixes none and is used only by the relay, the expiry
sweeper, the completion worker and readiness. Repositories and query builders come only from that `em`; nothing injects a
repository or touches `DataSource` outside `src/database/` (`tests/architecture/db-access.spec.ts`).
Writes are explicit `insert`/`update`, never `save()`. Hand-written SQL remains in three places:
readiness's checks, the receipt counter's upsert in `sales/sale-records.service.ts`, and the report queries that
derive a payment's branch of sale or aggregate.

The data source starts in the background: the service answers `/health/live` with its database down and
turns ready when it comes up, retrying from 1 s to 30 s.

`pnpm migrate` runs the TypeORM migrations in `src/database/migrations/` as the owner, each carrying
its SQL file from `sql/` unchanged; history is TypeORM's `migrations` table.

## What this service must never have

1. **Half a sale.** An enrollment, a renewal paid now and a settlement each write everything in one
   transaction after every external fact is in hand; any failure leaves nothing.
   `tests/integration/enrollment-atomicity.spec.ts` fails each write in turn.
2. **A race the database does not settle.** One enrollment per client, one active membership, one
   pending renewal, a charge paid once, only renewals unpaid - each a constraint (research R-402); one
   sale per quote - its row lock.
3. **A call to another service inside a transaction** (001 FR-242). `tests/architecture/`.
4. **A DELETE** - in a grant, a statement or a route.
5. **An amount nobody was shown.** A sale cites the quote recorded when the receptionist went to
   charge and records exactly its figures, even if the price, promotion or fee changed since (research
   R-417). A quote holds for 30 minutes and serves one sale: `409 quote-expired`, `409 quote-used`,
   `422 quote-mismatch`; an amount other than its total is `422 amount-mismatch`.
   `POST /api/v1/quotes/preview` gives the figures while choosing and records nothing.
6. **A renewal paid while the current membership is active** (Clarification Q1).
7. **An online sale without an approved payment, or two for one order** (017 SC-004). A browser, a client or a
   staff session cannot approve; `tests/integration/announcements.spec.ts` repeats, crosses and alters
   announcements.
8. **Money announced and lost.** An approval is committed before anything can fail; what cannot be sold is
   kept with its reason until staff resolve it, and is never revenue.
9. **An order that looks like a debt.** Orders live in their own table, which no list, summary or report reads.

## Reasons the code does not show

The code carries no comments (constitution, Principle X). What a change here could break without noticing:

- **`If-Match` is required on changes.** A read returns the row's version as an `ETag`; a change without it is `428`, so nobody overwrites a change they have not seen.
- **Service tokens fail closed.** One token is cached per audience and renewed a minute early; concurrent callers share one request. With Auth down the cached token is used until it expires, then outbound calls answer `503`.
- **Logs keep an allowlist of fields.** Anything not on the list is dropped, and the logger is given identifiers, never an event. A failed health check or a wrong setting is reported without its value: a driver error can name hosts and roles.
- **The idempotency key is claimed as the sale's first statement.** A concurrent duplicate waits for the first to commit and reads its answer; a refused sale stores nothing, so a retry is judged afresh.
- **Whether a quote was used is judged only under its lock.** A retry with the same key must reach the first answer, not "used" by itself.
- **Receipt numbers have no gaps.** The counter rolls back with the payment, so the increment is one hand-written upsert.
- **Expiry changes only a membership still active.** A sweep after downtime, two instances or an expiry during a sale never expire one twice.
- **Local time is converted in two passes** (`src/pricing/duration.ts`): the offset at the first guess may differ from the one at the wall time.
- **An order's state is mostly derived** (`src/orders/order-status.ts`): being paid is a start less than 72 hours old, and expiry is the clock. Nothing sweeps orders, so a row still `OPEN` may be expired.
- **A late approval may sell an order already closed.** If the payment started before the order expired or closed, the person paid what they were shown, and it is honoured. The reasons that stop it are in `completion.service.ts`.
- **Every sale first locks the client's open order**, at the desk and online, so the two cannot wait for each other. The unique indexes on enrollments and active memberships remain the last barrier.
- **The membership of an online sale starts when it is completed**, not when it was approved: a day already reported never changes, and the client could not enter before.
- **Exactly one of the staff member and the order** made each enrollment, membership and charge: a constraint, in place of the `NOT NULL` there was.
- **Known limits:** branch names are read for the first 200 branches; a client's own memberships are returned without paging.

## Local development

```bash
pnpm install
docker compose up -d          # PostgreSQL on 5438, RabbitMQ on 5672
cp .env.example .env          # and put this service's private key at keys/billing.pem
pnpm migrate
pnpm start:dev
```

With the other services: Virtue SaaS `platform/README.md`, which also generates the key pair and gives
Auth its public half. The five permissions come from Auth's migration 008; the C21 grants from Auth's
`grants.ts`.

### Tests

```bash
TEST_DB_URL=postgres://billing_owner:owner_password@127.0.0.1:55440/billing \
TEST_AMQP_URL=amqp://virtue:virtue@127.0.0.1:5672/billing-test pnpm test
```

Use `127.0.0.1`, not `localhost` (IPv6 on Windows). Use the `billing-test` vhost, never the default one:
the running platform consumes there. Virtue SaaS `platform/README.md` creates it. People, Organization, Catalog and Auth are local
stand-ins (`tests/support/`); the Audit-compatibility test reads `AUDIT_REPO` (default sibling).

## Bounds

| Bound | Value |
|---|---|
| Enrollment confirmed | under 3 s (four outbound reads in parallel) |
| Approved online payment sold | at once; if People does not answer, by the worker (`COMPLETION_INTERVAL_MS`, 2 s) with pauses from 5 s to 5 minutes, without giving up |
| Membership expired after its end | within one sweep (`EXPIRY_INTERVAL_MS`, 60 s); 15 minutes promised |
| People, Organization, Catalog | 2 s per attempt, two retries; no answer refuses the sale `503` |
| Service token | 5 minutes, renewed a minute early, cached per audience |

Operations: [`docs/operations.md`](docs/operations.md). Security notes: [`SECURITY.md`](SECURITY.md).
