SET LOCAL lock_timeout = '5s';

-- 流水读模型的失效标记。保留所有并发提交，不能用最大事务号代替提交顺序。
CREATE TABLE fr_fin_flow_version (
    company_id bigint NOT NULL,
    bucket text NOT NULL,
    writer xid8 NOT NULL DEFAULT pg_current_xact_id(),
    PRIMARY KEY (company_id, bucket, writer)
);

CREATE FUNCTION public.fr_fin_mark_flow_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    period text;
    changes text;
BEGIN
    -- 退款可跨月影响原单，工程、账本和应付关联也可被改写。关联表保守覆盖整家公司。
    period := CASE TG_TABLE_NAME
        WHEN 'fr_fin_receipt' THEN 'coalesce(to_char(received_date, ''YYYY-MM''), ''undated'')'
        WHEN 'fr_fin_payment' THEN 'coalesce(to_char(pay_date, ''YYYY-MM''), ''undated'')'
        ELSE '''*''::text' END;
    changes := CASE TG_OP
        WHEN 'TRUNCATE' THEN 'SELECT 0::bigint company_id, ''!''::text bucket'
        WHEN 'DELETE' THEN format('SELECT company_id, %s bucket FROM old_rows', period)
        WHEN 'INSERT' THEN format('SELECT company_id, %s bucket FROM new_rows', period)
        ELSE format('SELECT company_id, %1$s bucket FROM old_rows UNION ALL SELECT company_id, %1$s FROM new_rows', period)
        END;

    -- 同一事务反复写同一范围只记一次。普通写事务顺带回收已可见的旧标记，
    -- 不等待并行写者。固定快照下不争抢旧行，避免给原业务引入序列化错误。
    EXECUTE format($sql$
        WITH touched AS (
            INSERT INTO public.fr_fin_flow_version(company_id, bucket)
            SELECT DISTINCT company_id, bucket FROM (%s) changes WHERE company_id IS NOT NULL
            ON CONFLICT DO NOTHING RETURNING company_id, bucket
        )
        DELETE FROM public.fr_fin_flow_version WHERE ctid IN (
            SELECT v.ctid FROM public.fr_fin_flow_version v JOIN touched USING (company_id, bucket)
            WHERE v.writer <> pg_current_xact_id() AND current_setting('transaction_isolation') = 'read committed'
            FOR UPDATE OF v SKIP LOCKED
        )
    $sql$, changes);
    RETURN NULL;
END;
$$;

-- 独立财务模块的集成测试稍后才建工程表，补齐时可重复执行。
CREATE FUNCTION public.fr_fin_install_flow_versions() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    tbl text;
    op text;
    refs text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'fr_fin_receipt', 'fr_fin_payment', 'fr_fin_refund', 'fr_fin_payable',
        'fr_fin_fund_movement', 'fr_fin_purchase_allocation', 'fr_fin_book',
        'fr_eng_project', 'fr_eng_expense', 'fr_eng_material', 'fr_eng_supply'
    ] LOOP
        CONTINUE WHEN to_regclass('public.' || tbl) IS NULL;
        FOREACH op IN ARRAY ARRAY['insert', 'update', 'delete', 'truncate'] LOOP
            CONTINUE WHEN EXISTS (SELECT FROM pg_trigger WHERE tgrelid = to_regclass('public.' || tbl)
                                  AND tgname = 'fr_flow_' || op);
            refs := CASE op
                WHEN 'insert' THEN 'REFERENCING NEW TABLE AS new_rows'
                WHEN 'delete' THEN 'REFERENCING OLD TABLE AS old_rows'
                WHEN 'update' THEN 'REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows'
                ELSE '' END;
            EXECUTE format('CREATE TRIGGER fr_flow_%s AFTER %s ON public.%I %s
                            FOR EACH STATEMENT EXECUTE FUNCTION public.fr_fin_mark_flow_change()', op, op, tbl, refs);
        END LOOP;
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.fr_fin_install_flow_versions(), public.fr_fin_mark_flow_change() FROM PUBLIC;
REVOKE ALL ON public.fr_fin_flow_version FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'platform_app') THEN
        REVOKE ALL ON public.fr_fin_flow_version FROM platform_app;
        GRANT SELECT ON public.fr_fin_flow_version TO platform_app;
    END IF;
END;
$$;

SELECT public.fr_fin_install_flow_versions();
