DO $$
BEGIN
    LOCK TABLE fr_eng_site_record IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_eng_site_record WHERE request_event_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Retain site receipt links; roll back the application without discarding recovery metadata';
    END IF;
    DROP INDEX IF EXISTS uk_fr_eng_site_request_event;
    ALTER TABLE fr_eng_site_record DROP COLUMN IF EXISTS request_event_id;
END $$;
