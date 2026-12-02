ALTER TABLE fr_eng_project ADD COLUMN source_customer_handover_id BIGINT;
ALTER TABLE fr_eng_project ADD CONSTRAINT ck_fr_eng_project_handover_source
    CHECK (source_customer_handover_id IS NULL OR (source_commission_id IS NULL AND parent_project_id IS NULL
        AND source_type IN ('HANDOVER','MANUAL') AND customer_id IS NOT NULL AND sale_contract_id IS NOT NULL));
CREATE UNIQUE INDEX uk_fr_eng_project_customer_handover ON fr_eng_project(company_id,source_customer_handover_id)
    WHERE source_customer_handover_id IS NOT NULL;

ALTER TABLE fr_eng_document ALTER COLUMN kind TYPE VARCHAR(32), ALTER COLUMN name TYPE VARCHAR(255);
ALTER TABLE fr_eng_document DROP CONSTRAINT ck_fr_eng_document_kind;
ALTER TABLE fr_eng_document ADD CONSTRAINT ck_fr_eng_document_kind CHECK (kind IN ('DRAWING','DOCUMENT','CUSTOMER_HANDOVER'));
