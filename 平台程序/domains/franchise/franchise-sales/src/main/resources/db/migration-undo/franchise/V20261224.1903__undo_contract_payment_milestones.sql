DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM fr_sale_payment_stage WHERE trigger_type IN ('ON_START','ON_TOPPING'))
       OR EXISTS (SELECT 1 FROM fr_sale_payment_plan_version v
                  WHERE v.stages @> '[{"trigger_type":"ON_START"}]'::jsonb
                     OR v.stages @> '[{"trigger_type":"ON_TOPPING"}]'::jsonb)
       OR EXISTS (SELECT 1 FROM fr_customer_payment_plan_draft_version v
                  WHERE v.stages @> '[{"trigger":"ON_START"}]'::jsonb
                     OR v.stages @> '[{"trigger":"ON_TOPPING"}]'::jsonb) THEN
        RAISE EXCEPTION '已有新工程开工或主体封顶付款约定，禁止回退后改变业务语义；请使用兼容版本修复';
    END IF;
END $$;
ALTER TABLE fr_sale_payment_stage DROP CONSTRAINT ck_fr_sale_stage_metadata;
ALTER TABLE fr_sale_payment_stage ADD CONSTRAINT ck_fr_sale_stage_metadata CHECK (
    sequence > 0 AND plan_version > 0 AND (ratio_bps IS NULL OR ratio_bps BETWEEN 1 AND 10000)
    AND trigger_type IN ('ON_SIGN','BEFORE_START','NODE_COMPLETED','ON_FINISH','DATE','MANUAL','LEGACY_BASE_DONE','LEGACY_TOPPING')
    AND (trigger_node_index IS NULL OR trigger_node_index BETWEEN 1 AND 100));
