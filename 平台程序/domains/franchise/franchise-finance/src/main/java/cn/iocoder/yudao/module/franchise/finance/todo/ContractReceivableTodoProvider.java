package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;

/** Read-only projection: expiry changes the to-do, never the receipt or cash balances. */
@Component
public class ContractReceivableTodoProvider implements TodoProvider {
    // Separate failure domain from regular payables/reimbursements; keep the finance workbench key family.
    public static final String DOMAIN = "fr-fin-receivable";
    public static final String KEY_PREFIX = "fr-fin-workbench:receivable:";
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    private static final Set<String> ROLES = Set.of(FranchiseRoles.FINANCE, FranchiseRoles.FINANCE_LEAD);

    private static final String DUE_RECEIVABLES = """
            WITH first_receipts AS (
                -- 业务移交即可核对首笔。先选当前计划的首期，再判断申报和实收，不能把提醒递补给后续期次。
                SELECT first_stage.id, handover.submitted_at
                FROM fr_sale_contract c
                JOIN system_dept org ON org.id=c.company_id AND org.tenant_id=? AND org.status=0 AND org.deleted=0
                LEFT JOIN fr_eng_project p ON p.company_id=c.company_id AND p.sale_contract_id=c.id
                CROSS JOIN LATERAL (
                    SELECT h.created_at AS submitted_at FROM fr_customer_engineering_handover h
                    WHERE h.tenant_id=org.tenant_id AND h.company_id=c.company_id AND h.customer_id=c.customer_id
                      AND h.frozen #>> '{paymentPlan,contractId}'=c.id::text
                      AND (h.status='PENDING' OR (h.status='ACCEPTED' AND h.project_id=p.id AND p.customer_id=c.customer_id))
                    UNION ALL
                    SELECT h.create_time FROM fr_commission m JOIN fr_commission_handover h
                      ON h.company_id=m.company_id AND h.commission_id=m.id AND h.version=m.handover_version
                    WHERE m.company_id=c.company_id AND m.customer_id=c.customer_id
                      AND (h.source_mode='LEGACY' OR h.payment_plan_snapshot->>'contractId'=c.id::text)
                      AND ((m.status='HANDOVER_SUBMITTED' AND h.status='PENDING')
                        OR (m.status='ACCEPTED' AND h.status='ACCEPTED' AND p.source_commission_id=m.id AND p.customer_id=c.customer_id))
                    ORDER BY submitted_at DESC LIMIT 1
                ) handover
                CROSS JOIN LATERAL (
                    SELECT stage.id FROM fr_sale_payment_stage stage
                    WHERE stage.company_id=c.company_id AND stage.customer_id=c.customer_id AND stage.contract_id=c.id
                      AND stage.plan_version=c.payment_plan_version AND NOT stage.deleted AND stage.amount_cents>0
                    ORDER BY stage.sequence,stage.id LIMIT 1
                ) first_stage
                WHERE c.company_id=? AND c.status='SIGNED' AND NOT c.deleted
                  AND (p.id IS NULL OR ((p.customer_id IS NULL OR p.customer_id=c.customer_id) AND p.status<>'ARCHIVED'
                    AND NOT EXISTS (SELECT 1 FROM fr_eng_project other
                      WHERE other.company_id=c.company_id AND other.sale_contract_id=c.id AND other.id<>p.id)))
            ), eligible AS (
                SELECT s.id, s.company_id, s.contract_id, s.customer_id, s.sequence, customer.name AS customer_name,
                       COALESCE(NULLIF(BTRIM(s.label), ''), '合同第' || s.sequence || '期', '合同款') AS stage_label,
                       s.trigger_type, s.trigger_node_index, s.plan_version, s.after_delivery,
                       s.due_date, c.signed_date, c.payment_plan_version AS contract_plan_version, s.amount_cents
                FROM fr_sale_payment_stage s
                JOIN fr_sale_contract c ON c.id = s.contract_id AND c.company_id = s.company_id AND c.customer_id = s.customer_id
                JOIN fr_customer customer ON customer.id = c.customer_id AND customer.company_id = c.company_id
                WHERE s.company_id = ? AND c.status = 'SIGNED' AND NOT c.deleted AND c.signed_date <= ?
                  AND NOT s.deleted AND s.plan_version = c.payment_plan_version
                  AND s.trigger_type IN ('ON_SIGN', 'DATE', 'MANUAL', 'BEFORE_START', 'ON_START', 'ON_TOPPING', 'NODE_COMPLETED', 'ON_FINISH', 'LEGACY_TOPPING')
                  AND s.status IN ('PENDING','OPEN','SETTLED') AND s.amount_cents > 0
                  AND NOT EXISTS (
                      SELECT 1 FROM fr_sale_collection_declaration d
                      WHERE d.company_id = s.company_id AND d.stage_id = s.id AND d.status = 'PENDING'
                  )
            ), dated AS (
                SELECT e.*, CASE
                    WHEN e.after_delivery IS TRUE THEN
                        CASE WHEN delivery.delivered_at >= p.actual_start_at AND delivery.delivered_by IS NOT NULL
                                   AND delivery.file_asset_id IS NOT NULL AND NULLIF(BTRIM(delivery.recipient), '') IS NOT NULL THEN
                             CASE WHEN e.trigger_type = 'ON_FINISH' THEN delivery.delivered_at
                                  WHEN e.trigger_type IN ('DATE','MANUAL') AND e.due_date IS NOT NULL
                                      THEN GREATEST(delivery.delivered_at, e.due_date) END
                        END
                    WHEN e.trigger_type = 'ON_SIGN' THEN e.signed_date
                    WHEN e.trigger_type IN ('DATE','MANUAL') THEN e.due_date
                    WHEN e.trigger_type = 'BEFORE_START' AND (p.prepared_at AT TIME ZONE 'Asia/Shanghai')::date >= e.signed_date
                        THEN (p.prepared_at AT TIME ZONE 'Asia/Shanghai')::date
                    WHEN e.trigger_type = 'ON_START' AND p.actual_start_at >= e.signed_date THEN p.actual_start_at
                    WHEN e.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING','ON_TOPPING') THEN node.completion_date
                    WHEN e.trigger_type = 'ON_FINISH' THEN finish.completion_date
                END AS due_on
                FROM eligible e
                LEFT JOIN LATERAL (
                    SELECT MIN(p0.id) AS id
                    FROM fr_eng_project p0
                    WHERE (e.after_delivery IS TRUE OR e.trigger_type IN ('BEFORE_START','ON_START','ON_TOPPING','NODE_COMPLETED','ON_FINISH','LEGACY_TOPPING'))
                      AND p0.company_id = e.company_id AND p0.sale_contract_id = e.contract_id
                      AND p0.parent_project_id IS NULL AND p0.source_type IN ('HANDOVER','MANUAL')
                    HAVING COUNT(*) = 1
                ) project_source ON true
                LEFT JOIN fr_eng_project p ON p.id = project_source.id AND p.company_id = e.company_id
                    AND p.customer_id = e.customer_id AND p.payment_plan_version = e.contract_plan_version
                LEFT JOIN fr_eng_closure delivery ON e.after_delivery IS TRUE AND p.actual_start_at >= e.signed_date
                    AND delivery.company_id = p.company_id AND delivery.project_id = p.id
                LEFT JOIN LATERAL (
                    SELECT CASE WHEN COUNT(*) = 1
                                     AND COUNT(*) FILTER (WHERE n.status = 'DONE' AND n.completed_at >= p.actual_start_at) = 1
                                THEN MAX(n.completed_at) END AS completion_date
                    FROM fr_eng_plan_node n
                    WHERE n.company_id = p.company_id AND n.project_id = p.id AND p.actual_start_at >= e.signed_date
                      AND (e.trigger_type = 'NODE_COMPLETED' AND n.node_index = e.trigger_node_index
                        OR e.trigger_type IN ('LEGACY_TOPPING','ON_TOPPING') AND n.milestone = 'TOPPING')
                ) node ON e.after_delivery IS NOT TRUE AND e.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING','ON_TOPPING')
                LEFT JOIN LATERAL (
                    SELECT CASE WHEN COUNT(*) > 0
                                     AND COUNT(*) FILTER (WHERE n.status = 'DONE' AND n.completed_at >= p.actual_start_at) = COUNT(*)
                                THEN MAX(n.completed_at) END AS completion_date
                    FROM fr_eng_plan_node n
                    WHERE n.company_id = p.company_id AND n.project_id = p.id AND p.actual_start_at >= e.signed_date
                ) finish ON e.after_delivery IS NOT TRUE AND e.trigger_type = 'ON_FINISH'
            )
            SELECT d.id, d.stage_label, d.customer_name, d.trigger_type, d.after_delivery, d.plan_version, d.due_on, h.submitted_at,
                   d.amount_cents - COALESCE(net.collected, 0) AS remaining_cents
            FROM dated d
            LEFT JOIN first_receipts h ON h.id=d.id
            LEFT JOIN (
            """ + UnifiedStageAccountPort.STAGE_NET + """
            ) net ON net.company_id = d.company_id AND net.stage_id = d.id
            WHERE (d.due_on <= ? OR (h.submitted_at IS NOT NULL AND d.trigger_type NOT IN ('ON_START','ON_TOPPING')))
              AND d.amount_cents > COALESCE(net.collected, 0)
            ORDER BY d.due_on, d.contract_id, d.sequence, d.id
            """;

