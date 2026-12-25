package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.ByteBuffer;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.StringJoiner;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.dal.FinPayableMapper.ENGINEERING_NAMES;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.RECONCILIATION_MONTH_INVALID;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.REFERENCE_INVALID_FIN;

/** 财务工作台的逐笔现金流水。列表与汇总分开，共用同一数据版本。 */
@Service
public class FinFlowReadService {

    private static final Set<String> DIRECTIONS = Set.of("all", "in", "out");
    private static final List<String> SOURCE_KINDS = List.of("receipt", "payment", "refund");
    private static final Set<String> REFUNDABLE_KINDS = Set.of("receipt", "payment");
    private static final Set<String> REVISION_ROLES = Set.of("finance", "finance-lead");
    private static final Set<String> REVISION_SOURCE_TYPES = Set.of("manual", "business");
    private static final List<String> REFERENCE_FIELDS = List.of("payableId", "receiptId", "paymentId", "voucherFileId");

    // 退款可跨月，改名、作废或补录会改变搜索和可退额。版本覆盖本组织的关联行，
    // 不依赖时间戳精度，也不把事务号或其他组织的信息返回客户端。
    // 月内原单已带行版本，只补查退款涉及且未出现在当前流水内的原单。收付同号不能互相去重。
    // 收款更正不改变付款、退款或其关联行集合。把可见收款单独聚合，合并后仍是原行集的计数和异或值。
    private static final int MAX_KEYS = 120_000;
    private static final String RECEIPT_VALUE = """
        SELECT id,hash_record_extended(ROW(rel,id,stamp),0) fingerprint,
               CASE WHEN internal_transfer THEN 0 ELSE COALESCE(amount_cents,0) END received
        FROM scoped WHERE source_kind='receipt'
        """;
    private static final String VERSION = """
        , extra AS (
          SELECT origin_kind,origin_id FROM scoped WHERE source_kind='refund'
          EXCEPT SELECT source_kind,id FROM scoped WHERE source_kind<>'refund'
        ), paid AS (
          SELECT rel,id,stamp,payable_id FROM scoped WHERE source_kind='payment'
          UNION ALL SELECT m.tableoid,m.id,m.xmin,m.payable_id FROM fr_fin_payment m
          WHERE m.company_id=(SELECT org FROM cfg)
            AND m.id IN (SELECT origin_id FROM extra WHERE origin_kind='payment')
        ), supplies AS (
          SELECT tableoid rel,id,xmin stamp,material_id FROM fr_eng_supply
          WHERE company_id=(SELECT org FROM cfg) AND payable_id IN (SELECT payable_id FROM paid)
        ), versions AS (
          SELECT tableoid,id,xmin FROM fr_fin_receipt WHERE company_id=(SELECT org FROM cfg)
            AND id IN (SELECT origin_id FROM extra WHERE origin_kind='receipt')
          UNION ALL SELECT rel,id,stamp FROM paid
          UNION ALL SELECT tableoid,id,xmin FROM fr_fin_refund WHERE company_id=(SELECT org FROM cfg)
            AND (receipt_id IN (SELECT origin_id FROM scoped WHERE origin_kind='receipt')
              OR payment_id IN (SELECT id FROM paid)
              OR id IN (SELECT id FROM scoped WHERE source_kind='refund'))
          UNION ALL SELECT tableoid,id,xmin FROM fr_fin_payable WHERE company_id=(SELECT org FROM cfg)
            AND id IN (SELECT payable_id FROM paid)
          UNION ALL SELECT tableoid,id,xmin FROM fr_fin_fund_movement WHERE company_id=(SELECT org FROM cfg)
            AND payment_id IN (SELECT id FROM paid)
          UNION ALL SELECT tableoid,payment_id,xmin FROM fr_fin_purchase_allocation WHERE company_id=(SELECT org FROM cfg)
            AND payment_id IN (SELECT id FROM paid)
          UNION ALL SELECT tableoid,id,xmin FROM fr_fin_book WHERE company_id=(SELECT org FROM cfg)
          UNION ALL SELECT tableoid,id,xmin FROM fr_eng_project WHERE company_id=(SELECT org FROM cfg)
          UNION ALL SELECT tableoid,id,xmin FROM fr_eng_expense WHERE company_id=(SELECT org FROM cfg)
            AND payable_id IN (SELECT payable_id FROM paid)
          UNION ALL SELECT tableoid,id,xmin FROM fr_eng_material WHERE company_id=(SELECT org FROM cfg)
            AND id IN (SELECT material_id FROM supplies)
          UNION ALL SELECT rel,id,stamp FROM supplies
        ), version_base AS (
          SELECT count(*) items,COALESCE(bit_xor(hash_record_extended(v,0)),0) signature FROM versions v
        ), receipt_totals AS (
          SELECT count(*) items,COALESCE(bit_xor(fingerprint),0) signature,COALESCE(sum(received),0) received,
            string_agg(int8send(id)||int8send(received)||int8send(fingerprint),''::bytea)
              FILTER (WHERE (SELECT count(*) FROM scoped)<=
        """ + MAX_KEYS + """
              ) contributions
          FROM (
        """ + RECEIPT_VALUE + """
          ) contributions
        ), revision_state AS (
          SELECT b.items+r.items items,b.signature # r.signature signature,r.received,r.contributions,
            md5((b.items+r.items)::text||':'||(b.signature # r.signature)::text) revision
          FROM version_base b CROSS JOIN receipt_totals r
        )
        """;

