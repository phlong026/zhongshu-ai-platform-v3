-- Append-only: a new ratio never rewrites confirmed commissions.
CREATE TABLE fr_perf_store_commission_rate (
    id bigint PRIMARY KEY,
    company_id bigint NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    business_bps integer NOT NULL CHECK (business_bps BETWEEN 0 AND 10000),
    engineering_bps integer NOT NULL CHECK (engineering_bps BETWEEN 0 AND 10000),
    author_user_id bigint NOT NULL,
    author_post_id bigint NOT NULL,
    effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (company_id,revision),
    UNIQUE (company_id,id)
);

-- Existing per-contract rules remain unchanged. A generated rule freezes the effective version on first confirmation.
ALTER TABLE fr_perf_contract_rule
    ALTER COLUMN evidence_id DROP NOT NULL,
    ADD COLUMN store_rate_id bigint,
    ADD CONSTRAINT fr_perf_commission_evidence_source CHECK (evidence_id IS NOT NULL OR store_rate_id IS NOT NULL),
    ADD CONSTRAINT fr_perf_contract_rule_store_rate_fk FOREIGN KEY (company_id,store_rate_id) REFERENCES fr_perf_store_commission_rate(company_id,id);
ALTER TABLE fr_perf_contract_release ADD COLUMN fact_key varchar(32);
CREATE UNIQUE INDEX fr_perf_contract_release_fact
    ON fr_perf_contract_release(company_id,rule_id,fact_key) WHERE fact_key IS NOT NULL;
