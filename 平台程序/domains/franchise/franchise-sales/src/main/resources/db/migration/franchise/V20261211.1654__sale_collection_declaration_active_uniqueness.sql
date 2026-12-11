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
