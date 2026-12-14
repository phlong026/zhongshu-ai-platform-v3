-- Existing manual snapshots are immutable. New decisions are keyed to a single version.
ALTER TABLE fr_fin_payroll_rule DROP CONSTRAINT fr_fin_payroll_rule_job_family_check,
 ADD CONSTRAINT fr_fin_payroll_rule_job_family_check CHECK (job_family IN ('BUSINESS','ENGINEERING','FINANCE'));
ALTER TABLE fr_fin_payroll_record DROP CONSTRAINT fr_fin_payroll_record_job_family_check,
 ADD CONSTRAINT fr_fin_payroll_record_job_family_check CHECK (job_family IN ('BUSINESS','ENGINEERING','FINANCE'));
CREATE TABLE fr_fin_payroll_review (
 company_id bigint NOT NULL, record_id bigint NOT NULL, reviewer_id bigint NOT NULL, post_id bigint NOT NULL,
 approved boolean NOT NULL, note varchar(500) NOT NULL CHECK(length(trim(note))>0),
 create_time timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,record_id),
 FOREIGN KEY(company_id,record_id) REFERENCES fr_fin_payroll_record(company_id,id)
);
CREATE TABLE fr_fin_purchase_check (
 company_id bigint NOT NULL, supply_id bigint NOT NULL, facts jsonb NOT NULL, snapshot_id varchar(64) NOT NULL,
 action varchar(12) NOT NULL CHECK(action IN ('SUBMIT','APPROVE','RETURN')),
 actor_id bigint NOT NULL, post_id bigint NOT NULL, note varchar(500) NOT NULL CHECK(length(trim(note))>0),
 revision bigint NOT NULL, create_time timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(company_id,supply_id,revision)
);

CREATE TABLE fr_fin_purchase_allocation (
 company_id bigint NOT NULL, batch_id bigint NOT NULL, supply_id bigint NOT NULL, payment_id bigint PRIMARY KEY,
 transaction_no varchar(100) NOT NULL, amount_cents bigint NOT NULL CHECK(amount_cents>0),
 total_cents bigint NOT NULL CHECK(total_cents>=amount_cents), UNIQUE(company_id,batch_id,supply_id)
);
