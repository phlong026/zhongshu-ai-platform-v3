-- Fail closed if active historical declarations already share an evidence or transaction identity.
-- Never delete declarations or rewrite receipt associations as part of this migration.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM fr_sale_collection_declaration
        WHERE voucher_file_id IS NOT NULL
          AND status IN ('PENDING', 'CONFIRMED')
        GROUP BY company_id, voucher_file_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Active sale collection declarations share voucher_file_id; audit original rows and receipt links before applying V20261211.1654';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM fr_sale_collection_declaration
        WHERE transaction_no IS NOT NULL AND btrim(transaction_no) <> ''
          AND status IN ('PENDING', 'CONFIRMED')
        GROUP BY company_id, transaction_no
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Active sale collection declarations share transaction_no; audit original rows and receipt links before applying V20261211.1654';
    END IF;
END $$;

-- An active declaration reserves both its evidence asset and any supplied transaction reference.
-- Returned and superseded declarations remain in history but no longer reserve either identity.
CREATE UNIQUE INDEX uk_fr_sale_collection_declaration_active_voucher
    ON fr_sale_collection_declaration (company_id, voucher_file_id)
    WHERE voucher_file_id IS NOT NULL
      AND status IN ('PENDING', 'CONFIRMED');

CREATE UNIQUE INDEX uk_fr_sale_collection_declaration_active_txn
    ON fr_sale_collection_declaration (company_id, transaction_no)
    WHERE transaction_no IS NOT NULL AND btrim(transaction_no) <> ''
      AND status IN ('PENDING', 'CONFIRMED');
