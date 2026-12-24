-- New business events use their own trigger codes to preserve the meaning of historical terms.
ALTER TABLE fr_sale_payment_stage DROP CONSTRAINT ck_fr_sale_stage_metadata;
ALTER TABLE fr_sale_payment_stage ADD CONSTRAINT ck_fr_sale_stage_metadata CHECK (
    sequence > 0 AND plan_version > 0 AND (ratio_bps IS NULL OR ratio_bps BETWEEN 1 AND 10000)
    AND trigger_type IN ('ON_SIGN','ON_START','ON_TOPPING','BEFORE_START','NODE_COMPLETED','ON_FINISH','DATE','MANUAL',
                         'LEGACY_BASE_DONE','LEGACY_TOPPING')
    AND (trigger_node_index IS NULL OR trigger_node_index BETWEEN 1 AND 100));
