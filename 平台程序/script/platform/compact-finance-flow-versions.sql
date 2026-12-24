-- 供表属主在独立连接空闲时段执行。按需重复，直到不再有积压的范围。
-- 为长期无新写入的月份和仅使用可串行化隔离的业务回收旧标记。
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- 不按时间或最大事务号删版本。只有新事务标记可安全接替已提交的旧写者。
WITH backlog AS (
    SELECT company_id, bucket
    FROM public.fr_fin_flow_version
    GROUP BY company_id, bucket
    HAVING count(*) > 1
    ORDER BY count(*) DESC, company_id, bucket
    LIMIT 64
), removed AS (
    DELETE FROM public.fr_fin_flow_version WHERE ctid IN (
        SELECT v.ctid FROM public.fr_fin_flow_version v JOIN backlog USING (company_id, bucket)
        LIMIT 10000 FOR UPDATE OF v SKIP LOCKED
    ) RETURNING company_id, bucket
)
INSERT INTO public.fr_fin_flow_version (company_id, bucket)
SELECT DISTINCT company_id, bucket FROM removed;

COMMIT;
