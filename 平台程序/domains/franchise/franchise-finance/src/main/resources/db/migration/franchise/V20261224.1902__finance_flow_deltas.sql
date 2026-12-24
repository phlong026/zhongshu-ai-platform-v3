SET LOCAL lock_timeout = '5s';

-- 仅在一次稳定的单行更正接替唯一旧标记时记录前驱、来源和编号。缺值一律全量失效。
ALTER TABLE public.fr_fin_flow_version ADD COLUMN delta text;

CREATE OR REPLACE FUNCTION public.fr_fin_mark_flow_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    org bigint;
    scope_key text;
    change_key text;
    period text;
    changes text;
    mark_sql text;
    isolation text := current_setting('transaction_isolation');
BEGIN
    -- 常用路径使用可复用的静态计划。可见性和排序不变才允许替换原单及依赖它的退款文本。
    IF TG_OP = 'UPDATE' AND isolation = 'read committed' THEN
        IF TG_TABLE_NAME = 'fr_fin_receipt' THEN
            SELECT n.company_id, coalesce(to_char(n.received_date,'YYYY-MM'),'undated'), ':receipt:' || n.id
            INTO org, scope_key, change_key FROM old_rows o JOIN new_rows n USING (company_id,id)
            WHERE (o.received_date,o.status,o.deleted) IS NOT DISTINCT FROM (n.received_date,n.status,n.deleted)
              AND NOT EXISTS (SELECT FROM old_rows OFFSET 1) AND NOT EXISTS (SELECT FROM new_rows OFFSET 1);
        ELSIF TG_TABLE_NAME = 'fr_fin_payment' THEN
            SELECT n.company_id, coalesce(to_char(n.pay_date,'YYYY-MM'),'undated'), ':payment:' || n.id
            INTO org, scope_key, change_key FROM old_rows o JOIN new_rows n USING (company_id,id)
            WHERE (o.pay_date,o.status,o.deleted,o.funding_type) IS NOT DISTINCT FROM
                  (n.pay_date,n.status,n.deleted,n.funding_type)
              AND NOT EXISTS (SELECT FROM old_rows OFFSET 1) AND NOT EXISTS (SELECT FROM new_rows OFFSET 1);
        END IF;
        IF change_key IS NOT NULL THEN
            WITH removed AS (
                DELETE FROM public.fr_fin_flow_version WHERE ctid IN (
                    SELECT v.ctid FROM public.fr_fin_flow_version v
                    WHERE v.company_id=org AND v.bucket=scope_key AND v.writer<>pg_current_xact_id()
                    FOR UPDATE SKIP LOCKED
                ) RETURNING writer
            )
            INSERT INTO public.fr_fin_flow_version AS existing(company_id,bucket,delta)
            SELECT org,scope_key,CASE WHEN count(*)=1 THEN min(writer::text) || change_key END FROM removed
            ON CONFLICT (company_id,bucket,writer) DO UPDATE SET delta=NULL WHERE existing.delta IS NOT NULL;
            RETURN NULL;
        END IF;
    END IF;

    -- 跨月、跨公司和批量更正覆盖新旧范围。即使同事务先写过一条可增量的记录，也要取消它。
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
    mark_sql := format($sql$
        INSERT INTO public.fr_fin_flow_version AS existing(company_id, bucket)
        SELECT DISTINCT company_id, bucket FROM (%s) changes WHERE company_id IS NOT NULL
        ON CONFLICT (company_id,bucket,writer) DO UPDATE SET delta=NULL WHERE existing.delta IS NOT NULL
    $sql$, changes);

    -- 可串行化事务可能在提交期冲突，不额外读取其他写者。普通事务不等待被锁住的标记。
    IF isolation = 'serializable' THEN
        EXECUTE mark_sql;
        RETURN NULL;
    END IF;
    BEGIN
        EXECUTE format($sql$
            WITH touched AS (%s RETURNING company_id, bucket)
            DELETE FROM public.fr_fin_flow_version WHERE ctid IN (
                SELECT v.ctid FROM public.fr_fin_flow_version v JOIN touched USING (company_id, bucket)
                WHERE v.writer <> pg_current_xact_id() FOR UPDATE OF v SKIP LOCKED
            )
        $sql$, mark_sql);
    EXCEPTION WHEN serialization_failure THEN
        IF isolation <> 'repeatable read' THEN RAISE; END IF;
        -- 快照取得后旧标记可能已被他人清理。子事务回滚后，本事务仍须写入自己的标记。
        RAISE DEBUG '流水版本清理并发冲突，保留本事务标记 % %', TG_TABLE_NAME, TG_OP;
        EXECUTE mark_sql;
    END;
    RETURN NULL;
END;
$$;
