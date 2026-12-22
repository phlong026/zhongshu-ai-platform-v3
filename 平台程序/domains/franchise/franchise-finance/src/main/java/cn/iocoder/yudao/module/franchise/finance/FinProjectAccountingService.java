package cn.iocoder.yudao.module.franchise.finance;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ColumnMapRowMapper;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.ORG_MISMATCH;

/** 原单核算投影与不可变确认版本。只记录核对结果，不增加收付款或修改工程结算状态。 */
@Service
public class FinProjectAccountingService {
    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;
    private final FinProjectAccountingAccess access;
    public FinProjectAccountingService(JdbcTemplate jdbc,FranchiseCommands commands,FinProjectAccountingAccess access) {
        this.jdbc=jdbc;this.commands=commands;this.access=access;
    }
    public record Confirm(String sourceHash,long expectedVersion,boolean costsComplete,String note) {}

    /** 每次只用一个 SQL 快照计算金额、来源摘要和最新确认，不能用明细前 500 行估算。 */
    private static final String ACCOUNTING_SCOPE = """
        , cfg AS (SELECT company_id org,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date today FROM chosen),
        """+ContractCashSql.ATTRIBUTION+"""
        , project_contract AS (
          SELECT c.* FROM fr_sale_contract c JOIN chosen p ON p.sale_contract_id=c.id AND p.company_id=c.company_id
        ), project_closure AS (
          SELECT c.* FROM fr_eng_closure c JOIN chosen p ON p.id=c.project_id AND p.company_id=c.company_id
        ), project_stages AS (
          SELECT s.* FROM fr_sale_payment_stage s JOIN project_contract c ON c.id=s.contract_id AND c.company_id=s.company_id
          WHERE NOT s.deleted AND c.status='SIGNED' AND NOT c.deleted
        ), payroll_latest AS (
          SELECT DISTINCT ON (r.user_id,r.job_family,r.month)
            r.id,r.company_id,r.user_id,r.job_family,r.month,r.version,r.snapshot
          FROM fr_fin_payroll_record r JOIN chosen p ON p.company_id=r.company_id
          ORDER BY r.user_id,r.job_family,r.month,r.version DESC,r.id DESC
        ), payroll_commission_lines AS (
          SELECT r.id AS payroll_record_id,r.company_id,r.user_id,r.job_family,r.month,r.version,
            COALESCE(NULLIF(r.snapshot->>'userName',''),'员工') AS user_name,
            CASE jsonb_typeof(line->'stage')
              WHEN 'object' THEN NULLIF(line#>>'{stage,label}','')
              WHEN 'string' THEN NULLIF(line->>'stage','')
            END AS stage,
            line->'stage' AS stage_source,
            CASE WHEN line->>'projectId' ~ '^[1-9][0-9]{0,18}$' THEN (line->>'projectId')::bigint END AS project_id,
            CASE WHEN line->>'amountCents' ~ '^[1-9][0-9]{0,18}$' THEN (line->>'amountCents')::bigint END AS amount_cents,
            COALESCE(line->>'basis','') AS basis
          FROM payroll_latest r
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(r.snapshot->'commissions')='array'
              THEN r.snapshot->'commissions' ELSE '[]'::jsonb END
          ) line
        ), project_commissions AS (
          SELECT l.* FROM payroll_commission_lines l
          JOIN chosen p ON p.company_id=l.company_id AND p.id=l.project_id
          WHERE l.amount_cents>0
          UNION ALL
          -- Contract commissions are independent payables, not payroll or engineering expenses.
          SELECT NULL::bigint,q.company_id,split_part(q.source_ref,':',5)::bigint,split_part(q.source_ref,':',4),
            to_char(q.business_date,'YYYY-MM'),NULL::integer,q.recipient,
            '第'||split_part(q.source_ref,':',6)||'笔',to_jsonb(q.id),p.id,q.total_cents,'按合同签约额及已核实回款核算'
          FROM qs q JOIN chosen p ON p.company_id=q.company_id AND p.sale_contract_id::text=split_part(q.source_ref,':',3)
          WHERE q.source_type='performance' AND NOT q.deleted AND q.status<>'已作废'
        ), stage_cash AS (
        """ + ContractCashSql.STAGE_NET_AT_CUTOFF + """
        ), stage_remaining AS (
          SELECT s.id, GREATEST(0,s.amount_cents-COALESCE(a.collected,0)) AS amount
          FROM project_stages s LEFT JOIN stage_cash a
            ON a.company_id=s.company_id AND a.contract_id=s.contract_id AND a.stage_id=s.id
        ), agreement_projects AS (SELECT company_id,id FROM chosen),
        """+ContractCashSql.ENGINEERING_AGREEMENTS+"""
        , contract_receipts AS (
          SELECT r.id,r.name,r.received_date,a.contract_cents AS amount
          FROM rs r JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
          JOIN chosen p ON a.contract_id=p.sale_contract_id OR (a.contract_id IS NULL AND a.engineering_project_id=p.id)
            -- rs 已核对申报工程、客户和合同。工程尚未绑定合同时，按原申报工程归集已确认的分期款。
            OR (p.sale_contract_id IS NULL AND r.project_id=p.id AND r.source_type='business'
                AND r.source_ref LIKE 'sale:%' AND a.contract_id IS NOT NULL)
          WHERE r.received_date<=(SELECT today FROM cfg)
        ), contract_refunds AS (
          SELECT f.id,f.date,fa.contract_cents AS amount
          FROM fs f JOIN contract_refund_claims fa ON fa.company_id=f.company_id AND fa.refund_id=f.id
          -- 退款按原收款的归属及截止日处理，避免再次根据当前合同绑定筛掉申报工程。
          WHERE f.date<=(SELECT today FROM cfg) AND EXISTS (SELECT 1 FROM contract_receipts r WHERE r.id=f.receipt_id)
        ), cost_categories AS (
          SELECT category,sum(amount_cents) AS amount FROM (
            SELECT COALESCE(NULLIF(category,''),'其他') AS category,amount_cents FROM scoped_costs
            UNION ALL SELECT '分入费用',amount_cents FROM project_allocations
            UNION ALL SELECT COALESCE(NULLIF(purpose,''),'其他'),amount_cents
            FROM engineering_expenses WHERE status='REGISTERED' AND payable_id IS NULL
          ) costs GROUP BY category
        )
        """;

