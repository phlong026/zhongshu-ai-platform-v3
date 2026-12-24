SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fr_fin_mark_flow_change() RETURNS trigger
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

ALTER TABLE public.fr_fin_flow_version DROP COLUMN delta;
