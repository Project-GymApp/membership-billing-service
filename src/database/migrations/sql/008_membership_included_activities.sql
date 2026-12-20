-- The activities a membership includes, copied from the plan's set at the sale
-- or renewal (014 R-1016) and never changed after: a plan edited later does not
-- reach memberships already sold. Read by C33 for Scheduling. No DELETE, no UPDATE.

CREATE TABLE membership_included_activities (
    tenant_id      uuid  NOT NULL,
    membership_id  uuid  NOT NULL REFERENCES memberships (id),
    activity_id    uuid  NOT NULL,
    PRIMARY KEY (membership_id, activity_id)
);

ALTER TABLE membership_included_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_included_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON membership_included_activities
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON membership_included_activities TO billing_app;
