-- These are account aliases for manual receipts, never bank account credentials.
CREATE TABLE fr_fin_receipt_account (
    id bigint PRIMARY KEY, company_id bigint NOT NULL, name varchar(32) NOT NULL,
    active boolean NOT NULL DEFAULT TRUE, created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(company_id, id)
);
-- No recycling a disabled alias: historical snapshots keep their original meaning.
CREATE UNIQUE INDEX uq_fr_fin_receipt_account_name ON fr_fin_receipt_account(company_id,lower(name));

CREATE TABLE fr_fin_receipt_account_preference (
    id bigint PRIMARY KEY, company_id bigint NOT NULL, user_id bigint NOT NULL,
    account_id bigint, revision bigint NOT NULL,
    UNIQUE(company_id,user_id),
    FOREIGN KEY(company_id,account_id) REFERENCES fr_fin_receipt_account(company_id,id)
);
ALTER TABLE fr_fin_receipt ADD COLUMN receipt_account_id bigint;
ALTER TABLE fr_fin_receipt ADD CONSTRAINT fk_fr_fin_receipt_directory
    FOREIGN KEY(company_id,receipt_account_id) REFERENCES fr_fin_receipt_account(company_id,id);