    private static final String ACCOUNTING_SQL = ACCOUNTING_SCOPE + """
        , latest AS (
          SELECT a.* FROM fr_fin_project_accounting a JOIN chosen p ON p.id=a.project_id AND p.company_id=a.company_id
          ORDER BY a.version DESC LIMIT 1
        ), prior_project_allocations AS (
          SELECT a.id,a.company_id,a.payable_id,a.version,a.reason,
            share.project_id,share.amount_cents,share.basis,q.business_date,q.stage,q.category
          FROM project_allocations q CROSS JOIN latest snapshot
          JOIN LATERAL (
            SELECT id,company_id,payable_id,version,reason,shares FROM fr_fin_cost_allocation
            WHERE company_id=q.company_id AND payable_id=q.payable_id AND created_at<=snapshot.confirmed_at
            ORDER BY version DESC LIMIT 1
          ) a ON true
          CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS share(project_id bigint,amount_cents bigint,basis text)
          WHERE share.project_id=q.project_id
        ), accounting_facts AS (
        SELECT p.id::text AS project_id,p.name AS project_name,
          (SELECT id::text FROM project_contract WHERE status='SIGNED' AND NOT deleted) AS contract_id,
          (SELECT total_cents FROM project_contract WHERE status='SIGNED' AND NOT deleted) AS contract_revenue_cents,
          EXISTS(SELECT 1 FROM project_closure WHERE settled_at IS NOT NULL) AS engineering_settled,
          (SELECT cents FROM confirmed_cost) AS confirmed_cost_cents,
          (SELECT COALESCE(sum(amount_cents),0) FROM project_commissions) AS project_commission_cents,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'payrollRecordId',payroll_record_id::text,'userId',user_id::text,'userName',user_name,
            'jobFamily',job_family,'month',month,'version',version,'stage',stage,
            'amountCents',amount_cents::text,'basis',basis
          ) || CASE WHEN payroll_record_id IS NULL THEN jsonb_build_object('source','CONTRACT',
            'payableId',stage_source#>>'{}') ELSE '{}'::jsonb END
            ORDER BY month DESC,user_name,payroll_record_id,stage_source),'[]'::jsonb)::text FROM project_commissions) AS project_commission_lines,
          (SELECT COALESCE(sum(amount_cents),0) FROM engineering_expenses
            WHERE status='REGISTERED' AND payable_id IS NULL) AS unlinked_expense_cents,
          (SELECT COALESCE(jsonb_object_agg(category,amount::text),'{}'::jsonb)::text FROM cost_categories) AS cost_categories,
        """ + FinWorkbenchService.BALANCE_COLUMNS + """
          , (SELECT COALESCE(sum(amount_cents),0) FROM rs) AS received_cents,
          (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='client') AS client_refunded_cents,
          (SELECT COALESCE(sum(amount_cents),0) FROM ms WHERE funding_type='COMPANY') AS paid_cents,
          (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='expense' AND funding_type='COMPANY') AS expense_refunded_cents,
          (SELECT COALESCE(sum(amount),0) FROM stage_remaining) AS receivable_cents,
          -- 老端不把部分金额当作完整余额；新版用独立字段展示已核期次小计。
          (SELECT sum(amount) FROM engineering_agreed_remaining) AS engineering_agreed_receivable_cents,
          (SELECT count(*) FROM engineering_agreed_remaining WHERE needs_review) AS agreement_review_count,
          (SELECT COALESCE(sum(amount),0) FROM contract_receipts)
            - (SELECT COALESCE(sum(amount),0) FROM contract_refunds) AS contract_net_receipts,
          (jsonb_build_object(
            'basis','CONTRACT_CONFIRMED_COST_V1','project',to_jsonb(p)-'ledger_viewer_user_id'-'ledger_visibility',
            -- A later nullable attribution column is not a financial change to an already confirmed contract.
            'contract',(SELECT to_jsonb(c)-'actual_closer_user_id' FROM project_contract c),
            'closure',(SELECT to_jsonb(c) FROM project_closure c),
            'books',(SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]') FROM fr_fin_book b WHERE b.company_id=p.company_id AND b.project_id=p.id),
            'stages',(SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') FROM project_stages s),
            'stageReceipts',(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]') FROM fr_sale_stage_receipt x WHERE x.company_id=p.company_id AND x.contract_id=p.sale_contract_id),
            'payables',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.id)::text,'[]')) FROM qs q),
            'receipts',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id)::text,'[]')) FROM rs r),
            'payments',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.id)::text,'[]')) FROM ms m),
            'refunds',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.id)::text,'[]')) FROM fs f)
          ) || CASE WHEN EXISTS(SELECT 1 FROM engineering_expenses)
              THEN jsonb_build_object('engineeringExpenses',(SELECT md5(jsonb_agg(to_jsonb(e) ORDER BY e.id)::text) FROM engineering_expenses e))
              ELSE '{}'::jsonb END
            || CASE WHEN EXISTS(SELECT 1 FROM project_allocations)
              THEN jsonb_build_object('costAllocations',(SELECT md5(jsonb_agg(to_jsonb(a) ORDER BY a.payable_id)::text) FROM project_allocations a))
              ELSE '{}'::jsonb END
            -- Preserve the original confirmation basis for projects with no commission.
            -- Payroll record IDs and versions remain in the detail, not in the project-local facts.
            || CASE WHEN EXISTS(SELECT 1 FROM project_commissions) THEN jsonb_build_object(
              'projectCommissions',(SELECT md5(jsonb_agg(fact ORDER BY fact)::text)
                FROM (SELECT jsonb_build_array(user_id,job_family,month,stage_source,amount_cents,basis) AS fact
                  FROM project_commissions) commission_facts))
              ELSE '{}'::jsonb END) AS source_basis,
          (SELECT jsonb_build_object('id',a.id::text,'version',a.version,'sourceHash',a.source_hash,
            'snapshot',a.snapshot,'note',a.note,'confirmedBy',a.confirmed_by::text,'confirmedPostId',a.confirmed_post_id::text,
            'confirmedAt',a.confirmed_at)::text FROM latest a) AS latest_snapshot
        FROM fr_eng_project p JOIN chosen c ON c.id=p.id AND c.company_id=p.company_id
        ), allocation_hashes AS (
          SELECT
            (SELECT md5(jsonb_agg(to_jsonb(a)-ARRAY['id','version','reason'] ORDER BY a.payable_id)::text)
               FROM project_allocations a) AS current_effective,
            (SELECT md5(jsonb_agg(to_jsonb(a)-ARRAY['id','version','reason'] ORDER BY a.payable_id)::text)
               FROM prior_project_allocations a) AS previous_effective,
            (SELECT md5(jsonb_agg(to_jsonb(a) ORDER BY a.payable_id)::text)
               FROM prior_project_allocations a) AS previous_legacy
        )
        SELECT f.*,
          CASE WHEN f.contract_revenue_cents IS NULL THEN CASE WHEN f.source_basis#>>'{contract,status}'='VOIDED'
               THEN '合同已作废' ELSE '签约依据待核' END
               WHEN NOT f.engineering_settled THEN '工程结算依据待核' END AS review_hold_reason,
          -- 只去掉工程换人同时写入的字段。不递归删除原单、合同或费用自己的版本、时间、人员和凭证。
          jsonb_set(b.effective,'{project}',(b.effective->'project')
            -ARRAY['manager_user_id','assigned_engineer_user_id','revision','update_time'])::text AS financial_basis,
          b.effective::text AS effective_basis,
          CASE WHEN h.current_effective IS NOT DISTINCT FROM h.previous_effective
             THEN (f.source_basis-'costAllocations' || CASE WHEN h.previous_legacy IS NOT NULL
               THEN jsonb_build_object('costAllocations',h.previous_legacy) ELSE '{}'::jsonb END)::text
          END AS original_legacy_basis
        FROM accounting_facts f CROSS JOIN allocation_hashes h
        CROSS JOIN LATERAL (
          SELECT f.source_basis-'costAllocations' || CASE WHEN h.current_effective IS NOT NULL
            THEN jsonb_build_object('costAllocations',h.current_effective) ELSE '{}'::jsonb END AS effective
        ) b
        """;