    // 退款展示可以引用期外或尚未入账的原单。只过滤已删除原单，visible 决定原单本身是否出现在本期。
    private static final String SOURCES = """
        WITH cfg AS (SELECT ?::bigint org,?::date IS NULL all_dates,?::date since,?::date until_date),
        receipts AS NOT MATERIALIZED (
          SELECT r.*,r.tableoid rel,r.xmin stamp,r.status='已登记'
            AND (c.all_dates OR (r.received_date>=c.since AND r.received_date<c.until_date)) visible,
            COALESCE(r.category='账户互转' AND r.source_ref LIKE 'fund-movement:%',false) internal_transfer
          FROM fr_fin_receipt r JOIN cfg c ON c.org=r.company_id WHERE NOT r.deleted
        ), payments AS NOT MATERIALIZED (
          SELECT m.*,m.tableoid rel,m.xmin stamp,m.status='已核实' AND m.funding_type IS DISTINCT FROM 'EMPLOYEE'
            AND (c.all_dates OR (m.pay_date>=c.since AND m.pay_date<c.until_date)) visible
          FROM fr_fin_payment m JOIN cfg c ON c.org=m.company_id WHERE NOT m.deleted
        ), refunds AS (
          SELECT f.* FROM fr_fin_refund f JOIN cfg c ON c.org=f.company_id
          WHERE f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
            AND (f.refund_direction='client' OR f.funding_type IS DISTINCT FROM 'EMPLOYEE')
            AND (c.all_dates OR (f.date>=c.since AND f.date<c.until_date))
        )
        """;
    private static final String SCOPED = SOURCES + """
        , scoped AS (
          SELECT r.id,r.received_date business_date,'receipt' source_kind,'+' sign,r.amount_cents,
            r.internal_transfer,r.id origin_id,'receipt' origin_kind,r.rel,r.stamp,NULL::bigint payable_id
          FROM receipts r WHERE r.visible
          UNION ALL
          SELECT m.id,m.pay_date,'payment','−',m.amount_cents,
            CASE WHEN q.category='账户互转' THEN EXISTS (SELECT FROM fr_fin_fund_movement x
              WHERE x.company_id=m.company_id AND x.payment_id=m.id) ELSE false END,m.id,'payment',
            m.rel,m.stamp,m.payable_id
          FROM payments m
          LEFT JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id AND NOT q.deleted
          WHERE m.visible
          UNION ALL
          SELECT f.id,f.date,'refund',CASE WHEN f.refund_direction='expense' THEN '+' ELSE '−' END,
            f.amount_cents,false,COALESCE(f.receipt_id,f.payment_id),
            CASE WHEN f.refund_direction='client' THEN 'receipt' ELSE 'payment' END,NULL::oid,NULL::xid,NULL::bigint
          FROM refunds f
        )
        """;

