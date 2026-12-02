DO $$
BEGIN
    LOCK TABLE fr_eng_project, fr_eng_document IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM fr_eng_project WHERE source_customer_handover_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM fr_eng_document WHERE kind='CUSTOMER_HANDOVER' OR length(name)>64) THEN
        RAISE EXCEPTION 'Retain customer handover links and engineering originals before rollback';
    END IF;
    ALTER TABLE fr_eng_document DROP CONSTRAINT ck_fr_eng_document_kind;
    ALTER TABLE fr_eng_document ADD CONSTRAINT ck_fr_eng_document_kind CHECK (kind IN ('DRAWING','DOCUMENT'));
    ALTER TABLE fr_eng_document ALTER COLUMN kind TYPE VARCHAR(16), ALTER COLUMN name TYPE VARCHAR(64);
    DROP INDEX uk_fr_eng_project_customer_handover;
    ALTER TABLE fr_eng_project DROP CONSTRAINT ck_fr_eng_project_handover_source, DROP COLUMN source_customer_handover_id;
END $$;