    /** 调用方必须先验证公司范围；工作台已按当前公司 / HQ 守卫授权，绝不修改全局 OrgScope。 */
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> readAuthorized(long companyId,long projectId) {
        var rows=jdbc.queryForList(FinWorkbenchService.cte()+ACCOUNTING_SQL,
                FinWorkbenchService.args(companyId,new FinWorkbenchService.Scope(projectId,null),false));
        if(rows.size()!=1)throw exception(ORG_MISMATCH);
        var row=rows.get(0);var result=new LinkedHashMap<String,Object>();
        result.put("projectId",row.get("project_id"));result.put("projectName",row.get("project_name"));
        result.put("asOf",LocalDate.now(ZoneId.of("Asia/Shanghai")).toString());
        result.put("basisCode","CONTRACT_CONFIRMED_COST_V1");
        result.put("basisLabel","工程毛利=合同金额减已确认工程费用；项目贡献利润=工程毛利减已确认项目提成。员工垫付与报销只计一次费用，售后应付沿用项目原账归集。");
        result.put("contractId",row.get("contract_id"));
        Long revenue=row.get("contract_revenue_cents")==null?null:amount(row.get("contract_revenue_cents"));
        long cost=amount(row.get("confirmed_cost_cents"));
        long projectCommission=amount(row.get("project_commission_cents"));
        long netReceived=Math.subtractExact(amount(row.get("received_cents")),amount(row.get("client_refunded_cents")));
        long netPaid=Math.subtractExact(amount(row.get("paid_cents")),amount(row.get("expense_refunded_cents")));
        // 金额统一输出十进制分字符串，避免累计金额和长编号在 JavaScript 中丢失精度。
        result.put("contractRevenueCents",revenue==null?null:revenue.toString());
        Object agreed=row.get("engineering_agreed_receivable_cents");
        long pending = amount(row.get("agreement_review_count"));
        if (pending > 0) {
            result.put("engineeringAgreementNeedsReview", true);
            result.put("agreementReviewCount", pending);
            if (agreed != null) result.put("verifiedEngineeringAgreedReceivableCents", Long.toString(amount(agreed)));
        } else if (agreed != null) result.put("engineeringAgreedReceivableCents", Long.toString(amount(agreed)));
        result.put("confirmedCostCents",Long.toString(cost));
        result.put("projectCommissionCents",Long.toString(projectCommission));
        result.put("projectCommissionLines",JsonUtils.parseArray(
                String.valueOf(row.get("project_commission_lines")),Map.class));
        result.put("projectContributionProfitCents",revenue==null?null:
                Long.toString(Math.subtractExact(Math.subtractExact(revenue,cost),projectCommission)));
        result.put("unlinkedExpenseCents",Long.toString(amount(row.get("unlinked_expense_cents"))));
        result.put("costCategories",parse(String.valueOf(row.get("cost_categories"))));
        result.put("contractNetReceiptsCents",Long.toString(amount(row.get("contract_net_receipts"))));
        result.put("netReceivedCents",Long.toString(netReceived));result.put("companyNetPaidCents",Long.toString(netPaid));
        result.put("cashNetCents",Long.toString(Math.subtractExact(netReceived,netPaid)));
        result.put("grossProfitCents",revenue==null?null:Long.toString(Math.subtractExact(revenue,cost)));
        result.put("receivableCents",Long.toString(amount(row.get("receivable_cents"))));
        result.put("payableOutstandingCents",Long.toString(amount(row.get("outstanding_cents"))));
        result.put("postedOutstandingCents",row.get("posted_outstanding_cents"));
        result.put("materialReviewCents",row.get("material_review_cents"));
        result.put("materialReviewCount",row.get("material_review_count"));
        result.put("otherHoldCents",row.get("other_hold_cents"));
        result.put("otherHoldCount",row.get("other_hold_count"));
        result.put("actionableOutstandingCents",row.get("actionable_outstanding_cents"));
        result.put("engineeringSettled",row.get("engineering_settled"));
        // sourceHash 始终供下一次财务核对使用。历史签名只读，不能充当新提交的令牌。
        String hash=DigestUtil.sha256Hex("project-finance:v2:"+row.get("financial_basis"));
        result.put("sourceHash",hash);
        Map<String,Object> latest=row.get("latest_snapshot")==null?null:parse(String.valueOf(row.get("latest_snapshot")));
        result.put("latestSnapshot",latest);result.put("version",latest==null?0:latest.get("version"));
        // 旧确认只能按旧规则精确比对。若已换人且无法还原原始摘要，保留历史并请财务复核一次。
        boolean current=latest!=null&&matchesOriginal(row,hash,latest.get("sourceHash"));
        result.put("state",latest==null?"UNCONFIRMED":current?"CURRENT":"STALE");
        if(latest!=null&&!current&&row.get("review_hold_reason")!=null)result.put("reviewHoldReason",row.get("review_hold_reason"));
        result.put("ready",revenue!=null && Boolean.TRUE.equals(row.get("engineering_settled")));
        result.put("canConfirm",false); // 总部账本直接复用此投影时始终只读。
        return result;
    }

