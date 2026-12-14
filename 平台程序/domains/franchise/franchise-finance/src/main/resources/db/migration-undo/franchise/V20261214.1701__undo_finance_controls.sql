LOCK TABLE fr_fin_purchase_allocation,fr_fin_payroll_rule,fr_fin_payroll_record,fr_fin_payroll_review,fr_fin_purchase_check IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM fr_fin_purchase_allocation) OR EXISTS(SELECT 1 FROM fr_fin_payroll_rule WHERE job_family='FINANCE')
    OR EXISTS(SELECT 1 FROM fr_fin_payroll_record WHERE job_family='FINANCE' OR snapshot ? 'incentive')
    OR EXISTS(SELECT 1 FROM fr_fin_payroll_review) OR EXISTS(SELECT 1 FROM fr_fin_purchase_check)
 THEN RAISE EXCEPTION 'FINANCE_CONTROLS_IN_USE'; END IF;
END $$;
DROP TABLE fr_fin_purchase_allocation,fr_fin_purchase_check,fr_fin_payroll_review;
ALTER TABLE fr_fin_payroll_rule DROP CONSTRAINT fr_fin_payroll_rule_job_family_check,
 ADD CONSTRAINT fr_fin_payroll_rule_job_family_check CHECK(job_family IN ('BUSINESS','ENGINEERING'));
ALTER TABLE fr_fin_payroll_record DROP CONSTRAINT fr_fin_payroll_record_job_family_check,
 ADD CONSTRAINT fr_fin_payroll_record_job_family_check CHECK(job_family IN ('BUSINESS','ENGINEERING'));