    // 取页和补丁只关联指定原单。首搜直接从可见原单构建文本，无须先分组再按编号回表。
    // 按页回查退款要走主键，再次引用 refunds 会让 PostgreSQL 先物化整月退款。
    private static final String SELECTED = """
        , originals AS (
          SELECT origin_id id,(origin_kind='receipt') is_receipt,bool_or(source_kind<>'refund') visible,
                 bool_or(internal_transfer) internal_transfer
          FROM wanted GROUP BY origin_id,origin_kind
        ), receipt_source AS (
          SELECT r.*,o.visible,o.internal_transfer FROM fr_fin_receipt r JOIN originals o ON o.is_receipt AND o.id=r.id
          WHERE r.company_id=(SELECT org FROM cfg) AND NOT r.deleted
        ), payment_source AS (
          SELECT m.*,o.visible,o.internal_transfer FROM fr_fin_payment m JOIN originals o ON NOT o.is_receipt AND o.id=m.id
          WHERE m.company_id=(SELECT org FROM cfg) AND NOT m.deleted
        ), refund_source AS (
          SELECT f.* FROM fr_fin_refund f JOIN cfg c ON c.org=f.company_id
          JOIN wanted w ON w.source_kind='refund' AND w.id=f.id
        )
        """;
    private static final String ROWS = """
        , contract_projects AS MATERIALIZED (
          SELECT p.company_id,p.sale_contract_id::text contract_ref,min(p.id) project_id
          FROM fr_eng_project p JOIN cfg d ON d.org=p.company_id
          WHERE p.sale_contract_id IS NOT NULL
          GROUP BY p.company_id,p.sale_contract_id HAVING count(*)=1
        ), engineering_names AS MATERIALIZED (
          SELECT n.company_id,n.payable_id,min(n.name) name,n.stage
          FROM (
        """ + ENGINEERING_NAMES + """
          ) n JOIN cfg d ON d.org=n.company_id
          GROUP BY n.company_id,n.payable_id,n.stage HAVING count(*)=1
        ), receipt_context AS NOT MATERIALIZED (
          SELECT r.id,r.company_id,r.received_date,r.name,r.counterparty,r.category,r.account_name,r.transaction_no,
            r.voucher_file_id,r.status,r.revision_version,r.source_type,r.source_ref,r.amount_cents,
            r.visible,r.internal_transfer,b.id routed_book,b.name book_name,
            CASE WHEN r.source_ref ~ '^sale(?:-allocation)?:[0-9]+(?::|$)' THEN split_part(r.source_ref,':',2)
                 WHEN r.source_ref ~ '^perf-commission:contract:[0-9]+(?::|$)' THEN split_part(r.source_ref,':',3) END contract_ref,
            COALESCE(r.project_id,CASE WHEN r.book_id IS NULL THEN contract.project_id END) routed_project
          FROM receipt_source r
          LEFT JOIN fr_fin_book b ON b.company_id=r.company_id AND b.id=r.book_id
          LEFT JOIN contract_projects contract ON contract.company_id=r.company_id AND contract.contract_ref=
            CASE WHEN r.source_ref ~ '^sale(?:-allocation)?:[0-9]+(?::|$)' THEN split_part(r.source_ref,':',2)
                 WHEN r.source_ref ~ '^perf-commission:contract:[0-9]+(?::|$)' THEN split_part(r.source_ref,':',3) END
        ), payment_context AS NOT MATERIALIZED (
          SELECT m.id,m.company_id,m.pay_date,m.account_name,m.transaction_no,m.voucher_file_id,m.status,
            m.payable_id,m.amount_cents,m.funding_type,m.visible,m.internal_transfer,q.category,q.recipient,q.source_type,
            n.name engineering_name,
            CASE q.stage
              WHEN 'SIGN_AFTER' THEN '签约款' WHEN 'BASE_DONE' THEN '基础完成款' WHEN 'CAP_DONE' THEN '封顶款'
              WHEN 'tail' THEN '交付尾款' WHEN 'performance' THEN '项目回款提成' WHEN 'FULL' THEN '设计费'
              WHEN 'FIRST' THEN '设计首款' WHEN 'TAIL' THEN '设计尾款' WHEN 'engineering' THEN '材料采购'
              WHEN 'engineering_expense' THEN '工程费用' ELSE q.stage END stage_label,
            b.id routed_book,b.name book_name,
            CASE WHEN q.source_ref ~ '^sale(?:-allocation)?:[0-9]+(?::|$)' THEN split_part(q.source_ref,':',2)
                 WHEN q.source_ref ~ '^perf-commission:contract:[0-9]+(?::|$)' THEN split_part(q.source_ref,':',3) END contract_ref,
            COALESCE(q.project_id,CASE WHEN q.id IS NULL THEN m.project_id END,
              CASE WHEN q.book_id IS NULL THEN contract.project_id END) routed_project
          FROM payment_source m
          LEFT JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id AND NOT q.deleted
          LEFT JOIN fr_fin_book b ON b.company_id=q.company_id AND b.id=q.book_id
          LEFT JOIN engineering_names n ON n.company_id=q.company_id AND n.payable_id=q.id AND n.stage=q.stage
          LEFT JOIN contract_projects contract ON contract.company_id=q.company_id AND contract.contract_ref=
            CASE WHEN q.source_ref ~ '^sale(?:-allocation)?:[0-9]+(?::|$)' THEN split_part(q.source_ref,':',2)
                 WHEN q.source_ref ~ '^perf-commission:contract:[0-9]+(?::|$)' THEN split_part(q.source_ref,':',3) END
        ), flow_rows AS (
          SELECT r.id,r.received_date business_date,'RECEIPT' type,'receipt' source_kind,
            r.name,COALESCE(p.name,r.book_name,CASE WHEN r.contract_ref IS NOT NULL THEN '客户合同款' END,'公司日常账') project_name,
            r.counterparty,COALESCE(r.category,CASE WHEN r.source_type='business' THEN '合同回款' ELSE '其他收款' END) source_label,
            r.account_name,r.transaction_no,r.voucher_file_id,r.status,r.revision_version,r.source_type,
            NULL::bigint payable_id,r.id receipt_id,NULL::bigint payment_id,r.amount_cents,'+' sign,
            CASE WHEN r.routed_project IS NOT NULL THEN 'project:'||r.routed_project
                 WHEN r.routed_book IS NOT NULL THEN 'book:'||r.routed_book
                 WHEN r.contract_ref IS NOT NULL THEN 'contract:'||r.contract_ref ELSE 'company' END scope,
            NULL::text funding_type,NULL::text refund_direction,
            COALESCE(r.source_ref LIKE 'employee-recovery:%',false) employee_recovery,false employee_recovery_refund,
            COALESCE(r.source_ref LIKE 'fund-movement:%',false) fund_movement,
            r.internal_transfer
          FROM receipt_context r
          LEFT JOIN fr_eng_project p ON p.company_id=r.company_id AND p.id=r.routed_project
          WHERE r.visible
          UNION ALL
          SELECT m.id,m.pay_date,'PAYMENT','payment',COALESCE(m.engineering_name,m.stage_label,m.recipient,'付款'),
            COALESCE(p.name,m.book_name,CASE WHEN m.contract_ref IS NOT NULL THEN '客户合同款' END,'公司日常账'),m.recipient,
            COALESCE(m.category,m.stage_label,m.source_type,'其他费用'),m.account_name,
            COALESCE(m.transaction_no,batch.transaction_no),m.voucher_file_id,m.status,NULL,m.source_type,
            m.payable_id,NULL,m.id,m.amount_cents,'−',
            CASE WHEN m.routed_project IS NOT NULL THEN 'project:'||m.routed_project
                 WHEN m.routed_book IS NOT NULL THEN 'book:'||m.routed_book
                 WHEN m.contract_ref IS NOT NULL THEN 'contract:'||m.contract_ref ELSE 'company' END,
            m.funding_type,NULL,false,false,false,m.internal_transfer
          FROM payment_context m
          LEFT JOIN fr_eng_project p ON p.company_id=m.company_id AND p.id=m.routed_project
          LEFT JOIN fr_fin_purchase_allocation batch ON batch.company_id=m.company_id AND batch.payment_id=m.id
          WHERE m.visible
          UNION ALL
          SELECT f.id,f.date,CASE WHEN f.refund_direction='expense' THEN 'EXPENSE_REFUND' ELSE 'REFUND' END,
            'refund',CASE WHEN f.refund_direction='expense' THEN '支出退回 · '||COALESCE(m.engineering_name,m.stage_label,m.recipient,'原付款')
                          WHEN r.source_ref LIKE 'employee-recovery:%' THEN '员工归还退款 · '||COALESCE(r.name,'原收款')
                          ELSE '客户退款 · '||COALESCE(r.name,'原收款') END,
            COALESCE(p.name,r.book_name,m.book_name,CASE WHEN COALESCE(r.contract_ref,m.contract_ref) IS NOT NULL
              THEN '客户合同款' END,'公司日常账'),
            COALESCE(m.recipient,r.counterparty),COALESCE(r.category,m.category,m.stage_label,CASE WHEN r.source_type='business' THEN '合同回款'
              WHEN f.refund_direction='expense' THEN '其他费用' ELSE '客户退款' END),
            NULL::text,f.transaction_no,f.voucher_file_id,f.status,NULL,
            COALESCE(r.source_type,m.source_type),m.payable_id,f.receipt_id,f.payment_id,f.amount_cents,
            CASE WHEN f.refund_direction='expense' THEN '+' ELSE '−' END,
            CASE WHEN COALESCE(r.routed_project,m.routed_project) IS NOT NULL THEN 'project:'||COALESCE(r.routed_project,m.routed_project)
                 WHEN COALESCE(r.routed_book,m.routed_book) IS NOT NULL THEN 'book:'||COALESCE(r.routed_book,m.routed_book)
                 WHEN COALESCE(r.contract_ref,m.contract_ref) IS NOT NULL THEN 'contract:'||COALESCE(r.contract_ref,m.contract_ref)
                 ELSE 'company' END,
            f.funding_type,f.refund_direction,false,
            COALESCE((f.refund_direction='client' AND r.source_ref LIKE 'employee-recovery:%'),false),
            false,false
          FROM refund_source f
          LEFT JOIN receipt_context r ON r.company_id=f.company_id AND r.id=f.receipt_id AND f.refund_direction='client'
          LEFT JOIN payment_context m ON m.company_id=f.company_id AND m.id=f.payment_id AND f.refund_direction='expense'
          LEFT JOIN fr_eng_project p ON p.company_id=f.company_id AND p.id=COALESCE(r.routed_project,m.routed_project)
        )
        """;
    private static final String DETAILS = SELECTED + ROWS;
    // 可退金额与资金操作标志只属于返回的这一页，不让首次搜索为所有公司流水计算。
    private static final String OUTPUT = """
        , receipt_refunds AS (
          SELECT receipt_id,sum(amount_cents) amount
          FROM fr_fin_refund
          WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND NOT deleted
            AND replaced_by_id IS NULL AND refund_direction='client'
            AND receipt_id IN (SELECT id FROM page_rows WHERE source_kind='receipt')
          GROUP BY receipt_id
        ), payment_refunds AS (
          SELECT payment_id,sum(amount_cents) amount
          FROM fr_fin_refund
          WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND NOT deleted
            AND replaced_by_id IS NULL AND refund_direction='expense'
            AND payment_id IN (SELECT id FROM page_rows WHERE source_kind='payment')
          GROUP BY payment_id
        )
        SELECT s.total,v.revision,p.id,p.business_date AS "businessDate",p.type,p.source_kind AS "sourceKind",
          p.name,p.project_name AS "projectName",p.counterparty,p.source_label AS "sourceLabel",
          p.account_name AS "accountName",p.transaction_no AS "transactionNo",p.voucher_file_id AS "voucherFileId",
          p.status,p.revision_version AS "revisionVersion",p.source_type AS "sourceType",p.payable_id AS "payableId",
          p.receipt_id AS "receiptId",p.payment_id AS "paymentId",p.amount_cents AS "amountCents",p.sign,p.scope,
          p.funding_type AS "fundingType",p.refund_direction AS "refundDirection",
          p.employee_recovery AS "employeeRecovery",p.employee_recovery_refund AS "employeeRecoveryRefund",
          CASE WHEN p.source_kind='payment' THEN EXISTS (SELECT FROM fr_fin_fund_movement x
            WHERE x.company_id=(SELECT org FROM cfg) AND x.payment_id=p.id)
            ELSE p.fund_movement END AS "fundMovement",p.internal_transfer AS "internalTransfer",
          CASE WHEN p.source_kind='refund' THEN 0
            ELSE GREATEST(0,p.amount_cents-COALESCE(rr.amount,pr.amount,0)) END AS "refundableCents"
        FROM page_state s CROSS JOIN revision_state v LEFT JOIN page_rows p ON true
        LEFT JOIN receipt_refunds rr ON p.source_kind='receipt' AND rr.receipt_id=p.id
        LEFT JOIN payment_refunds pr ON p.source_kind='payment' AND pr.payment_id=p.id
        ORDER BY p.business_date DESC NULLS LAST,p.id DESC,
          CASE p.type WHEN 'RECEIPT' THEN 1 WHEN 'PAYMENT' THEN 2 ELSE 3 END
        """;

