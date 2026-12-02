DO $$
BEGIN
    LOCK TABLE fr_customer_engineering_handover IN ACCESS EXCLUSIVE MODE;
    IF EXISTS(SELECT 1 FROM fr_customer_engineering_handover) THEN
        RAISE EXCEPTION 'Retain customer engineering handover history before rollback';
    END IF;
    DROP TABLE fr_customer_engineering_handover;
END $$;
