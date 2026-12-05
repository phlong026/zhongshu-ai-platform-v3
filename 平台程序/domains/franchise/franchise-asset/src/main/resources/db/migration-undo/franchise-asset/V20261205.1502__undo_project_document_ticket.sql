-- Invalidate project tickets before dropping the column so none can become generic tickets.
DELETE FROM fr_asset_download_ticket WHERE scope_project_id IS NOT NULL;
ALTER TABLE fr_asset_download_ticket DROP COLUMN scope_project_id;
