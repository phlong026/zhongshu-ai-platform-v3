-- Running the previous application must be preferred after any settings or postings exist.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM fr_perf_store_commission_rate)
       OR EXISTS (SELECT 1 FROM fr_perf_contract_rule WHERE store_rate_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM fr_perf_contract_release WHERE fact_key IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot remove commission policy versions or confirmed source facts';
    END IF;
END $$;
DROP INDEX fr_perf_contract_release_fact;
ALTER TABLE fr_perf_contract_release DROP COLUMN fact_key;
ALTER TABLE fr_perf_contract_rule DROP CONSTRAINT fr_perf_contract_rule_store_rate_fk,
    DROP CONSTRAINT fr_perf_commission_evidence_source,
    DROP COLUMN store_rate_id, ALTER COLUMN evidence_id SET NOT NULL;
DROP TABLE fr_perf_store_commission_rate;
