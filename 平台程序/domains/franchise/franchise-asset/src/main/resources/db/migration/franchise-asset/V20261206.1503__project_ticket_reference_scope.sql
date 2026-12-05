ALTER TABLE fr_asset_download_ticket ADD COLUMN scope_project_refs_hash VARCHAR(64);
ALTER TABLE fr_asset_download_ticket DROP CONSTRAINT fr_asset_project_scope_check;
ALTER TABLE fr_asset_download_ticket ADD CONSTRAINT fr_asset_project_scope_check CHECK (
    scope_project_id IS NULL OR (scope_project_id > 0 AND owner_org_id IS NULL AND scope_commission_id IS NULL
    AND scope_slot IS NULL AND scope_dispatch_seq IS NULL AND scope_customer_id IS NULL
    AND scope_workflow_step IS NULL AND scope_handover_version IS NULL AND scope_project_refs_hash IS NULL)
);
ALTER TABLE fr_asset_download_ticket ADD CONSTRAINT fr_asset_project_refs_check CHECK (
    scope_project_refs_hash IS NULL OR (length(scope_project_refs_hash)=64 AND scope_project_id IS NULL
    AND owner_org_id IS NULL AND scope_commission_id IS NULL AND scope_contract_id IS NULL AND scope_customer_id IS NULL)
);
-- Previous unscoped tickets cannot prove their original engineering references.
DELETE FROM fr_asset_download_ticket WHERE consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP
    AND (scope_project_id IS NOT NULL OR
        (scope_customer_id IS NULL AND scope_commission_id IS NULL AND scope_contract_id IS NULL));
