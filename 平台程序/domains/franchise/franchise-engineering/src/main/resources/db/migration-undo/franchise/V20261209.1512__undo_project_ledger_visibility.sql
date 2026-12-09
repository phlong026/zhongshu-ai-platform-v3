LOCK TABLE fr_eng_project IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM fr_eng_project WHERE ledger_visibility <> 0) THEN
        RAISE EXCEPTION 'Project ledger grants are configured; retain their schema when rolling back.';
    END IF;
END $$;

ALTER TABLE fr_eng_project DROP COLUMN ledger_visibility, DROP COLUMN ledger_viewer_user_id;
