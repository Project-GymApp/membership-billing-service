-- One record per Idempotency-Key, claimed first in the sale's transaction
-- (research R-410). Kept, never deleted.

CREATE TABLE idempotency_keys (
    tenant_id        uuid         NOT NULL,
    key              varchar(100) NOT NULL,
    request_hash     char(64)     NOT NULL,
    response_status  int,
    response_body    jsonb,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key)
);

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON idempotency_keys
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON idempotency_keys TO billing_app;
