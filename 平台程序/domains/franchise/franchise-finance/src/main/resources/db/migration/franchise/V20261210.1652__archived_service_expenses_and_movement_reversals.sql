CREATE TABLE fr_fin_after_sale_expense (
    payable_id bigint PRIMARY KEY REFERENCES fr_fin_payable(id),
    company_id bigint NOT NULL,
    project_id bigint NOT NULL,
    service_reference varchar(200) NOT NULL CHECK (btrim(service_reference) <> ''),
    voucher_file_id bigint,
    operator_user_id bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE fr_fin_fund_movement
    ADD COLUMN void_reason varchar(200),
    ADD COLUMN void_user_id bigint,
    ADD COLUMN voided_at timestamptz,
    ADD CONSTRAINT ck_fr_fin_movement_void CHECK (
        (voided_at IS NULL AND void_reason IS NULL AND void_user_id IS NULL)
        OR (voided_at IS NOT NULL AND void_user_id IS NOT NULL AND void_reason IS NOT NULL AND btrim(void_reason) <> '')
    );

CREATE INDEX idx_fr_fin_transfer_receipt ON fr_fin_fund_movement(company_id, receipt_id) WHERE kind='TRANSFER';
CREATE INDEX idx_fr_fin_movement_payment ON fr_fin_fund_movement(company_id, payment_id) WHERE payment_id IS NOT NULL;

ALTER TABLE fr_fin_payable DROP CONSTRAINT fr_fin_payable_status_check;
ALTER TABLE fr_fin_payable ADD CONSTRAINT fr_fin_payable_status_check CHECK (
    status IN ('进行中','已结清') OR (status='已作废' AND
        (source_type IS NOT DISTINCT FROM 'reimbursement'
         OR (source_type IS NOT DISTINCT FROM 'manual' AND COALESCE(source_ref,'') LIKE 'fund-movement:%')))
);
