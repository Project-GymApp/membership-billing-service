CREATE TABLE orders (
    id              uuid          PRIMARY KEY,
    tenant_id       uuid          NOT NULL,
    client_id       uuid          NOT NULL,
    kind            varchar(10)   NOT NULL CHECK (kind IN ('ENROLLMENT', 'RENEWAL')),
    branch_id       uuid          NOT NULL,
    plan_id         uuid          NOT NULL,
    terms           jsonb         NOT NULL,
    enrollment_fee  numeric(12,2) NOT NULL CHECK (enrollment_fee >= 0),
    total           numeric(12,2) NOT NULL CHECK (total >= 0),
    currency        char(3)       NOT NULL,
    timezone        varchar(64)   NOT NULL,
    state           varchar(6)    NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN', 'SOLD', 'CLOSED')),
    close_reason    varchar(14)   CHECK (close_reason IN ('DROPPED', 'REPLACED', 'SOLD_AT_DESK', 'NOT_SOLD_NOW')),
    payment_id      uuid          UNIQUE REFERENCES payments (id),
    membership_id   uuid          UNIQUE REFERENCES memberships (id),
    created_at      timestamptz   NOT NULL,
    holds_until     timestamptz   NOT NULL,
    settled_at      timestamptz,
    CONSTRAINT orders_renewal_no_fee CHECK (kind = 'ENROLLMENT' OR enrollment_fee = 0),
    CONSTRAINT orders_hold CHECK (holds_until = created_at + interval '24 hours'),
    CONSTRAINT orders_sold CHECK ((state = 'SOLD') = (payment_id IS NOT NULL) AND (state = 'SOLD') = (membership_id IS NOT NULL)),
    CONSTRAINT orders_closed CHECK ((state = 'CLOSED') = (close_reason IS NOT NULL)),
    CONSTRAINT orders_settled CHECK ((state = 'OPEN') = (settled_at IS NULL))
);

CREATE UNIQUE INDEX orders_one_open ON orders (tenant_id, client_id) WHERE state = 'OPEN';
CREATE INDEX orders_client ON orders (tenant_id, client_id, created_at DESC);

CREATE TABLE online_payments (
    id                    uuid          PRIMARY KEY,
    tenant_id             uuid          NOT NULL,
    order_id              uuid          NOT NULL REFERENCES orders (id),
    reference             varchar(60)   NOT NULL,
    state                 varchar(8)    NOT NULL CHECK (state IN ('STARTED', 'APPROVED', 'ENDED')),
    amount                numeric(12,2) NOT NULL CHECK (amount >= 0),
    currency              char(3)       NOT NULL,
    means                 varchar(40),
    started_at            timestamptz,
    approved_at           timestamptz,
    ended_at              timestamptz,
    outcome               varchar(6)    CHECK (outcome IN ('SOLD', 'UNSOLD')),
    unsold_reason         varchar(16)   CHECK (unsold_reason IN ('amount-mismatch', 'already-sold', 'sold-at-desk', 'renewal-pending', 'client-inactive', 'order-closed')),
    resolved_at           timestamptz,
    resolved_by_staff_id  uuid,
    resolution            varchar(300),
    created_at            timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT online_payments_approved CHECK ((state = 'APPROVED') = (approved_at IS NOT NULL)),
    CONSTRAINT online_payments_outcome CHECK (outcome IS NULL OR state = 'APPROVED'),
    CONSTRAINT online_payments_unsold CHECK ((outcome IS NOT DISTINCT FROM 'UNSOLD') = (unsold_reason IS NOT NULL)),
    CONSTRAINT online_payments_resolved CHECK (
        (resolved_at IS NULL AND resolved_by_staff_id IS NULL AND resolution IS NULL)
        OR (outcome IS NOT DISTINCT FROM 'UNSOLD' AND resolved_at IS NOT NULL AND resolved_by_staff_id IS NOT NULL AND resolution IS NOT NULL))
);

CREATE UNIQUE INDEX online_payments_reference ON online_payments (tenant_id, reference);
CREATE UNIQUE INDEX online_payments_one_sale ON online_payments (order_id) WHERE outcome = 'SOLD';
CREATE INDEX online_payments_order ON online_payments (order_id);
CREATE INDEX online_payments_unsold_list ON online_payments (tenant_id, approved_at DESC, id) WHERE outcome = 'UNSOLD';

CREATE TABLE online_payment_work (
    online_payment_id  uuid        PRIMARY KEY,
    tenant_id          uuid        NOT NULL,
    next_attempt_at    timestamptz NOT NULL,
    attempts           int         NOT NULL DEFAULT 0,
    done_at            timestamptz
);

CREATE INDEX online_payment_work_due ON online_payment_work (next_attempt_at) WHERE done_at IS NULL;

CREATE TABLE online_payment_gyms (
    tenant_id   uuid         PRIMARY KEY,
    connected   boolean      NOT NULL,
    pay_url     varchar(500) NOT NULL,
    updated_at  timestamptz  NOT NULL DEFAULT now()
);

ALTER TABLE enrollments ALTER COLUMN created_by_staff_id DROP NOT NULL;
ALTER TABLE enrollments ADD COLUMN order_id uuid UNIQUE REFERENCES orders (id);
ALTER TABLE enrollments ADD CONSTRAINT enrollments_maker CHECK ((created_by_staff_id IS NULL) = (order_id IS NOT NULL));

ALTER TABLE memberships ALTER COLUMN created_by_staff_id DROP NOT NULL;
ALTER TABLE memberships ADD COLUMN order_id uuid UNIQUE REFERENCES orders (id);
ALTER TABLE memberships ADD CONSTRAINT memberships_maker CHECK ((created_by_staff_id IS NULL) = (order_id IS NOT NULL));

ALTER TABLE charges ALTER COLUMN created_by_staff_id DROP NOT NULL;
ALTER TABLE charges ADD COLUMN order_id uuid REFERENCES orders (id);
ALTER TABLE charges ADD CONSTRAINT charges_maker CHECK ((created_by_staff_id IS NULL) = (order_id IS NOT NULL));

ALTER TABLE payments ALTER COLUMN received_by_staff_id DROP NOT NULL;
ALTER TABLE payments ADD COLUMN online_payment_id uuid UNIQUE REFERENCES online_payments (id);
ALTER TABLE payments ADD CONSTRAINT payments_receiver CHECK ((received_by_staff_id IS NULL) = (online_payment_id IS NOT NULL));

ALTER TABLE payment_methods ADD COLUMN kind varchar(6) NOT NULL DEFAULT 'STAFF' CHECK (kind IN ('STAFF', 'ONLINE'));
DROP INDEX payment_methods_tenant_name;
CREATE UNIQUE INDEX payment_methods_tenant_name ON payment_methods (tenant_id, name_key) WHERE kind = 'STAFF';
CREATE UNIQUE INDEX payment_methods_one_online ON payment_methods (tenant_id) WHERE kind = 'ONLINE';

ALTER TABLE quotes ADD COLUMN order_id uuid REFERENCES orders (id);

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE online_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON online_payments
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE online_payment_gyms ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_payment_gyms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON online_payment_gyms
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON orders, online_payments, online_payment_work, online_payment_gyms TO billing_app;