    private static boolean matchesOriginal(Map<String,Object> row,String currentHash,Object stored){
        Object legacy=row.get("original_legacy_basis");
        return currentHash.equals(stored)||DigestUtil.sha256Hex(String.valueOf(row.get("effective_basis"))).equals(stored)
            || DigestUtil.sha256Hex(String.valueOf(row.get("source_basis"))).equals(stored)
            || legacy!=null&&DigestUtil.sha256Hex(String.valueOf(legacy)).equals(stored);
    }

    public record Review(String id,String name,boolean ready,String holdReason){}
    static final String REVIEW_SCOPE = """
        WITH snapshots AS MATERIALIZED (
          SELECT DISTINCT ON (project_id) company_id,project_id,source_hash,snapshot FROM fr_fin_project_accounting
          WHERE company_id=? ORDER BY project_id,version DESC
        ), projects AS (
          SELECT p.* FROM fr_eng_project p JOIN snapshots s ON s.company_id=p.company_id AND s.project_id=p.id
        ), receipt_routes AS MATERIALIZED (
          SELECT r.project_id,r.id FROM fr_fin_receipt r JOIN snapshots s ON s.company_id=r.company_id AND s.project_id=r.project_id
          UNION SELECT b.project_id,r.id FROM fr_fin_book b JOIN snapshots s ON s.company_id=b.company_id AND s.project_id=b.project_id
            JOIN fr_fin_receipt r ON r.company_id=b.company_id AND r.book_id=b.id
          UNION SELECT p.id,x.receipt_id FROM projects p JOIN fr_sale_stage_receipt x ON x.company_id=p.company_id AND x.contract_id=p.sale_contract_id
          UNION SELECT p.project_id,e.receipt_id FROM snapshots p JOIN fr_eng_collection e ON e.company_id=p.company_id AND e.project_id=p.project_id
        ), payable_routes AS MATERIALIZED (
          SELECT q.project_id,q.id FROM fr_fin_payable q JOIN snapshots s ON s.company_id=q.company_id AND s.project_id=q.project_id
          UNION SELECT b.project_id,q.id FROM fr_fin_book b JOIN snapshots s ON s.company_id=b.company_id AND s.project_id=b.project_id
            JOIN fr_fin_payable q ON q.company_id=b.company_id AND q.book_id=b.id
          UNION SELECT s.project_id,q.id FROM snapshots s JOIN fr_fin_payable q ON q.company_id=s.company_id AND q.project_id IS NULL
            AND q.source_type IN ('design','reimbursement','performance')
        ), payment_routes AS MATERIALIZED (
          SELECT q.project_id,m.id FROM payable_routes q JOIN fr_fin_payment m ON m.payable_id=q.id
            AND m.company_id=(SELECT company_id FROM snapshots LIMIT 1)
        ), refund_routes AS (
          SELECT r.project_id,f.id FROM receipt_routes r JOIN fr_fin_refund f ON f.receipt_id=r.id AND f.company_id=(SELECT company_id FROM snapshots LIMIT 1)
          UNION SELECT m.project_id,f.id FROM payment_routes m JOIN fr_fin_refund f ON f.payment_id=m.id AND f.company_id=(SELECT company_id FROM snapshots LIMIT 1)
        ), receipt_groups AS MATERIALIZED (
          SELECT routes.project_id,array_agg(r) originals FROM receipt_routes routes JOIN fr_fin_receipt r ON r.id=routes.id
            AND r.company_id=(SELECT company_id FROM snapshots LIMIT 1) GROUP BY routes.project_id
        ), payable_groups AS MATERIALIZED (
          SELECT routes.project_id,array_agg(q) originals FROM payable_routes routes JOIN fr_fin_payable q ON q.id=routes.id GROUP BY routes.project_id
        ), payment_groups AS MATERIALIZED (
          SELECT routes.project_id,array_agg(m) originals FROM payment_routes routes JOIN fr_fin_payment m ON m.id=routes.id GROUP BY routes.project_id
        ), refund_groups AS MATERIALIZED (
          SELECT routes.project_id,array_agg(f) originals FROM refund_routes routes JOIN fr_fin_refund f ON f.id=routes.id GROUP BY routes.project_id
        )
        SELECT projection.project_id,projection.project_name,projection.financial_basis,projection.effective_basis,
               projection.source_basis::text,projection.original_legacy_basis,confirmed.source_hash,
               projection.contract_revenue_cents IS NOT NULL AND projection.engineering_settled AS ready,
               CASE WHEN confirmed.snapshot->>'contractId' ~ '^[1-9][0-9]{0,18}$'
                     AND confirmed.snapshot->>'engineeringSettled'='true' THEN projection.review_hold_reason END AS hold_reason
        FROM snapshots confirmed
        LEFT JOIN receipt_groups receipts USING(project_id) LEFT JOIN payable_groups payables USING(project_id)
        LEFT JOIN payment_groups payments USING(project_id) LEFT JOIN refund_groups refunds USING(project_id)
        CROSS JOIN LATERAL (
        """+FinWorkbenchService.confirmedProjectCte()+ACCOUNTING_SQL+") projection";
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Review> review(PostSnapshot post){
        access.require(post,true);
        // Only short links survive this read. Do not retain every project's original ledger JSON in the JVM.
        var rows=new ArrayList<Review>();var mapper=new ColumnMapRowMapper();
        jdbc.query(connection->{var stmt=connection.prepareStatement(REVIEW_SCOPE);stmt.setLong(1,post.orgId());stmt.setFetchSize(8);return stmt;},
            (RowCallbackHandler)rs->{var r=mapper.mapRow(rs,0);
                if(!matchesOriginal(r,DigestUtil.sha256Hex("project-finance:v2:"+r.get("financial_basis")),r.get("source_hash")))
                    rows.add(new Review(rs.getString("project_id"),rs.getString("project_name"),rs.getBoolean("ready"),rs.getString("hold_reason")));
            });
        access.require(post,true); // A long read must not publish results after a role change.
        return rows;
    }