    // 按原来的日期、编号、来源顺序保存窄键。跳页只取指定区间，行内容始终回库读取。
    // 每个实例最多缓存四个范围，每个范围至多 12 万个键、同样数量的收款贡献和 8 Mi 个字符。
    private static final int MAX_SCOPES = 4;
    private static final int MAX_SEARCH_CHARS = 8 * 1024 * 1024;
    private static final String KEY_ORDER = """
        ORDER BY business_date DESC NULLS LAST,id DESC,
          CASE source_kind WHEN 'receipt' THEN 1 WHEN 'payment' THEN 2 ELSE 3 END
        """;
    private static final String KEYS = SCOPED + """
        SELECT id, source_kind, sign='+' FROM scoped
        """ + KEY_ORDER;
    private static final String BY_KEY = SCOPED + """
        , wanted AS MATERIALIZED (
          SELECT * FROM scoped
          WHERE (source_kind='receipt' AND id=ANY(?::bigint[]))
             OR (source_kind='payment' AND id=ANY(?::bigint[]))
             OR (source_kind='refund' AND id=ANY(?::bigint[]))
        )
        """ + DETAILS + """
        , page_rows AS (SELECT * FROM flow_rows), page_state AS (SELECT ?::bigint total),
          revision_state AS (SELECT ?::text revision)
        """ + OUTPUT;

    private record FlowKey(long id, String kind, boolean incoming, String text) {}
    private record Contribution(long received, long fingerprint) {}
    private record Totals(FlowSummary summary, long count, long items, long signature,
                          Map<Long, Contribution> contributions) {}

