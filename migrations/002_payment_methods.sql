-- The gym's payment methods (data-model.md, FR-030). Never deleted: deactivated.

CREATE TABLE payment_methods (
    id             uuid         PRIMARY KEY,
    tenant_id      uuid         NOT NULL,
    name           varchar(60)  NOT NULL,
    name_key       varchar(60)  NOT NULL,
    description    text,
    display_order  int          NOT NULL DEFAULT 0,
    status         varchar(8)   NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    version        int          NOT NULL DEFAULT 1,
    created_at     timestamptz  NOT NULL DEFAULT now(),
    updated_at     timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT payment_methods_name_key_trimmed CHECK (name_key = lower(btrim(name)))
);

CREATE UNIQUE INDEX payment_methods_tenant_name ON payment_methods (tenant_id, name_key);

ALTER TABLE payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_methods
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON payment_methods TO billing_app;
