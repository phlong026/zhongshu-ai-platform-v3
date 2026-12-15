package cn.iocoder.yudao.module.franchise.api;

/** 报销单 q 的员工净归还；期末查询另提供截止日 d.day。原始收据与退款仍分别保留在现金明细中。 */
public final class EmployeeRecoverySql {
    private EmployeeRecoverySql() { }

    public static final String CURRENT = net(false);
    public static final String AT_CUTOFF = net(true);

    private static String net(boolean dated) {
        return """
            COALESCE((SELECT sum(r.amount_cents - COALESCE((
                SELECT sum(f.amount_cents) FROM fr_fin_refund f
                WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.refund_direction='client'
                  AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL %s
            ),0)) FROM fr_fin_receipt r
            WHERE r.company_id=q.company_id AND r.source_type='manual' AND r.source_ref='employee-recovery:'||q.id
              AND r.status='已登记' AND NOT r.deleted %s),0)
            """.formatted(dated ? "AND f.date<=d.day" : "", dated ? "AND r.received_date<=d.day" : "");
    }
}
