-- +goose Up
-- BC-01 instant TEST sandboxes (OPEN_QUESTIONS Q42, pending lead review).
--
-- A person who has just verified their email may create ONE TEST sandbox:
-- a new TEST tenant, one TEST merchant in DRAFT, and a tenant-wide owner
-- (MOWN) grant for themselves, so they can try Zoiko Pay at once. This is a
-- second, narrow provisioning path beside the database superuser (Q40 40.6),
-- and an exception to Q36 36.5 / Q41 41.10 ("a new account has no access")
-- and Q40 40.2 ("owner grants come only from tenant provisioning").
--
-- What keeps it narrow, enforced here and not only in the gateway:
--   * the only way in is merchant.zp_provision_test_sandbox(), a SECURITY
--     DEFINER function owned by zp_sandbox_provisioner (NOLOGIN; not
--     superuser; no BYPASSRLS; owns no table). zp_gateway may EXECUTE it and
--     nothing else of that role;
--   * TEST only: no LIVE tenant, merchant or grant can come from this path
--     (02-02 §2.4 distinct TEST/LIVE principals; LIVE needs a verified
--     business, KYB, which is not built here);
--   * a brand-new tenant only, never an existing one, and only for a person
--     who holds no live grant anywhere;
--   * one sandbox per person, ever (UNIQUE (issuer, subject));
--   * a global cap per rolling 24 hours, passed by the gateway from a
--     required setting and bounded here;
--   * the owner grant expires (Q36: no open-ended grant); its lifetime is a
--     required gateway setting, bounded here;
--   * maker and checker are two system identities under the reserved
--     .invalid domain, so they can never be a real person. This satisfies the
--     database's maker <> checker <> member rule but is NOT an independent
--     human check (02-02 TENANT.ROLE.GRANT); Q42 records that.
--   * every grant leaves a GRANT_CREATED grant event (00005 triggers), and the
--     sandbox row itself is append-only evidence of who asked and when.
-- The setup answers stored here are business facts the person typed, TEST
-- only; no secret, token or identity document is accepted.
-- +goose StatementBegin

-- ---------------------------------------------------------------------------
-- One row per person, ever.
CREATE TABLE merchant.test_sandboxes (
    id                     uuid        PRIMARY KEY DEFAULT uuidv7() CHECK (uuid_extract_version(id) = 7),
    issuer                 text        NOT NULL CHECK (issuer ~ '^https?://[^[:space:]]+$' AND length(issuer) <= 512),
    subject                text        NOT NULL CHECK (length(subject) BETWEEN 1 AND 255 AND subject !~ '[[:space:]]'),
    tenant_id              text        NOT NULL UNIQUE REFERENCES merchant.tenants (tenant_id),
    merchant_id            text        NOT NULL UNIQUE,
    environment            text        NOT NULL CHECK (environment = 'TEST'),
    membership_id          text        NOT NULL UNIQUE REFERENCES merchant.memberships (membership_id),
    business_name          text        NOT NULL CHECK (length(btrim(business_name)) BETWEEN 1 AND 200
                                                       AND business_name !~ '[[:cntrl:]]' AND business_name !~ 'eyJ'),
    country                text        NULL CHECK (country ~ '^[A-Z]{2}$'),
    website                text        NULL CHECK (website ~ '^https://[^[:space:]]{3,200}$' AND length(website) <= 208),
    description            text        NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500 AND description !~ 'eyJ'),
    products               text[]      NOT NULL CHECK (cardinality(products) <= 5
                                                       AND products <@ ARRAY['payments','billing','payouts','platform','other']::text[]),
    setup_path             text        NULL CHECK (setup_path IN ('guided','developer')),
    -- Idempotency (04-08): the same key and body replay the first answer.
    idempotency_key_digest bytea       NOT NULL CHECK (octet_length(idempotency_key_digest) = 32),
    request_fingerprint    bytea       NOT NULL CHECK (octet_length(request_fingerprint) = 32),
    created_at_utc         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT one_sandbox_per_person UNIQUE (issuer, subject),
    FOREIGN KEY (tenant_id, merchant_id, environment) REFERENCES merchant.merchants (tenant_id, merchant_id, environment)
);
CREATE INDEX test_sandboxes_by_created ON merchant.test_sandboxes (created_at_utc);
CREATE TRIGGER test_sandboxes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON merchant.test_sandboxes
    FOR EACH STATEMENT EXECUTE FUNCTION merchant.zp_append_only();

