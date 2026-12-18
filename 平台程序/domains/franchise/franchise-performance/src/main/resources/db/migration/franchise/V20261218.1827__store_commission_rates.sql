-- Append-only: a new ratio never rewrites confirmed commissions.
CREATE TABLE fr_perf_store_commission_rate (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    business_bps integer NOT NULL CHECK (business_bps BETWEEN 0 AND 10000),
    engineering_bps integer NOT NULL CHECK (engineering_bps BETWEEN 0 AND 10000),
    author_user_id bigint NOT NULL,
    author_post_id bigint NOT NULL,
    -- Explicit Shanghai midnight; an older writer omitting this field fails closed.
    effective_at timestamptz NOT NULL CHECK ((effective_at AT TIME ZONE 'Asia/Shanghai')::time = TIME '00:00:00'),
    UNIQUE (company_id,revision),
    UNIQUE (company_id,id)
);CREATE INDEX fr_perf_store_commission_rate_active
    ON fr_perf_store_commission_rate(company_id,effective_at DESC,revision DESC);

-- Existing per-contract rules remain unchanged. A generated rule freezes the effective version on first confirmation.
ALTER TABLE fr_perf_contract_rule
    ALTER COLUMN evidence_id DROP NOT NULL,
    ADD COLUMN store_rate_id bigint,
    ADD CONSTRAINT fr_perf_commission_evidence_source CHECK (evidence_id IS NOT NULL OR store_rate_id IS NOT NULL),
    ADD CONSTRAINT fr_perf_contract_rule_store_rate_fk FOREIGN KEY (company_id,store_rate_id) REFERENCES fr_perf_store_commission_rate(company_id,id);
ALTER TABLE fr_perf_contract_release ADD COLUMN fact_key varchar(32), ADD COLUMN review_signature varchar(64);
CREATE UNIQUE INDEX fr_perf_contract_release_fact
    ON fr_perf_contract_release(company_id,rule_id,fact_key) WHERE fact_key IS NOT NULL;

-- This check is in the database for old backend binaries: an automatic rule can never
-- generate a release without the original receipt/milestone key, even after an app-only rollback.
CREATE FUNCTION fr_perf_contract_release_exact_fact() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_family varchar(16);
DECLARE v_rate bigint;
BEGIN
    SELECT family,store_rate_id INTO STRICT v_family,v_rate FROM fr_perf_contract_rule
       WHERE company_id=NEW.company_id AND id=NEW.rule_id;
    IF (v_rate IS NULL AND NEW.fact_key IS NOT NULL)
       OR (v_rate IS NOT NULL AND (NEW.fact_key IS NULL
           OR (v_family='BUSINESS' AND NEW.fact_key !~ '^receipt:[1-9][0-9]{0,18}$')
           OR (v_family='ENGINEERING' AND NEW.fact_key NOT IN ('topping','delivery')))) THEN
        RAISE EXCEPTION 'Exact source fact is required for this commission release' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER fr_perf_contract_release_exact_fact
    BEFORE INSERT OR UPDATE OF company_id,rule_id,fact_key ON fr_perf_contract_release
    FOR EACH ROW EXECUTE FUNCTION fr_perf_contract_release_exact_fact();
