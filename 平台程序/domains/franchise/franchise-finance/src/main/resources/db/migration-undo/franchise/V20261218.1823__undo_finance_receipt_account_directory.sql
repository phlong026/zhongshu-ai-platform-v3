-- Rolling back the app does not require dropping these tables. Refuse to destroy any recorded data.
DO $$ BEGIN
    PERFORM set_config('lock_timeout','5s',true);
    LOCK TABLE fr_fin_receipt, fr_fin_receipt_account, fr_fin_receipt_account_preference IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_fin_receipt_account) OR EXISTS (SELECT 1 FROM fr_fin_receipt_account_preference)
        OR EXISTS (SELECT 1 FROM fr_fin_receipt WHERE receipt_account_id IS NOT NULL)
    THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='收款目录已使用，请保留账户和原单记录'; END IF;
    ALTER TABLE fr_fin_receipt DROP COLUMN receipt_account_id;
    DROP TABLE fr_fin_receipt_account_preference, fr_fin_receipt_account;
END $$;
