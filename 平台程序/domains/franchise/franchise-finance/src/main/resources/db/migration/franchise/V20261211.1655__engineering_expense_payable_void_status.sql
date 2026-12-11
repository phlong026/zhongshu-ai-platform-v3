ALTER TABLE fr_fin_payable DROP CONSTRAINT fr_fin_payable_status_check;
ALTER TABLE fr_fin_payable ADD CONSTRAINT fr_fin_payable_status_check CHECK (
    status IN ('进行中','已结清') OR (status='已作废' AND
        (source_type IS NOT DISTINCT FROM 'reimbursement'
         OR (source_type IS NOT DISTINCT FROM 'manual' AND COALESCE(source_ref,'') LIKE 'fund-movement:%')
         OR (stage IS NOT DISTINCT FROM 'engineering_expense'
             AND (source_type IS NULL OR source_type='engineering_expense')
             AND COALESCE(source_ref,'') LIKE 'engineering-expense:%')))
);