    public record BreakdownLine(String key, String name, String date, String amountCents) {}

    public record ManagerBreakdown(List<BreakdownLine> list, long total, String revision) {}

    // Called after the ledger verifies the manager and the section grant, within the same read snapshot.
    ManagerBreakdown managerBreakdown(long companyId, long projectId, int pageNo, int pageSize, String section) {
        String rows = switch (section) {
            case "receipts" -> """
                SELECT 'receipt:'||id AS key,COALESCE(NULLIF(name,''),'合同收款') AS name,received_date AS date,amount,0 AS sequence
                FROM contract_receipts WHERE amount<>0
                UNION ALL SELECT 'refund:'||id,'客户退款',date,-amount,0 FROM contract_refunds WHERE amount<>0
                """;
            case "receivables" -> """
                SELECT 'stage:'||s.id AS key,COALESCE(NULLIF(s.label,''),s.stage) AS name,NULL::date AS date,r.amount,s.sequence
                FROM stage_remaining r JOIN project_stages s ON s.id=r.id WHERE r.amount>0
                """;
            case "payments" -> """
                SELECT 'payment:'||id AS key,COALESCE(NULLIF(stage,''),'公司付款') AS name,pay_date AS date,amount_cents AS amount,0 AS sequence
                FROM ms WHERE funding_type='COMPANY'
                UNION ALL SELECT 'refund:'||id,'支出退回公司',date,-amount_cents,0
                FROM fs WHERE refund_direction='expense' AND funding_type='COMPANY'
                """;
            case "payables" -> """
                SELECT 'payable:'||q.id AS key,COALESCE(NULLIF(q.stage,''),'应付款') AS name,
                  q.business_date AS date,a.remaining_cents AS amount,0 AS sequence
                FROM payable_amounts a JOIN qs q ON a.id=q.id WHERE a.remaining_cents>0
                """;
            case "costs" -> """
                SELECT 'cost:'||category AS key,category AS name,NULL::date AS date,amount,0 AS sequence
                FROM cost_categories
                """;
            default -> throw new ServiceException(400,"未知的账目分类");
        };
        String scope = FinWorkbenchService.cte() + ACCOUNTING_SCOPE + ", breakdown AS (" + rows + ") ";
        Object[] args = FinWorkbenchService.args(companyId,new FinWorkbenchService.Scope(projectId,null),false);
        // Pin the visible rows, not just their count; a correction may change ordering without adding a row.
        var snapshot = jdbc.queryForMap(scope + """
                SELECT count(*) AS total, md5(COALESCE(jsonb_agg(
                    jsonb_build_array(key,name,date,amount,sequence) ORDER BY key COLLATE "C")::text,'[]')) AS revision
                FROM breakdown
                """, args);
        Object[] pageArgs = Arrays.copyOf(args, args.length + 2);
        pageArgs[args.length] = pageSize;
        pageArgs[args.length + 1] = (long)(pageNo - 1) * pageSize;
        var lines = jdbc.query(scope + """
                SELECT key,name,date,amount::text FROM breakdown
                ORDER BY date DESC NULLS LAST,sequence NULLS LAST,key LIMIT ? OFFSET ?
                """, (rs,n) -> new BreakdownLine(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4)), pageArgs);
        return new ManagerBreakdown(lines, ((Number)snapshot.get("total")).longValue(), (String)snapshot.get("revision"));
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> get(PostSnapshot post,long projectId) {
        access.require(post,false);
        var result=readAuthorized(post.orgId(),projectId);
        access.require(post,false);
        result.put("canConfirm",FinProjectAccountingAccess.canConfirm(post) && Boolean.TRUE.equals(result.get("ready")));
        return result;
    }

