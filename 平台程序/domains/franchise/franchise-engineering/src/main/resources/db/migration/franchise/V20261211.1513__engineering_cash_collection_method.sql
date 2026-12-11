-- Cash and other offline receipts have no bank transaction number.
-- The unified finance receipt remains the sole cash fact; this engineering row is only a reference.
ALTER TABLE fr_eng_collection ALTER COLUMN transaction_no DROP NOT NULL;

DROP INDEX IF EXISTS uk_fr_eng_collection_txn;
CREATE UNIQUE INDEX uk_fr_eng_collection_txn
    ON fr_eng_collection (company_id, transaction_no)
    WHERE transaction_no IS NOT NULL AND btrim(transaction_no) <> '';