    private final JdbcTemplate jdbc;
    private final SystemDirectory directory;
    private final Clock clock;

    @Autowired
    public ContractReceivableTodoProvider(JdbcTemplate jdbc, SystemDirectory directory) {
        this(jdbc, directory, Clock.systemUTC());
    }

    public ContractReceivableTodoProvider(JdbcTemplate jdbc, SystemDirectory directory, Clock clock) {
        this.jdbc = jdbc;
        this.directory = directory;
        this.clock = clock;
    }

    public static boolean canHandle(PostSnapshot post, SystemDirectory directory) {
        // Match the store workbench, /financial-stages, /collect and the uncertain registration-result read.
        String role = post.roleCode();
        return FranchiseRoles.atStore(post) && ROLES.contains(role)
                && directory.roleHasPermission(role, FinPermissions.QUERY)
                && directory.roleHasPermission(role, FinPermissions.REGISTER)
                && directory.roleHasPermission(role, "franchise:sale:collect");
    }

    public static String originalPath(long stageId, int planVersion) {
        return "/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage=" + stageId
                + "&homeStageVersion=" + planVersion;
    }

    @Override
    public String domain() {
        return DOMAIN;
    }

    @Override
    public List<TodoItem> list(PostSnapshot post) {
        if (!canHandle(post, directory)) return List.of();
        LocalDate today = LocalDate.now(clock.withZone(BUSINESS_ZONE));
        // Declarations have their own original-source task. Until checked, they are not deducted from the amount.
        // A return or confirmation naturally makes the remaining due amount reappear if it is still positive.
        return jdbc.query(DUE_RECEIVABLES, (rs, index) -> {
            long id = rs.getLong("id");
            LocalDate due = rs.getObject("due_on", LocalDate.class);
            // 只发一条版本化的原单链接。合同已到期时优先展示原到期状态。
            if (due == null || due.isAfter(today)) {
                return new TodoItem(DOMAIN, KEY_PREFIX + id, rs.getString("customer_name") + " · 首笔收款待确认",
                        "待确认收款", rs.getLong("remaining_cents"), true, null,
                        originalPath(id, rs.getInt("plan_version")), rs.getObject("submitted_at", OffsetDateTime.class));
            }
            String stage = rs.getString("stage_label");
            String title = "核对" + stage + (stage.endsWith("款") ? "" : "款") + " · " + rs.getString("customer_name");
            String status = rs.getBoolean("after_delivery") ? "交付后收款待核对" : switch (rs.getString("trigger_type")) {
                case "BEFORE_START" -> "开工款待核对"; // A preparation event is not a contractual overdue date.
                case "NODE_COMPLETED", "LEGACY_TOPPING", "ON_TOPPING" -> "节点收款待核对";
                case "ON_FINISH" -> "完工收款待核对";
                default -> due.isBefore(today) ? "逾期收款待核对" : "今日到期收款待核对";
            };
            return new TodoItem(DOMAIN, KEY_PREFIX + id, title, status, rs.getLong("remaining_cents"),
                    true, null, originalPath(id, rs.getInt("plan_version")), due.atStartOfDay(BUSINESS_ZONE).toOffsetDateTime());
        }, TenantContextHolder.getTenantId(), post.orgId(), post.orgId(), today, today);
    }
}