    private static final String PAGE = """
        , filtered AS MATERIALIZED (
          SELECT * FROM scoped
          WHERE (?='all' OR (?='in' AND sign='+') OR (?='out' AND sign<>'+'))
            AND (?::text IS NULL OR (source_kind=? AND id=?::bigint))
        ), wanted AS MATERIALIZED (
          SELECT * FROM filtered
        """ + KEY_ORDER + """
          LIMIT ? OFFSET ?
        )
        """ + DETAILS + """
        , page_rows AS (SELECT * FROM flow_rows), page_state AS (SELECT count(*) total FROM filtered)
        """ + OUTPUT;

    // 搜索不带原单定位和预分页，命中后才排序。
    private static final String ALL_DETAILS = ", wanted AS MATERIALIZED (SELECT * FROM scoped)" + DETAILS;
    private static final String SEARCH_TEXT = "lower(concat_ws(' ',name,project_name,counterparty,transaction_no))";
    private static final String SEARCH_KEYS = SOURCES + """
        , refund_source AS (SELECT * FROM refunds),
          receipt_source AS (SELECT * FROM receipts),
          payment_source AS (SELECT *,false internal_transfer FROM payments)
        """ + ROWS
            + " SELECT id,source_kind,sign='+'," + SEARCH_TEXT + " FROM flow_rows " + KEY_ORDER;
    // 与全量搜索共用原单、工程及退款的展示口径，只缩小进入关联计算的候选集。
    private static final String PATCH_KEYS = SCOPED + """
        , flow_patch AS (
          SELECT * FROM scoped WHERE origin_kind=? AND origin_id=?
        ), wanted AS MATERIALIZED (SELECT * FROM flow_patch)
        """ + DETAILS + " SELECT id,source_kind,sign='+'," + SEARCH_TEXT + " FROM flow_rows";
    private static final String SEARCH_PAGE = ALL_DETAILS + """
        , matches AS MATERIALIZED (
          SELECT * FROM flow_rows
          WHERE (?='all' OR (?='in' AND sign='+') OR (?='out' AND sign<>'+'))
            AND position(lower(?) in %s)>0
        ), page_rows AS (
          SELECT * FROM matches
        """.formatted(SEARCH_TEXT) + KEY_ORDER + """
          LIMIT ? OFFSET ?
        ), page_state AS (SELECT count(*) total FROM matches)
        """ + OUTPUT;
    private static final String SNAPSHOT_VERSION = ", revision_state AS (SELECT ?::text revision)";
    private static final String SUMMARY = SCOPED + VERSION + """
        SELECT totals.*,v.*
        FROM revision_state v CROSS JOIN (
          SELECT count(*) n,COALESCE(sum(amount_cents) FILTER (
            WHERE sign='+' AND source_kind<>'receipt' AND NOT internal_transfer),0) other_income,
            COALESCE(sum(amount_cents) FILTER (WHERE sign<>'+' AND NOT internal_transfer),0) outgoing
          FROM scoped
        ) totals
        """;

    private static final String RECEIPT_DELTA = SCOPED + ", flow_delta AS ("
            + RECEIPT_VALUE + """
              AND id=?
            ) SELECT received,fingerprint,?::bigint # fingerprint signature,
              md5(?::bigint::text||':'||(?::bigint # fingerprint)::text) revision
            FROM (VALUES (1)) guard(n) LEFT JOIN flow_delta ON true
            """;

    // 只有主库只读可重复读事务才能在读取标记后安全复用结果。触发器缺失或禁用时走单条 SQL。
    // 把触发器自身的版本也纳入标识，避免停用后重新启用时复用旧值。
    private static final String SNAPSHOT = """
        SELECT json_build_array(inet_server_addr(), inet_server_port(), pg_postmaster_start_time(),
                 current_database(), current_schemas(true), current_user, to_regclass('public.fr_fin_flow_version')::oid,
                 string_agg(t.oid::text||':'||t.xmin::text, ',' ORDER BY t.oid))::text db, lower(?::text) word
        FROM pg_trigger t
        WHERE t.tgfoid=to_regprocedure('public.fr_fin_mark_flow_change()')
          AND t.tgenabled IN ('O','A') AND pg_table_is_visible(t.tgrelid)
        HAVING count(*)=44 AND has_table_privilege(to_regclass('public.fr_fin_flow_version'),'SELECT')
          AND current_setting('transaction_isolation')='repeatable read'
          AND current_setting('transaction_read_only')='on'
          AND pg_current_xact_id_if_assigned() IS NULL AND pg_my_temp_schema()=0
          AND NOT pg_is_in_recovery()
        """;

    private record Scope(long company, DateRange range, String database) {}
    private record ReadView(ReadState state, String word) {}
    private record Version(String writers, String delta) {}
    private record Origin(String kind, long id) {}
    private record Change(Origin origin, String bucket) {
        boolean mayBeVisibleReceipt(DateRange range) {
            return "receipt".equals(origin.kind()) && (range.start() == null
                    || YearMonth.from(range.start()).toString().equals(bucket));
        }
    }
    private final Map<Scope, ReadState> recent = new LinkedHashMap<>(4, 0.75f, true);

