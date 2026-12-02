-- Charges, payments and receipt numbers (data-model.md, research R-402, R-411).

CREATE TABLE payments (
    id                    uuid          PRIMARY KEY,
    tenant_id             uuid          NOT NULL,
    client_id             uuid          NOT NULL,
    payment_method_id     uuid          NOT NULL REFERENCES payment_methods (id),
    received_by_staff_id  uuid          NOT NULL,
    amount                numeric(12,2) NOT NULL CHECK (amount >= 0),
    currency              char(3)       NOT NULL,
    paid_at               timestamptz   NOT NULL,
    receipt_number        int           NOT NULL CHECK (receipt_number > 0),
    reference             varchar(60),
    notes                 text,
    created_at            timestamptz   NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX payments_receipt ON payments (tenant_id, receipt_number);
CREATE INDEX payments_paid_at ON payments (tenant_id, paid_at DESC, id);
CREATE INDEX payments_client ON payments (tenant_id, client_id, paid_at DESC);

CREATE TABLE charges (
    id                   uuid          PRIMARY KEY,
    tenant_id            uuid          NOT NULL,
    client_id            uuid          NOT NULL,
    origin               varchar(14)   NOT NULL CHECK (origin IN ('ENROLLMENT_FEE', 'MEMBERSHIP', 'RENEWAL')),
    enrollment_id        uuid          REFERENCES enrollments (id),
    membership_id        uuid          REFERENCES memberships (id),
    amount               numeric(12,2) NOT NULL CHECK (amount >= 0),
    currency             char(3)       NOT NULL,
    terms                jsonb,
    due_at               timestamptz,
    status               varchar(7)    NOT NULL CHECK (status IN ('PENDING', 'PAID', 'VOIDED')),
    payment_id           uuid          REFERENCES payments (id),
    voided_at            timestamptz,
    voided_by_staff_id   uuid,
    void_reason          text,
    created_by_staff_id  uuid          NOT NULL,
    created_at           timestamptz   NOT NULL DEFAULT now(),
    updated_at           timestamptz   NOT NULL DEFAULT now(),
    -- Only a renewal may be unpaid or voided (FR-021, FR-022, 001 FR-285).
    CONSTRAINT charges_only_renewals_unpaid CHECK (status = 'PAID' OR origin = 'RENEWAL'),
    -- Paid exactly when attached to a payment (FR-026).
    CONSTRAINT charges_paid_attached CHECK ((status = 'PAID') = (payment_id IS NOT NULL)),
    CONSTRAINT charges_voided_recorded CHECK (
        status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by_staff_id IS NOT NULL AND voided_at IS NOT NULL)),
    CONSTRAINT charges_renewal_terms CHECK (origin <> 'RENEWAL' OR terms IS NOT NULL),
    CONSTRAINT charges_fee_enrollment CHECK (origin <> 'ENROLLMENT_FEE' OR enrollment_id IS NOT NULL),
    CONSTRAINT charges_membership_link CHECK (origin <> 'MEMBERSHIP' OR membership_id IS NOT NULL)
);

-- One pending renewal per client (FR-019).
CREATE UNIQUE INDEX charges_one_pending ON charges (tenant_id, client_id) WHERE status = 'PENDING';
CREATE INDEX charges_client ON charges (tenant_id, client_id, created_at DESC);
CREATE INDEX charges_payment ON charges (payment_id);

-- Gapless per gym: a rolled-back payment rolls its number back (research R-411).
CREATE TABLE receipt_counters (
    tenant_id    uuid PRIMARY KEY,
    last_number  int  NOT NULL
);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payments
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE charges FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON charges
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE receipt_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON receipt_counters
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON payments, charges, receipt_counters TO billing_app;
