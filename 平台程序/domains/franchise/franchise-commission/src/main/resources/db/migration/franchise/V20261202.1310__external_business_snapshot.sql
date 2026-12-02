ALTER TABLE fr_commission_handover ADD COLUMN business_snapshot jsonb
    CHECK (business_snapshot IS NULL OR (source_mode='EXTERNAL' AND jsonb_typeof(business_snapshot)='object'));