-- ---------------------------------------------------------------------------
-- The provisioning role now has two members: the database superuser (05-03
-- tenant provisioning stand-in, Q40 40.6) and the sandbox provisioner, whose
-- reach the scope trigger below limits to its own new TEST sandbox.
CREATE OR REPLACE FUNCTION merchant.zp_is_provisioning() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT coalesce((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), false)
           OR current_user = 'zp_sandbox_provisioner'
$$;

-- What the sandbox provisioner may write, row by row. Runs for every role
-- and does nothing for any other.
CREATE FUNCTION merchant.zp_sandbox_scope() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF current_user <> 'zp_sandbox_provisioner' THEN
        RETURN NEW;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'the sandbox provisioner only creates' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_TABLE_NAME = 'merchants' THEN
        IF NEW.environment <> 'TEST' OR NEW.status <> 'DRAFT' OR NEW.revision <> 1
           OR EXISTS (SELECT 1 FROM merchant.merchants m WHERE m.tenant_id = NEW.tenant_id)
           OR EXISTS (SELECT 1 FROM merchant.test_sandboxes s WHERE s.tenant_id = NEW.tenant_id) THEN
            RAISE EXCEPTION 'a sandbox has exactly one new TEST merchant in DRAFT' USING ERRCODE = 'insufficient_privilege';
        END IF;
    ELSIF TG_TABLE_NAME = 'memberships' THEN
        IF NEW.environment <> 'TEST' OR NEW.persona <> 'MOWN' OR NEW.merchant_id IS NOT NULL
           OR NEW.access_request_id IS NOT NULL
           OR NEW.granted_by_issuer <> 'https://zoikopay.invalid/sandbox' OR NEW.granted_by_subject <> 'zp-sandbox-provisioner'
           OR NEW.approved_by_issuer <> 'https://zoikopay.invalid/sandbox' OR NEW.approved_by_subject <> 'zp-sandbox-policy'
           OR EXISTS (SELECT 1 FROM merchant.memberships m WHERE m.tenant_id = NEW.tenant_id)
           OR EXISTS (SELECT 1 FROM merchant.test_sandboxes s WHERE s.tenant_id = NEW.tenant_id)
           OR NOT EXISTS (SELECT 1 FROM merchant.merchants m WHERE m.tenant_id = NEW.tenant_id AND m.environment = 'TEST') THEN
            RAISE EXCEPTION 'the sandbox provisioner grants only the first TEST owner of a new sandbox' USING ERRCODE = 'insufficient_privilege';
        END IF;
    ELSIF TG_TABLE_NAME = 'test_sandboxes' THEN
        IF NOT EXISTS (SELECT 1 FROM merchant.memberships m
                       WHERE m.membership_id = NEW.membership_id AND m.tenant_id = NEW.tenant_id
                         AND m.issuer = NEW.issuer AND m.subject = NEW.subject AND m.persona = 'MOWN'
                         AND m.environment = 'TEST' AND m.revoked_at_utc IS NULL) THEN
            RAISE EXCEPTION 'a sandbox row names its own owner grant' USING ERRCODE = 'insufficient_privilege';
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER sandbox_scope BEFORE INSERT ON merchant.merchants
    FOR EACH ROW EXECUTE FUNCTION merchant.zp_sandbox_scope();
CREATE TRIGGER sandbox_scope BEFORE INSERT ON merchant.memberships
    FOR EACH ROW EXECUTE FUNCTION merchant.zp_sandbox_scope();
CREATE TRIGGER sandbox_scope BEFORE INSERT ON merchant.test_sandboxes
    FOR EACH ROW EXECUTE FUNCTION merchant.zp_sandbox_scope();

