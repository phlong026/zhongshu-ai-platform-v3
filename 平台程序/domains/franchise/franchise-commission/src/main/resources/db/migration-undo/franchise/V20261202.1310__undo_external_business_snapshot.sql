DO $$
BEGIN
    LOCK TABLE fr_commission_handover IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_commission_handover WHERE business_snapshot IS NOT NULL) THEN
        RAISE EXCEPTION 'Retain historical customer business materials before rollback';
    END IF;
    ALTER TABLE fr_commission_handover DROP COLUMN business_snapshot;
END $$;
