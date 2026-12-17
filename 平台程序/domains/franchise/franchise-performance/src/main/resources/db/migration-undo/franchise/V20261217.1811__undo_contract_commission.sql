-- Never remove facts backing an approved rate or an actual payable.
DO $$
BEGIN
  LOCK TABLE fr_perf_contract_rule, fr_perf_contract_release IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM fr_perf_contract_rule) OR EXISTS (SELECT 1 FROM fr_perf_contract_release) THEN
    RAISE EXCEPTION 'contract commission audit records exist; retain both tables';
  END IF;
  DROP TABLE fr_perf_contract_release;
  DROP TABLE fr_perf_contract_rule;
END $$;
