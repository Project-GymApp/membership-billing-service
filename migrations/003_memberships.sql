-- Enrollments, memberships and the branches each authorizes (data-model.md).
-- The invariants two receptionists could race are constraints (research R-402).

CREATE TABLE enrollments (
    id                   uuid          PRIMARY KEY,
    tenant_id            uuid          NOT NULL,
    client_id            uuid          NOT NULL,
    branch_id            uuid          NOT NULL,
    enrollment_fee       numeric(12,2) NOT NULL CHECK (enrollment_fee >= 0),
    currency             char(3)       NOT NULL,
    enrolled_at          timestamptz   NOT NULL,
    created_by_staff_id  uuid          NOT NULL,
    notes                text,
    created_at           timestamptz   NOT NULL DEFAULT now()
);

-- One enrollment per client, ever (FR-003).
CREATE UNIQUE INDEX enrollments_one_per_client ON enrollments (tenant_id, client_id);

CREATE TABLE memberships (
    id                            uuid          PRIMARY KEY,
    tenant_id                     uuid          NOT NULL,
    client_id                     uuid          NOT NULL,
    origin                        varchar(10)   NOT NULL CHECK (origin IN ('ENROLLMENT', 'RENEWAL')),
    enrollment_id                 uuid          REFERENCES enrollments (id),
    previous_membership_id        uuid          REFERENCES memberships (id),
    sold_at_branch_id             uuid          NOT NULL,
    created_by_staff_id           uuid          NOT NULL,
    plan_id                       uuid          NOT NULL,
    plan_name                     varchar(100)  NOT NULL,
    plan_description              text,
    duration_value                int           NOT NULL CHECK (duration_value > 0),
    duration_unit                 varchar(5)    NOT NULL CHECK (duration_unit IN ('DAY', 'WEEK', 'MONTH', 'YEAR')),
    base_price                    numeric(12,2) NOT NULL CHECK (base_price >= 0),
    promotion_id                  uuid,
    promotion_name                varchar(100),
    promotion_code                varchar(30),
    discount_type                 varchar(10)   CHECK (discount_type IN ('PERCENTAGE', 'FIXED')),
    discount_value                numeric(12,2),
    discount_amount               numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    final_price                   numeric(12,2) NOT NULL CHECK (final_price >= 0),
    currency                      char(3)       NOT NULL,
    starts_at                     timestamptz   NOT NULL,
    ends_at                       timestamptz   NOT NULL,
    status                        varchar(8)    NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'ENDED')),
    ended_at                      timestamptz,
    ended_by_staff_id             uuid,
    end_reason                    text,
    branches_changed_at           timestamptz,
    branches_changed_by_staff_id  uuid,
    version                       int           NOT NULL DEFAULT 1,
    created_at                    timestamptz   NOT NULL DEFAULT now(),
    updated_at                    timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT memberships_window CHECK (ends_at > starts_at),
    CONSTRAINT memberships_price CHECK (final_price = base_price - discount_amount),
    CONSTRAINT memberships_origin CHECK ((origin = 'ENROLLMENT') = (enrollment_id IS NOT NULL)),
    CONSTRAINT memberships_promotion CHECK (
        (promotion_id IS NULL AND promotion_name IS NULL AND promotion_code IS NULL
            AND discount_type IS NULL AND discount_value IS NULL)
        OR (promotion_id IS NOT NULL AND promotion_name IS NOT NULL AND promotion_code IS NOT NULL
            AND discount_type IS NOT NULL AND discount_value IS NOT NULL)),
    CONSTRAINT memberships_ended CHECK ((status = 'ENDED') = (ended_at IS NOT NULL AND ended_by_staff_id IS NOT NULL))
);

-- At most one active membership per client (FR-009). The database, not code.
CREATE UNIQUE INDEX memberships_one_active ON memberships (tenant_id, client_id) WHERE status = 'ACTIVE';
CREATE INDEX memberships_client ON memberships (tenant_id, client_id, created_at DESC);
CREATE INDEX memberships_ending ON memberships (tenant_id, ends_at) WHERE status = 'ACTIVE';

CREATE TABLE membership_branches (
    tenant_id      uuid        NOT NULL,
    membership_id  uuid        NOT NULL REFERENCES memberships (id),
    branch_id      uuid        NOT NULL,
    active         boolean     NOT NULL DEFAULT true,
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (membership_id, branch_id)
);

CREATE INDEX membership_branches_branch ON membership_branches (tenant_id, branch_id) WHERE active;

ALTER TABLE enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON enrollments
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON memberships
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

ALTER TABLE membership_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON membership_branches
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON enrollments, memberships, membership_branches TO billing_app;
