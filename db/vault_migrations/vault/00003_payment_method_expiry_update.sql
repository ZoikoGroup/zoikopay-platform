-- +goose Up
-- BC-06: let a buyer update the expiry date of a saved card without re-entering the card number.
-- Only the non-secret masked display summary changes; sealed instruments (PAN ciphertext) are never touched.
-- The guard below is the database backstop: on an UPDATE of display_summary, only exp_month and exp_year may
-- change, only on an ACTIVE card, and both must stay valid month/year integers.
-- +goose StatementBegin

CREATE FUNCTION vault.zp_summary_expiry_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    m int;
    y int;
BEGIN
    IF NEW.display_summary IS NOT DISTINCT FROM OLD.display_summary THEN
        RETURN NEW;
    END IF;
    IF NEW.method_type <> 'card' THEN
        RAISE EXCEPTION 'only card summaries can change' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status <> 'ACTIVE' THEN
        RAISE EXCEPTION 'only active payment methods can be updated' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.display_summary - 'exp_month' - 'exp_year') IS DISTINCT FROM (OLD.display_summary - 'exp_month' - 'exp_year') THEN
        RAISE EXCEPTION 'only exp_month and exp_year may change in display_summary' USING ERRCODE = 'restrict_violation';
    END IF;
    IF jsonb_typeof(NEW.display_summary -> 'exp_month') <> 'number' OR jsonb_typeof(NEW.display_summary -> 'exp_year') <> 'number' THEN
        RAISE EXCEPTION 'exp_month and exp_year must be numbers' USING ERRCODE = 'check_violation';
    END IF;
    m := (NEW.display_summary ->> 'exp_month')::int;
    y := (NEW.display_summary ->> 'exp_year')::int;
    IF m < 1 OR m > 12 OR y < 2000 OR y > 2100 THEN
        RAISE EXCEPTION 'invalid card expiry' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER payment_methods_summary_expiry_only BEFORE UPDATE OF display_summary ON vault.payment_methods
    FOR EACH ROW EXECUTE FUNCTION vault.zp_summary_expiry_only();
CREATE TRIGGER tokens_summary_expiry_only BEFORE UPDATE OF display_summary ON vault.payment_method_tokens
    FOR EACH ROW EXECUTE FUNCTION vault.zp_summary_expiry_only();

GRANT UPDATE (display_summary) ON vault.payment_methods TO zp_vault;
GRANT UPDATE (display_summary) ON vault.payment_method_tokens TO zp_vault;

-- +goose StatementEnd
