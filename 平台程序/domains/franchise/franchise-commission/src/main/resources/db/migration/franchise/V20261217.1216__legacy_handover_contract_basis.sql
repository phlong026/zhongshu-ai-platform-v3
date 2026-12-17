-- No backfill: old packets missing a witness require a single fresh review.
ALTER TABLE fr_commission_handover
    ADD COLUMN internal_contract_id bigint,
    ADD COLUMN internal_plan_version integer,
    ADD CONSTRAINT ck_internal_handover_basis CHECK (
        (internal_contract_id IS NULL AND internal_plan_version IS NULL)
        OR (source_mode='LEGACY' AND internal_contract_id IS NOT NULL AND internal_contract_id>0
            AND internal_plan_version IS NOT NULL AND internal_plan_version>0));