-- ---------------------------------------------------------------------------
-- The only way in. Errors (SQLSTATE):
--   ZS001 the person already has a sandbox (another key, or none to replay)
--   ZS002 the daily cap is reached
--   ZS003 the person already holds a live grant somewhere
--   ZS004 the same idempotency key with a different request
--   22023 a bound (lifetime or cap) is out of range
--   23514 an answer fails a check
CREATE FUNCTION merchant.zp_provision_test_sandbox(
    p_issuer text, p_subject text, p_business_name text, p_country text, p_website text, p_description text,
    p_products text[], p_setup_path text, p_key_digest bytea, p_fingerprint bytea,
    p_grant_ttl interval, p_daily_limit integer)
RETURNS TABLE (sandbox_tenant_id text, sandbox_merchant_id text, sandbox_membership_id text, sandbox_business_name text,
               sandbox_country text, sandbox_website text, sandbox_description text, sandbox_products text[],
               sandbox_setup_path text, sandbox_created_at_utc timestamptz, grant_expires_at_utc timestamptz, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    prior_tenant text := current_setting('zp.tenant_id', true);
    existing merchant.test_sandboxes%ROWTYPE;
    v_tenant text;
    v_merchant text;
    v_membership text;
    v_name text := btrim(p_business_name);
BEGIN
    IF p_grant_ttl IS NULL OR p_grant_ttl < interval '1 hour' OR p_grant_ttl > interval '366 days' THEN
        RAISE EXCEPTION 'the sandbox grant lifetime must be between 1 hour and 366 days' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_daily_limit IS NULL OR p_daily_limit < 1 OR p_daily_limit > 100000 THEN
        RAISE EXCEPTION 'the daily sandbox limit must be between 1 and 100000' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- One at a time, so the per-person and daily checks cannot race.
    PERFORM pg_advisory_xact_lock(hashtextextended('merchant.test_sandboxes', 0));

    SELECT * INTO existing FROM merchant.test_sandboxes s WHERE s.issuer = p_issuer AND s.subject = p_subject;
    IF FOUND THEN
        IF existing.idempotency_key_digest = p_key_digest AND existing.request_fingerprint = p_fingerprint THEN
            RETURN QUERY
                SELECT s.tenant_id, s.merchant_id, s.membership_id, s.business_name, s.country, s.website, s.description,
                       s.products, s.setup_path, s.created_at_utc, m.expires_at_utc, true
                FROM merchant.test_sandboxes s JOIN merchant.memberships m ON m.membership_id = s.membership_id
                WHERE s.id = existing.id;
            RETURN;
        ELSIF existing.idempotency_key_digest = p_key_digest THEN
            RAISE EXCEPTION 'this idempotency key was used with a different request' USING ERRCODE = 'ZS004';
        END IF;
        RAISE EXCEPTION 'this person already has a TEST sandbox' USING ERRCODE = 'ZS001';
    END IF;
    IF EXISTS (SELECT 1 FROM merchant.memberships m
               WHERE m.issuer = p_issuer AND m.subject = p_subject
                 AND m.revoked_at_utc IS NULL AND m.expires_at_utc > now()) THEN
        RAISE EXCEPTION 'this person already holds a grant' USING ERRCODE = 'ZS003';
    END IF;
    IF (SELECT count(*) FROM merchant.test_sandboxes s WHERE s.created_at_utc > now() - interval '24 hours') >= p_daily_limit THEN
        RAISE EXCEPTION 'the daily sandbox limit is reached' USING ERRCODE = 'ZS002';
    END IF;

    v_tenant := 'ten_' || replace(uuidv7()::text, '-', '');
    v_merchant := 'mer_' || replace(uuidv7()::text, '-', '');
    PERFORM set_config('zp.tenant_id', v_tenant, true);

    INSERT INTO merchant.tenants (id, tenant_id, display_name, created_at_utc, updated_at_utc)
    VALUES (uuidv7(), v_tenant, v_name, now(), now());
    INSERT INTO merchant.merchants (id, merchant_id, tenant_id, environment, display_name, status, revision, created_at_utc, updated_at_utc)
    VALUES (uuidv7(), v_merchant, v_tenant, 'TEST', v_name, 'DRAFT', 1, now(), now());
    INSERT INTO merchant.memberships (id, issuer, subject, tenant_id, merchant_id, environment, persona,
        granted_by_issuer, granted_by_subject, approved_by_issuer, approved_by_subject, granted_at_utc,
        effective_from_utc, expires_at_utc)
    VALUES (uuidv7(), p_issuer, p_subject, v_tenant, NULL, 'TEST', 'MOWN',
        'https://zoikopay.invalid/sandbox', 'zp-sandbox-provisioner', 'https://zoikopay.invalid/sandbox', 'zp-sandbox-policy',
        now(), now(), now() + p_grant_ttl)
    RETURNING membership_id INTO v_membership;
    INSERT INTO merchant.test_sandboxes (issuer, subject, tenant_id, merchant_id, environment, membership_id, business_name,
        country, website, description, products, setup_path, idempotency_key_digest, request_fingerprint)
    VALUES (p_issuer, p_subject, v_tenant, v_merchant, 'TEST', v_membership, v_name,
        p_country, p_website, p_description, coalesce(p_products, '{}'), p_setup_path, p_key_digest, p_fingerprint);

    PERFORM set_config('zp.tenant_id', coalesce(prior_tenant, ''), true);
    RETURN QUERY
        SELECT s.tenant_id, s.merchant_id, s.membership_id, s.business_name, s.country, s.website, s.description,
               s.products, s.setup_path, s.created_at_utc, m.expires_at_utc, false
        FROM merchant.test_sandboxes s JOIN merchant.memberships m ON m.membership_id = s.membership_id
        WHERE s.membership_id = v_membership;
END $$;

-- ---------------------------------------------------------------------------
-- Row-level security, forced. The provisioner sees what its checks need:
-- every sandbox (one per person, daily cap) and every grant (no live grant
-- anywhere). It writes only through the tenant it has just set.
ALTER TABLE merchant.test_sandboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant.test_sandboxes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON merchant.test_sandboxes
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
CREATE POLICY sandbox_provisioner_reads ON merchant.test_sandboxes FOR SELECT TO zp_sandbox_provisioner USING (true);
CREATE POLICY sandbox_provisioner_reads ON merchant.memberships FOR SELECT TO zp_sandbox_provisioner USING (true);

-- Least privilege. The provisioner creates rows and reads what its checks
-- need; it cannot update or delete anything. zp_gateway may call the
-- function and read its own tenant's sandbox row, nothing more.
GRANT USAGE ON SCHEMA merchant TO zp_sandbox_provisioner;
GRANT SELECT, INSERT ON merchant.tenants, merchant.merchants, merchant.memberships, merchant.test_sandboxes
    TO zp_sandbox_provisioner;
GRANT SELECT ON merchant.test_sandboxes TO zp_gateway;

-- The function belongs to the provisioner, so it runs with that role's
-- rights only. ALTER ... OWNER needs the new owner to hold CREATE on the
-- schema at that moment; it is taken back straight away. EXECUTE is granted
-- first, while the migrator still owns the function (grants carry over).
REVOKE ALL ON FUNCTION merchant.zp_provision_test_sandbox(text, text, text, text, text, text, text[], text, bytea, bytea, interval, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION merchant.zp_provision_test_sandbox(text, text, text, text, text, text, text[], text, bytea, bytea, interval, integer)
    TO zp_gateway;
GRANT CREATE ON SCHEMA merchant TO zp_sandbox_provisioner;
ALTER FUNCTION merchant.zp_provision_test_sandbox(text, text, text, text, text, text, text[], text, bytea, bytea, interval, integer)
    OWNER TO zp_sandbox_provisioner;
REVOKE CREATE ON SCHEMA merchant FROM zp_sandbox_provisioner;
-- +goose StatementEnd
