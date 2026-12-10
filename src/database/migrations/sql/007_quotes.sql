-- The figures a receptionist was shown when going to charge (research R-417).
-- A sale cites one and records exactly its figures; one quote, one sale. Kept,
-- never deleted; the only update marks it used, so only those two columns are
-- granted UPDATE.

CREATE TABLE quotes (
    id                   uuid          PRIMARY KEY,
    tenant_id            uuid          NOT NULL,
    kind                 varchar(10)   NOT NULL CHECK (kind IN ('ENROLLMENT', 'RENEWAL')),
    client_id            uuid          NOT NULL,
    branch_id            uuid          NOT NULL,
    plan_id              uuid          NOT NULL,
    code                 varchar(40),
    terms                jsonb         NOT NULL,
    enrollment_fee       numeric(12,2) NOT NULL CHECK (enrollment_fee >= 0),
    total                numeric(12,2) NOT NULL CHECK (total >= 0),
    currency             char(3)       NOT NULL,
    created_by_staff_id  uuid          NOT NULL,
    created_at           timestamptz   NOT NULL,
    expires_at           timestamptz   NOT NULL,
    used_at              timestamptz,
    used_by_id           uuid,
    CONSTRAINT quotes_renewal_no_fee CHECK (kind = 'ENROLLMENT' OR enrollment_fee = 0),
    CONSTRAINT quotes_expiry CHECK (expires_at = created_at + interval '30 minutes'),
    CONSTRAINT quotes_used CHECK ((used_at IS NULL) = (used_by_id IS NULL))
);

ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON quotes
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON quotes TO billing_app;
GRANT UPDATE (used_at, used_by_id) ON quotes TO billing_app;
