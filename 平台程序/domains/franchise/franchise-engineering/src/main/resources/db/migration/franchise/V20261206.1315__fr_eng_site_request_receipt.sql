-- Keep the original command fingerprint; link a committed event to its exact site record.
ALTER TABLE fr_eng_site_record ADD COLUMN IF NOT EXISTS request_event_id BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS uk_fr_eng_site_request_event
    ON fr_eng_site_record(request_event_id) WHERE request_event_id IS NOT NULL;
