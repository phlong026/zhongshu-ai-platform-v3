SET default_transaction_read_only = on;
\pset pager off
\pset null '∅'
\echo '=== D1-9 积分流水快照对齐核对（每账户末条 after ↔ 账户现值） ==='
WITH last_ledger AS (
  SELECT DISTINCT ON (user_id) user_id, id, available_after, reserved_after
  FROM design_point_ledger WHERE deleted=false ORDER BY user_id, id DESC
)
SELECT a.user_id, a.available_points, a.reserved_points,
       ll.available_after AS last_avail_after, ll.reserved_after AS last_resv_after,
       CASE WHEN ll.user_id IS NULL THEN '无流水'
            WHEN ll.available_after=a.available_points AND ll.reserved_after=a.reserved_points THEN '对齐'
            ELSE '不对齐!' END AS verdict
FROM design_point_account a
LEFT JOIN last_ledger ll ON ll.user_id=a.user_id
WHERE a.deleted=false AND (a.available_points<>0 OR a.reserved_points<>0 OR ll.user_id IS NOT NULL)
ORDER BY verdict, a.user_id;
\echo '=== D1-9b 汇总 ==='
SELECT verdict, count(*) FROM (
  SELECT a.user_id,
         CASE WHEN ll.user_id IS NULL THEN '无流水'
              WHEN ll.available_after=a.available_points AND ll.reserved_after=a.reserved_points THEN '对齐'
              ELSE '不对齐!' END AS verdict
  FROM design_point_account a
  LEFT JOIN (SELECT DISTINCT ON (user_id) user_id, available_after, reserved_after
             FROM design_point_ledger WHERE deleted=false ORDER BY user_id, id DESC) ll ON ll.user_id=a.user_id
  WHERE a.deleted=false
) s GROUP BY verdict;
\echo '=== D1-9c 流水有但账户无（孤儿流水） ==='
SELECT l.user_id, count(*) AS ledger_rows, sum(l.delta) AS net_delta
FROM design_point_ledger l
LEFT JOIN design_point_account a ON a.user_id=l.user_id AND a.deleted=false
WHERE l.deleted=false AND a.id IS NULL
GROUP BY l.user_id;
\echo '=== D1-9d 有余额但零流水（凭空余额） ==='
SELECT a.user_id, a.available_points, a.reserved_points, a.version
FROM design_point_account a
LEFT JOIN design_point_ledger l ON l.user_id=a.user_id AND l.deleted=false
WHERE a.deleted=false AND l.id IS NULL AND (a.available_points<>0 OR a.reserved_points<>0);
\echo '=== D1-10d 手工调账汇总（按操作人+原因聚类） ==='
SELECT count(*) rows, sum(delta) net, min(delta) mn, max(delta) mx,
       count(DISTINCT user_id) users, to_char(min(create_time),'MM-DD') AS first, to_char(max(create_time),'MM-DD') AS last
FROM manual_point_adjustment WHERE deleted=false;
\echo '=== D1-10e 手工调账明细（全 30 条） ==='
SELECT id, user_id, delta, left(coalesce(reason,''),46) AS reason, to_char(create_time,'MM-DD HH24:MI') AS created
FROM manual_point_adjustment WHERE deleted=false ORDER BY id;
\echo '=== D1-10f 冻结积分账户（reserved>0）与最近冻结流水 ==='
SELECT a.user_id, a.reserved_points,
       (SELECT x.id FROM design_point_ledger x WHERE x.user_id=a.user_id AND x.deleted=false ORDER BY x.id DESC LIMIT 1) AS last_ledger_id,
       to_char(a.update_time,'MM-DD HH24:MI') AS updated
FROM design_point_account a WHERE a.deleted=false AND a.reserved_points>0 ORDER BY a.reserved_points DESC;
