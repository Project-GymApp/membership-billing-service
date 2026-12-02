-- Events written in the same transaction as the change that caused them, and
-- when each membership falls due for expiry. Both untenanted - identifiers and
-- times only - so the relay and the sweeper work across gyms without lifting
-- RLS on any business table (research R-409, R-414).

CREATE TABLE outbox (
    id            uuid         PRIMARY KEY,
    tenant_id     uuid,
    event_type    varchar(100) NOT NULL,
    payload       jsonb        NOT NULL,
    occurred_at   timestamptz  NOT NULL,
    published_at  timestamptz,
    attempts      int          NOT NULL DEFAULT 0
);

CREATE INDEX outbox_unpublished ON outbox (occurred_at) WHERE published_at IS NULL;

CREATE TABLE expiry_schedule (
    membership_id  uuid        PRIMARY KEY,
    tenant_id      uuid        NOT NULL,
    due_at         timestamptz NOT NULL,
    done_at        timestamptz
);

CREATE INDEX expiry_schedule_due ON expiry_schedule (due_at) WHERE done_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON outbox, expiry_schedule TO billing_app;
