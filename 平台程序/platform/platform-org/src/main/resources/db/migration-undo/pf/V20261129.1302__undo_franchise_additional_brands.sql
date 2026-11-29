DO $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION '请在 READ COMMITTED 事务内回退加盟商品牌关联';
    END IF;
    LOCK TABLE pf_franchise_org_brand IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM pf_franchise_org_brand) THEN
        RAISE EXCEPTION '存在加盟商的额外品牌归属，请保留关联表并回退应用版本';
    END IF;
    DROP TABLE pf_franchise_org_brand;
END $$;
