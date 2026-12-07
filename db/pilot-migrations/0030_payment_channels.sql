-- Existing intents remain API-originated. Checkout requests are explicitly bound
-- to their channel, so confirmations and worker dispatch recheck that capability.
ALTER TABLE execution.payment_intents ADD COLUMN channel text NOT NULL DEFAULT 'API' CHECK(channel IN ('API','WEB_CHECKOUT'));
CREATE FUNCTION execution.immutable_payment_channel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.channel IS DISTINCT FROM OLD.channel THEN RAISE EXCEPTION 'payment channel is immutable'; END IF; RETURN NEW; END $$;
CREATE TRIGGER payment_channel_guard BEFORE UPDATE ON execution.payment_intents FOR EACH ROW EXECUTE FUNCTION execution.immutable_payment_channel();
