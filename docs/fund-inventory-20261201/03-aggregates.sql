SET default_transaction_read_only = on;
\pset null '∅'
SELECT '账户总数' k, count(*)||' 个' v FROM design_point_account WHERE deleted=false
UNION ALL SELECT '可用积分总计', sum(available_points)::text FROM design_point_account WHERE deleted=false
UNION ALL SELECT '冻结积分总计', sum(reserved_points)::text FROM design_point_account WHERE deleted=false
UNION ALL SELECT '有流水账户', count(DISTINCT user_id)::text FROM design_point_ledger WHERE deleted=false
UNION ALL SELECT '流水总行数', count(*)::text FROM design_point_ledger WHERE deleted=false;
SELECT type, biz_type, count(*) rows, sum(delta) net FROM design_point_ledger WHERE deleted=false GROUP BY type,biz_type ORDER BY net;
