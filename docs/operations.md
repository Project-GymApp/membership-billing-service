# Operations

## The expiry sweeper

Every `EXPIRY_INTERVAL_MS` (60 s) it reads due rows of the untenanted `expiry_schedule` and expires each
membership inside its own gym's transaction, only if still `ACTIVE`, announcing
`billing.membership.expired` as `SYSTEM`, dated at the membership's end. Downtime is caught up on the
next pass; two instances never expire one twice. A sale also expires a due membership inline before
renewing (research R-407).

**Alarm**: `/health/ready` goes `503` when a schedule row is more than 10 minutes overdue. Check the
service's logs for `expiry pass failed`; the cause is almost always the database.

## The outbox

Every change writes its events in the same transaction; the relay publishes them to `virtue.billing` in
order and marks each published only on the broker's confirm. With the broker down, sales continue and
events wait. Unpublished backlog:

```sql
SELECT count(*), min(occurred_at) FROM outbox WHERE published_at IS NULL;
```

Rows are kept after publishing.

## Receipt numbers

One counter row per gym (`receipt_counters`), incremented in the payment's transaction: gapless, never
reused. A receipt is not a tax invoice.

## Idempotency keys

Kept in `idempotency_keys`, never deleted. A key is stored only when its sale commits; a refused sale can
be retried with the same key.

## The service key

This service signs its C21 assertions with `BILLING_SERVICE_KEY_FILE` (kid `BILLING_SERVICE_KEY_ID`);
Auth holds the public half as `billing.<kid>.pem`. To rotate: add the new public key to Auth, switch this
service's file and kid, remove the old public key from Auth. With Auth down, a cached token is used until
it expires (5 minutes); after that every sale answers `503`, reads keep working.

## Dependencies

| Down | Effect |
|---|---|
| People, Organization or Catalog | Sales, quotes and adding an authorized branch answer `503`. Everything else works; receipts lose names |
| Auth | Same as above once cached tokens expire; incoming requests are still verified (cached JWKS) |
| Broker | Nothing visible; events wait in the outbox |
| Own database | Everything answers `500`; readiness `503` |

## Payments online that are not completed

An approval announced by the payment part is kept first and sold right after. When People does not answer it
stays in `online_payment_work`, and the worker tries again every 5 s at first and every 5 minutes at most,
without giving up. The client sees "being verified" meanwhile.

```sql
SELECT online_payment_id, tenant_id, attempts, next_attempt_at FROM online_payment_work WHERE done_at IS NULL;
```

Rows there for more than a few minutes mean that People is down or a sale is failing: look for
`payment not completed yet` in the logs. To try again at once, set `next_attempt_at = now()`.
`billing_online_payment_completion_seconds` measures the time from the approval to the sale, by outcome; an
outcome other than `sold` is money staff must resolve in "Pagos sin venta".
