package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.Map;

/** 薪酬页及已绑定的原应付按同一员工、岗位、核算月核对，不按姓名或费用标签猜归属。 */
record PayrollBalance(long company, long user, String family, String month) {
    static PayrollBalance from(Map<String,Object> row) {
        return new PayrollBalance(Long.parseLong((String)row.get("companyId")),Long.parseLong((String)row.get("userId")),
                (String)row.get("family"),(String)row.get("month"));
    }

    static PayrollBalance forRecord(JdbcTemplate jdbc, long company, long recordId) {
        return jdbc.queryForObject("""
            SELECT user_id, job_family, month FROM fr_fin_payroll_record WHERE company_id=? AND id=?
            """, (rs, i) -> new PayrollBalance(company,rs.getLong(1),rs.getString(2),rs.getString(3)),company,recordId);
    }

    Object[] parameters() { return new Object[]{company,user,family,month}; }

    void lock(JdbcTemplate jdbc) {
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,
                company+":payroll-record:"+user+":"+family+":"+month);
    }

    static final String PAYROLL_BILLS = """
        FROM fr_fin_payable q JOIN fr_fin_payroll_record r ON r.company_id=q.company_id AND r.id=q.payroll_record_id
        WHERE r.company_id=? AND r.user_id=? AND r.job_family=? AND r.month=?
          AND NOT q.deleted AND q.status<>'已作废'
        """;

    // 先拿同一核算月的锁，再按 ID 锁原应付。新语句读取等待期间提交的付款、退回和作废。
    Map<String,Object> lockBillsAndRead(JdbcTemplate jdbc) {
        jdbc.queryForList("SELECT q.id "+PAYROLL_BILLS+" ORDER BY q.id FOR UPDATE OF q",Long.class,parameters());
        return read(jdbc);
    }

    void requirePayout(JdbcTemplate jdbc, Map<String,Object> settlement, long amount) {
        long latest=Long.parseLong((String)settlement.get("currentRecordId"));
        if (!Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT (r.snapshot->'incentive') IS NULL OR COALESCE(v.approved,false)
                FROM fr_fin_payroll_record r
                LEFT JOIN fr_fin_payroll_review v ON v.company_id=r.company_id AND v.record_id=r.id
                WHERE r.company_id=? AND r.id=?
                """,Boolean.class,company,latest))) {
            throw new ServiceException(400,"本版工资须先由另一人复核通过");
        }
        long unpaid=Long.parseLong((String)settlement.get("unpaidCents"));
        if (amount>unpaid) {
            throw new ServiceException(400,"付款超过本版未发金额，请财务核对原应付及付款原单");
        }
        // 兼容原单可能由员工垫付。净垫付占用补登额度，但不算公司现金，报销不在此重复扣除。
        if (!settlement.get("registrationCount").equals(settlement.get("paymentCount")) &&
                Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT COALESCE(SUM(p.amount_cents-COALESCE((
                        SELECT SUM(f.amount_cents) FROM fr_fin_refund f
                        WHERE f.company_id=p.company_id AND f.payment_id=p.id AND f.refund_direction='expense'
                          AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
                    ),0)),0)>?
                    FROM fr_fin_payroll_record r
                    JOIN fr_fin_payable q ON q.company_id=r.company_id AND q.payroll_record_id=r.id
                    JOIN fr_fin_payment p ON p.company_id=q.company_id AND p.payable_id=q.id
                    WHERE r.company_id=? AND r.user_id=? AND r.job_family=? AND r.month=?
                      AND p.status='已核实' AND NOT p.deleted AND p.funding_type='EMPLOYEE'
                    """,Boolean.class,unpaid-amount,company,user,family,month))) {
            throw new ServiceException(400,"计入垫付后超过未发金额，请财务核对垫付及付款原单");
        }
    }

    Map<String,Object> read(JdbcTemplate jdbc) {
        return jdbc.queryForMap("""
            WITH versions AS (
                SELECT id,version,snapshot FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family=? AND month=?
            ), latest AS (
                SELECT id,(snapshot->>'totalCents')::numeric AS due FROM versions ORDER BY version DESC LIMIT 1
            ), originals AS (
                SELECT q.id FROM fr_fin_payable q JOIN versions v ON v.id=q.payroll_record_id WHERE q.company_id=?
            ), registrations AS (
                -- 复用原应付后仍须使旧表单失效。作废不删除登记历史，重试也不增加次数。
                SELECT p.id,p.amount_cents,p.pay_date,p.status,p.deleted,p.funding_type
                FROM fr_fin_payment p JOIN originals q ON q.id=p.payable_id WHERE p.company_id=?
            ), paid AS (
                SELECT id,amount_cents,pay_date FROM registrations
                WHERE status='已核实' AND NOT deleted AND funding_type='COMPANY'
            ), sums AS (
                SELECT COALESCE((SELECT sum(amount_cents) FROM paid),0) AS gross,
                    COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f JOIN paid p ON p.id=f.payment_id
                        WHERE f.company_id=? AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
                          AND f.refund_direction='expense' AND f.funding_type='COMPANY'),0) AS refunded
            )
            SELECT id::text AS "currentRecordId",due::text AS "dueCents",gross::text AS "grossCents",refunded::text AS "refundedCents",
                (gross-refunded)::text AS "paidCents",greatest(due-gross+refunded,0)::text AS "unpaidCents",
                greatest(gross-refunded-due,0)::text AS "overpaidCents",(SELECT count(*) FROM paid) AS "paymentCount",
                (SELECT count(*) FROM registrations) AS "registrationCount",
                (SELECT id::text FROM paid ORDER BY pay_date DESC NULLS LAST,id DESC LIMIT 1) AS "latestPaymentId" FROM latest CROSS JOIN sums
            """,company,user,family,month,company,company,company);
    }
}
