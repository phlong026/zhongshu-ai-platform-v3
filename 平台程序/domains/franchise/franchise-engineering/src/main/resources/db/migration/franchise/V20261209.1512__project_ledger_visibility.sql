ALTER TABLE fr_eng_project
    ADD COLUMN ledger_viewer_user_id bigint,
    ADD COLUMN ledger_visibility integer NOT NULL DEFAULT 0 CHECK (ledger_visibility BETWEEN 0 AND 15);