    @Transactional
    public Map<String,Object> confirm(PostSnapshot post,long projectId,String key,Confirm command) {
        access.require(post,true);
        key=commands.requireIdempotencyKey(key);
        // READ_COMMITTED 下先串行化同一项目，再以一个 SQL 读取全部来源；后续补录会使当前版本标为待复核。
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,post.orgId()+":project-accounting:"+projectId);
        access.require(post,true);
        var payload=new LinkedHashMap<String,Object>();payload.put("projectId",projectId);payload.put("confirmation",command);
        var replay=commands.replayed(post,key,payload);
        if(replay.isPresent()) {var result=snapshot(post.orgId(),projectId,replay.get().getAggregateId());access.require(post,true);return result;}
        if(command==null || command.sourceHash()==null || !command.sourceHash().matches("[0-9a-f]{64}")
                || command.expectedVersion()<0 || !command.costsComplete() || command.note()==null
                || command.note().isBlank() || command.note().length()>1000)
            throw new ServiceException(400,"请确认项目费用已完整归集，并填写不超过1000字的核算说明");
        var current=readAuthorized(post.orgId(),projectId);
        if(!Boolean.TRUE.equals(current.get("ready")))throw new ServiceException(409,"需有本项目已签合同且工程已结算，才能确认项目核算");
        if(!command.sourceHash().equals(current.get("sourceHash")) || command.expectedVersion()!=amount(current.get("version")))
            throw new ServiceException(409,"项目账或核算版本已有变化，请刷新后重新核对");
        long id=IdWorker.getId(),version=Math.addExact(command.expectedVersion(),1);
        var facts=new LinkedHashMap<>(current);facts.remove("latestSnapshot");facts.remove("version");facts.remove("state");facts.remove("canConfirm");
        jdbc.update("""
            INSERT INTO fr_fin_project_accounting(id,company_id,project_id,version,source_hash,snapshot,note,confirmed_by,confirmed_post_id)
            VALUES(?,?,?,?,?,?::jsonb,?,?,?)
            """,id,post.orgId(),projectId,version,command.sourceHash(),JsonUtils.toJsonString(facts),command.note().trim(),post.userId(),post.postId());
        commands.record(post,"fin-project-accounting",id,version,"fin-project-accounting-confirm",payload,key);
        access.require(post,true);
        return snapshot(post.orgId(),projectId,id);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> history(PostSnapshot post,long projectId,int pageNo,int pageSize) {
        access.require(post,false);requireProject(post.orgId(),projectId);
        if(pageNo<1 || pageNo>100000 || pageSize<1 || pageSize>100)throw new ServiceException(400,"核算版本分页参数无效");
        var rows=jdbc.queryForList("""
            SELECT id::text,version,source_hash,snapshot::text,note,confirmed_by::text,confirmed_post_id::text,confirmed_at
            FROM fr_fin_project_accounting WHERE company_id=? AND project_id=? ORDER BY version DESC LIMIT ? OFFSET ?
            """,post.orgId(),projectId,pageSize,(long)(pageNo-1)*pageSize).stream().map(this::historyRow).toList();
        var stats=jdbc.queryForMap("SELECT count(*) AS total,COALESCE(max(version),0) AS revision FROM fr_fin_project_accounting WHERE company_id=? AND project_id=?",post.orgId(),projectId);
        access.require(post,false);
        return Map.of("list",rows,"total",stats.get("total"),"revision",stats.get("revision"),"pageNo",pageNo,"pageSize",pageSize);
    }
    private Map<String,Object> snapshot(long company,long project,long id) {
        requireProject(company,project);
        var rows=jdbc.queryForList("""
            SELECT id::text,version,source_hash,snapshot::text,note,confirmed_by::text,confirmed_post_id::text,confirmed_at
            FROM fr_fin_project_accounting WHERE company_id=? AND project_id=? AND id=?
            """,company,project,id);
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        return historyRow(rows.get(0));
    }
    private Map<String,Object> historyRow(Map<String,Object> row) {
        var result=new LinkedHashMap<String,Object>();
        result.put("id",row.get("id"));result.put("version",row.get("version"));result.put("sourceHash",row.get("source_hash"));
        result.put("snapshot",parse(String.valueOf(row.get("snapshot"))));result.put("note",row.get("note"));
        result.put("confirmedBy",row.get("confirmed_by"));result.put("confirmedPostId",row.get("confirmed_post_id"));result.put("confirmedAt",row.get("confirmed_at"));
        return result;
    }
    private void requireProject(long company,long project) {
        if(!Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_eng_project WHERE company_id=? AND id=?)",Boolean.class,company,project)))throw exception(ORG_MISMATCH);
    }
    private static long amount(Object value) {return value==null?0:new BigDecimal(value.toString()).longValueExact();}
    @SuppressWarnings("unchecked") private static Map<String,Object> parse(String json) {return JsonUtils.parseObject(json,Map.class);}
}
