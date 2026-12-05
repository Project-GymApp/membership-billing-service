-- The restricted application role. RLS is unbypassable only when the role is
-- not the owner, not a superuser and holds no BYPASSRLS;
-- tests/isolation/isolation.spec.ts asserts all three.
--
-- No DELETE is granted on any table, ever (research R-402): memberships expire or end,
-- charges are paid or voided, associations switched off. Constitution VII is a grant
-- here, not a convention.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_app') THEN
        EXECUTE format('CREATE ROLE billing_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    ELSE
        EXECUTE format('ALTER ROLE billing_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    END IF;
END
$$;

ALTER ROLE billing_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO billing_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO billing_app;

