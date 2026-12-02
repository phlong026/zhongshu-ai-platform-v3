ALTER TABLE fr_asset_download_ticket ADD COLUMN scope_handover_version INTEGER;
ALTER TABLE fr_asset_download_ticket DROP CONSTRAINT fr_asset_workflow_download_scope_check;
ALTER TABLE fr_asset_download_ticket ADD CONSTRAINT fr_asset_workflow_download_scope_check CHECK (
    (scope_customer_id IS NULL AND scope_workflow_step IS NULL AND scope_handover_version IS NULL)
    OR (scope_customer_id IS NOT NULL AND scope_workflow_step IS NOT NULL
        AND owner_org_id IS NULL AND scope_commission_id IS NULL AND scope_dispatch_seq IS NULL AND scope_slot IS NULL
        AND scope_contract_id IS NULL
        AND ((scope_handover_version IS NULL AND scope_workflow_step IN
                ('INVITATION','INTRODUCTION','HOUSE_SELECTION','SITE_VISIT','MEASUREMENT','QUOTATION','CONTRACT','START'))
             OR (scope_handover_version IS NOT NULL AND scope_handover_version > 0 AND scope_customer_id > 0
                 AND scope_workflow_step IN
                ('INVITATION','INTRODUCTION','HOUSE_SELECTION','SITE_VISIT','MEASUREMENT','QUOTATION','CONTRACT','SUPPLEMENT'))))
);