    private ReadView view(long company, DateRange range, String word) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()
                || !TransactionSynchronizationManager.isCurrentTransactionReadOnly()) return new ReadView(null, word);
        var snapshots = jdbc.queryForList(SNAPSHOT, word);
        if (snapshots.isEmpty()) return new ReadView(null, word);
        var snapshot = snapshots.get(0);
        Scope scope = new Scope(company, range, (String) snapshot.get("db"));
        // 事务号按分配顺序递增，提交可能倒序。比较每个范围内所有可见的提交。
        Map<String, Version> versions = new LinkedHashMap<>();
        // 旧库没有 delta 列，按原来的整组失效规则读取。
        jdbc.query("""
                SELECT bucket, string_agg(writer::text, ',' ORDER BY writer),
                       CASE WHEN count(*)=1 THEN min(to_jsonb(v)->>'delta') END
                FROM public.fr_fin_flow_version v
                WHERE company_id=? OR (company_id=0 AND bucket='!')
                GROUP BY bucket
                """, rs -> { versions.put(rs.getString(1), new Version(rs.getString(2), rs.getString(3))); }, company);
        synchronized (recent) {
            ReadState state = recent.get(scope);
            if (state == null || !state.matches(versions)) {
                state = new ReadState(scope, versions, state);
                recent.put(scope, state);
                if (recent.size() > MAX_SCOPES) recent.remove(recent.keySet().iterator().next());
            }
            return new ReadView(state, (String) snapshot.get("word"));
        }
    }

    // 退款的原单可能跨月或无日期。原单缺失时无法预测补录月份，保守比较整家公司。
    private Set<String> dependencies(Scope scope) {
        DateRange range = scope.range();
        if (range.start() == null) return null;
        var months = jdbc.queryForList("""
                SELECT to_char(?::date,'YYYY-MM')
                UNION
                SELECT CASE WHEN r.id IS NOT NULL OR p.id IS NOT NULL
                         THEN coalesce(to_char(coalesce(r.received_date,p.pay_date),'YYYY-MM'),'undated') END
                FROM fr_fin_refund f
                LEFT JOIN fr_fin_receipt r ON f.refund_direction='client' AND r.company_id=f.company_id
                  AND r.id=coalesce(f.receipt_id,f.payment_id)
                LEFT JOIN fr_fin_payment p ON f.refund_direction IS DISTINCT FROM 'client' AND p.company_id=f.company_id
                  AND p.id=coalesce(f.receipt_id,f.payment_id)
                WHERE f.company_id=? AND f.date>=? AND f.date<?
                """, String.class, range.start(), scope.company(), range.start(), range.end());
        if (months.contains(null)) return null;
        months.add("*");
        months.add("!");
        return Set.copyOf(months);
    }

    // 只在相同范围内合并首次读取，失败不发布结果。权限和操作按钮仍逐请求计算。
    private final class ReadState {
        private final Scope scope;
        private final Map<String, Version> versions;
        private final Origin correction;
        private volatile Set<String> requiredBuckets;
        private final Change change;
        private final Totals previous;
        private volatile Totals totals;
        private final Object keyLock = new Object();
        private volatile List<FlowKey> keys;
        private volatile boolean searchable;
        private boolean oversized;

        ReadState(Scope scope, Map<String, Version> versions, ReadState prior) {
            this.scope = scope;
            this.versions = versions;
            // 触发器只为组织、编号、日期、可见性均未变的单次更正提供前驱。
            // 先确认前一份汇总已完成，避免借用尚未发布的依赖或保留历代状态。
            change = prior != null && prior.totals != null ? singleCorrection(prior.versions, versions) : null;
            previous = change == null ? null : prior.totals;
            if (change != null) requiredBuckets = prior.requiredBuckets;
            correction = change != null && prior.searchable ? change.origin() : null;
            if (correction != null) keys = prior.keys;
        }

        boolean matches(Map<String, Version> current) {
            Set<String> buckets = requiredBuckets;
            if (buckets == null) return versions.equals(current);
            for (String bucket : buckets) {
                if (!Objects.equals(versions.get(bucket), current.get(bucket))) return false;
            }
            return true;
        }

        synchronized Totals totals() {
            if (totals == null) {
                if (change == null) requiredBuckets = dependencies(scope);
                // 付款可能改挂应付，跨月或不可见原单的版本也在基数内，均须重新计算。
                if (change != null && change.mayBeVisibleReceipt(scope.range())) {
                    totals = correctedReceipts(scope, change.origin().id(), previous);
                }
                if (totals == null) totals = readSummary(scope.company(), scope.range());
            }
            return totals;
        }

        List<FlowKey> keys(boolean search) {
            // 构建搜索文本期间，已有的普通页和汇总仍可读取。列表构建完成后只替换，不再修改。
            if (!search && keys != null) return keys;
            synchronized (keyLock) {
                if (search && oversized) return null;
                if (keys == null || (search && !searchable)) {
                    List<FlowKey> loaded = readKeys(scope, search, correction);
                    if (correction != null && loaded != null) loaded = replaceText(keys, loaded);
                    if (loaded == null) {
                        oversized = true;
                        return null;
                    }
                    keys = loaded;
                    searchable = search;
                }
                return keys;
            }
        }
    }

    // 多个写者、漏读一代、多个范围变化，均无法证明这里只发生了一次更正。
    private static Change singleCorrection(Map<String, Version> before, Map<String, Version> after) {
        if (!before.keySet().equals(after.keySet())) return null;
        Change result = null;
        for (var entry : after.entrySet()) {
            Version old = before.get(entry.getKey());
            Version current = entry.getValue();
            if (old.equals(current)) continue;
            if (result != null || current.delta() == null) return null;
            String[] parts = current.delta().split(":");
            if (parts.length != 3 || !parts[0].equals(old.writers()) || !REFUNDABLE_KINDS.contains(parts[1])) return null;
            result = new Change(new Origin(parts[1], Long.parseLong(parts[2])), entry.getKey());
        }
        return result;
    }

    private static List<FlowKey> replaceText(List<FlowKey> previous, List<FlowKey> changes) {
        if (changes.isEmpty()) return previous;
        // 收、付、退允许同号。新列表承接既有顺序，老事务仍能使用原列表。
        Map<Origin, FlowKey> changed = new HashMap<>();
        for (FlowKey row : changes) changed.put(new Origin(row.kind(), row.id()), row);
        int remaining = MAX_SEARCH_CHARS;
        List<FlowKey> result = new ArrayList<>(previous.size());
        for (FlowKey row : previous) {
            FlowKey next = changed.getOrDefault(new Origin(row.kind(), row.id()), row);
            if ((remaining -= next.text().length()) < 0) return null;
            result.add(next);
        }
        return result;
    }

    // 只有实际搜索才生成拼接文本。按批取数并限制保留字符数，超限改走完整 SQL。
    private List<FlowKey> readKeys(Scope scope, boolean search, Origin correction) {
        if (search) planSearch();
        List<Object> args = baseArgs(scope.company(), scope.range());
        String sql = search ? SEARCH_KEYS : KEYS;
        if (correction != null) {
            sql = PATCH_KEYS;
            args.add(correction.kind());
            args.add(correction.id());
        }
        return jdbc.query(sql, ps -> {
            ps.setFetchSize(2048);
            for (int i = 0; i < args.size(); i++) ps.setObject(i + 1, args.get(i));
        }, rs -> {
            List<FlowKey> result = new ArrayList<>();
            int remaining = MAX_SEARCH_CHARS;
            while (rs.next()) {
                String text = search ? rs.getString(4) : null;
                if (search && (remaining -= text.length()) < 0) return null;
                result.add(new FlowKey(rs.getLong(1), rs.getString(2).intern(), rs.getBoolean(3), text));
            }
            return result;
        });
    }

    private final JdbcTemplate jdbc;

    public FinFlowReadService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record FlowPage(List<Map<String, Object>> list, long total, int pageNo, int pageSize, String revision) {}
    public record FlowSummary(long incomingCents, long outgoingCents, long netCents, String revision) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FlowPage page(PostSnapshot post, String month, String keyword, String direction,
                         String sourceKind, Long sourceId, int pageNo, int pageSize, String expectedRevision) {
        validatePage(month, direction, sourceKind, sourceId, pageNo, pageSize);
        // 消息路由按原单定位，不应被当前页面的期间和筛选条件隐藏。
        boolean exact = sourceKind != null;
        DateRange range = exact ? range(null) : range(month);
        String word = exact ? null : blankToNull(keyword);
        String queryDirection = exact ? "all" : direction;
        ReadView view = view(post.orgId(), range, word);
        ReadState state = view.state();
        List<Object> args = baseArgs(post.orgId(), range);
        if (state != null) {
            Totals totals = state.totals();
            String revision = totals.summary().revision();
            checkRevision(expectedRevision, revision);
            if (!exact && totals.count() <= MAX_KEYS) {
                List<FlowKey> keys = state.keys(word != null);
                if (keys != null) return indexedPage(post, range, keys, view.word(), direction, pageNo, pageSize, revision);
            }
            args.add(revision);
        }
        args.addAll(List.of(queryDirection, queryDirection, queryDirection));
        if (word == null) {
            args.add(sourceKind);
            args.add(sourceKind);
            args.add(sourceId);
        } else {
            planSearch();
            args.add(word);
        }
        args.add(pageSize);
        args.add((long) (pageNo - 1) * pageSize);
        String sql = SCOPED + (state == null ? VERSION : SNAPSHOT_VERSION) + (word == null ? PAGE : SEARCH_PAGE);
        List<Map<String, Object>> result = jdbc.queryForList(sql, args.toArray());
        return pageResult(post, result, pageNo, pageSize, expectedRevision);
    }

    private FlowPage indexedPage(PostSnapshot post, DateRange range, List<FlowKey> keys, String word, String direction,
                                 int pageNo, int pageSize, String revision) {
        long offset = (long) (pageNo - 1) * pageSize;
        long total = keys.size();
        List<FlowKey> selected;
        boolean all = "all".equals(direction);
        if (all && word == null) {
            int start = (int) Math.min(offset, total);
            selected = keys.subList(start, Math.min(start + pageSize, keys.size()));
        } else {
            selected = new ArrayList<>(pageSize);
            total = 0;
            boolean incoming = "in".equals(direction);
            for (FlowKey key : keys) {
                if (!all && key.incoming() != incoming) continue;
                if (word != null && !key.text().contains(word)) continue;
                if (total++ >= offset && selected.size() < pageSize) selected.add(key);
            }
        }
        if (selected.isEmpty()) return new FlowPage(List.of(), total, pageNo, pageSize, revision);

        List<Object> args = baseArgs(post.orgId(), range);
        for (String kind : SOURCE_KINDS) {
            StringJoiner ids = new StringJoiner(",", "{", "}");
            for (FlowKey key : selected) {
                if (key.kind().equals(kind)) ids.add(Long.toString(key.id()));
            }
            args.add(ids.toString());
        }
        args.add(total);
        args.add(revision);
        return pageResult(post, jdbc.queryForList(BY_KEY, args.toArray()), pageNo, pageSize, revision);
    }

    private static FlowPage pageResult(PostSnapshot post, List<Map<String, Object>> result, int pageNo, int pageSize,
                                       String expectedRevision) {
        long total = ((Number) result.get(0).get("total")).longValue();
        String revision = String.valueOf(result.get(0).get("revision"));
        checkRevision(expectedRevision, revision);
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> raw : result) {
            if (raw.get("id") == null) continue;
            rows.add(present(raw, post.roleCode()));
        }
        return new FlowPage(rows, total, pageNo, pageSize, revision);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FlowSummary summary(PostSnapshot post, String month) {
        DateRange range = range(month);
        ReadState state = view(post.orgId(), range, null).state();
        return (state == null ? readSummary(post.orgId(), range) : state.totals()).summary();
    }

    // 日期和来源的选择率相差很大。通用计划把大范围原单误估为单行，造成退款反复扫描。
    private void planSearch() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            jdbc.execute("SET LOCAL plan_cache_mode = force_custom_plan");
        }
    }

    private static void checkRevision(String expected, String actual) {
        if (expected != null && !expected.equals(actual)) {
            throw new ServiceException(409, "流水已变化，请刷新后重试");
        }
    }

    private Totals readSummary(long company, DateRange range) {
        Map<String, Object> row = jdbc.queryForMap(SUMMARY, baseArgs(company, range).toArray());
        long incoming = ((Number) row.get("other_income")).longValue() + ((Number) row.get("received")).longValue();
        long outgoing = ((Number) row.get("outgoing")).longValue();
        var summary = new FlowSummary(incoming, outgoing, incoming - outgoing, (String) row.get("revision"));
        // 每个可见收款只传三个定长 bigint，超过键数上限不保留明细。
        byte[] bytes = (byte[]) row.get("contributions");
        Map<Long, Contribution> contributions = new HashMap<>();
        if (bytes != null) {
            ByteBuffer data = ByteBuffer.wrap(bytes);
            while (data.hasRemaining()) {
                contributions.put(data.getLong(), new Contribution(data.getLong(), data.getLong()));
            }
        }
        return new Totals(summary, (long) row.get("n"), (long) row.get("items"),
                (long) row.get("signature"), contributions);
    }

    private Totals correctedReceipts(Scope scope, long id, Totals previous) {
        Contribution old = previous.contributions().get(id);
        if (old == null) return null;
        long rest = previous.signature() ^ old.fingerprint();
        List<Object> args = baseArgs(scope.company(), scope.range());
        args.addAll(List.of(id, rest, previous.items(), rest));
        var row = jdbc.queryForMap(RECEIPT_DELTA, args.toArray());
        if (row.get("fingerprint") == null) return null;
        var next = new Contribution(((Number) row.get("received")).longValue(), (long) row.get("fingerprint"));
        long incoming = previous.summary().incomingCents() - old.received() + next.received();
        long outgoing = previous.summary().outgoingCents();
        var summary = new FlowSummary(incoming, outgoing, incoming - outgoing, (String) row.get("revision"));
        // recent 只替换当前状态，已发布的每代最多有一个后继。后继独占贡献表，旧请求只读不可变汇总。
        previous.contributions().put(id, next);
        return new Totals(summary, previous.count(), previous.items(), (long) row.get("signature"), previous.contributions());
    }

    private static Map<String, Object> present(Map<String, Object> raw, String role) {
        Map<String, Object> row = new LinkedHashMap<>(raw);
        row.remove("total");
        row.remove("revision");
        String id = String.valueOf(raw.get("id"));
        String sourceKind = String.valueOf(row.get("sourceKind"));
        String key = switch (sourceKind) {
            case "receipt" -> "r-" + id;
            case "payment" -> "p-" + id;
            default -> "f-" + id;
        };
        row.put("id", id);
        row.put("key", key);
        row.put("sourceId", id);
        for (String reference : REFERENCE_FIELDS) {
            if (row.get(reference) != null) row.put(reference, String.valueOf(row.get(reference)));
        }
        if (row.get("businessDate") != null) row.put("date", row.get("businessDate").toString());
        row.remove("businessDate");
        long amount = ((Number) row.get("amountCents")).longValue();
        long refundable = ((Number) row.get("refundableCents")).longValue();
        boolean movement = Boolean.TRUE.equals(row.get("fundMovement"));
        boolean recovery = Boolean.TRUE.equals(row.get("employeeRecovery"));
        boolean recoveryRefund = Boolean.TRUE.equals(row.get("employeeRecoveryRefund"));
        String type = String.valueOf(row.get("type"));
        row.put("label", recoveryRefund ? "员工归还退款" : switch (type) {
            case "RECEIPT" -> "收款";
            case "PAYMENT" -> "付款";
            case "EXPENSE_REFUND" -> "支出退回";
            default -> "客户退款";
        });
        row.put("category", switch (type) {
            case "RECEIPT" -> "收款";
            case "PAYMENT" -> "付款";
            case "EXPENSE_REFUND" -> "支出退回";
            default -> "退款";
        });
        row.put("amountCents", amount);
        row.put("refundableCents", refundable);
        row.put("canRefund", !movement && !recovery && REFUNDABLE_KINDS.contains(sourceKind) && refundable > 0);
        row.put("canRevise", !movement && !recovery && "receipt".equals(sourceKind)
                && REVISION_ROLES.contains(role) && REVISION_SOURCE_TYPES.contains(row.get("sourceType")));
        row.put("canVoid", !movement && "payment".equals(sourceKind) && "finance-lead".equals(role)
                && "已核实".equals(row.get("status")));
        row.put("canCorrect", "refund".equals(sourceKind) && "finance-lead".equals(role));
        return row;
    }

    private static void validatePage(String month, String direction, String sourceKind, Long sourceId,
                                     int pageNo, int pageSize) {
        range(month);
        if (!DIRECTIONS.contains(direction) || pageNo < 1 || pageSize < 1 || pageSize > 100
                || (sourceKind == null) != (sourceId == null)
                || sourceKind != null && (!SOURCE_KINDS.contains(sourceKind) || sourceId <= 0)) {
            throw exception(REFERENCE_INVALID_FIN);
        }
    }

    private static DateRange range(String month) {
        if (month == null || month.isBlank()) return new DateRange(null, null);
        try {
            LocalDate start = YearMonth.parse(month).atDay(1);
            return new DateRange(start, start.plusMonths(1));
        } catch (DateTimeParseException error) {
            throw exception(RECONCILIATION_MONTH_INVALID);
        }
    }

    private static List<Object> baseArgs(long company, DateRange range) {
        List<Object> args = new ArrayList<>();
        args.add(company);
        args.add(range.start);
        args.add(range.start);
        args.add(range.end);
        return args;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.strip();
    }

    private record DateRange(LocalDate start, LocalDate end) {}
}
