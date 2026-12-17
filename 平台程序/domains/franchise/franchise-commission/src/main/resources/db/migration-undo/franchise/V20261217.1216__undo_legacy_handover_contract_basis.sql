DO $$
BEGIN
    LOCK TABLE fr_commission_handover IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_commission_handover WHERE internal_contract_id IS NOT NULL OR internal_plan_version IS NOT NULL) THEN
        RAISE EXCEPTION 'Retain the internal handover contract evidence';
    END IF;
    ALTER TABLE fr_commission_handover DROP CONSTRAINT ck_internal_handover_basis,
        DROP COLUMN internal_contract_id, DROP COLUMN internal_plan_version;
END $$;
