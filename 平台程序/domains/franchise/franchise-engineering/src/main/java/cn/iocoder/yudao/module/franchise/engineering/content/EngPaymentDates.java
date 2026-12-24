package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;

/** One due-date rule for collection views, reminders and dunning. */
public final class EngPaymentDates {
    private EngPaymentDates() {}
    public static boolean beforeStart(String trigger,String key) {
        return "ON_SIGN".equals(trigger) || "BEFORE_START".equals(trigger)
                || trigger==null && ("SIGN_AFTER".equals(key) || "START".equals(key));
    }
    public record FormalDelivery(LocalDate date, int planVersion) {}

    /** Only the frozen agreement and this project's recorded owner acceptance can prove a delivery date. */
    public static FormalDelivery formalDelivery(JdbcTemplate jdbc, long companyId, long projectId,
                                                 long contractId, LocalDate today) {
        return jdbc.query("""
                SELECT d.delivered_at,c.payment_plan_version
                FROM fr_eng_project p
                JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id
                    AND c.customer_id=p.customer_id AND c.status='SIGNED' AND NOT c.deleted
                    AND c.payment_plan_version=p.payment_plan_version
                JOIN fr_eng_closure d ON d.company_id=p.company_id AND d.project_id=p.id
                WHERE p.company_id=? AND p.id=? AND c.id=?
                    AND p.parent_project_id IS NULL AND p.source_type IN ('HANDOVER','MANUAL')
                    AND p.actual_start_at>=c.signed_date
                    AND d.delivered_at>=p.actual_start_at AND d.delivered_at<=?
                    AND d.delivered_by IS NOT NULL AND d.file_asset_id IS NOT NULL
                    AND NULLIF(BTRIM(d.recipient),'') IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=c.company_id
                        AND other.sale_contract_id=c.id AND other.id<>p.id)
                """, rs -> rs.next() ? new FormalDelivery(rs.getObject("delivered_at", LocalDate.class),
                rs.getInt("payment_plan_version")) : null, companyId, projectId, contractId, today);
    }

    public static boolean formalRoof(StageBalance stage) {
        return stage.stageId()!=null && ("LEGACY_TOPPING".equals(stage.trigger()) || "ON_TOPPING".equals(stage.trigger())) && !stage.afterDelivery();
    }

    public static boolean formalWorkEvent(StageBalance stage) {
        return formalRoof(stage) || stage.stageId()!=null && "ON_START".equals(stage.trigger()) && !stage.afterDelivery();
    }

    public static LocalDate formalWorkDate(JdbcTemplate jdbc,long org,long project,Long contract,
            Integer version,String trigger,LocalDate today) {
        if (!"ON_START".equals(trigger)) return formalRoofDate(jdbc,org,project,contract,version,today);
        if (contract==null || version==null) return null;
        return jdbc.query("""
                SELECT p.actual_start_at FROM fr_eng_project p
                JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id AND c.customer_id=p.customer_id
                  AND c.status='SIGNED' AND NOT c.deleted AND c.payment_plan_version=p.payment_plan_version
                WHERE p.company_id=? AND p.id=? AND c.id=? AND c.payment_plan_version=?
                  AND p.parent_project_id IS NULL AND p.source_type IN ('HANDOVER','MANUAL')
                  AND p.actual_start_at BETWEEN c.signed_date AND ?
                  AND NOT EXISTS(SELECT 1 FROM fr_eng_project other WHERE other.company_id=p.company_id AND other.sale_contract_id=c.id
                    AND other.parent_project_id IS NULL AND other.source_type IN ('HANDOVER','MANUAL') AND other.id<>p.id)
                """,rs->rs.next()?rs.getObject(1,LocalDate.class):null,org,project,contract,version,today);
    }

    // A historical plan date cannot prove that this contract's current project actually topped out.
    public static LocalDate formalRoofDate(org.springframework.jdbc.core.JdbcTemplate jdbc,long org,long project,
            Long contract,Integer version,LocalDate today) {
        if(contract==null || version==null) return null;
        return jdbc.query("""
                SELECT MAX(n.completed_at) FROM fr_eng_project p
                JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id AND c.customer_id=p.customer_id
                  AND c.status='SIGNED' AND NOT c.deleted AND c.payment_plan_version=p.payment_plan_version
                JOIN fr_eng_plan_node n ON n.company_id=p.company_id AND n.project_id=p.id AND n.milestone='TOPPING'
                WHERE p.company_id=? AND p.id=? AND c.id=? AND c.payment_plan_version=?
                  AND p.parent_project_id IS NULL AND p.source_type IN ('HANDOVER','MANUAL') AND p.actual_start_at>=c.signed_date
                  AND NOT EXISTS(SELECT 1 FROM fr_eng_project other WHERE other.company_id=p.company_id AND other.sale_contract_id=c.id
                    AND other.parent_project_id IS NULL AND other.source_type IN ('HANDOVER','MANUAL') AND other.id<>p.id)
                HAVING COUNT(*)=1 AND COUNT(*) FILTER(WHERE n.status='DONE' AND n.completed_at BETWEEN p.actual_start_at AND ?)=1
                """,rs->rs.next()?rs.getObject(1,LocalDate.class):null,org,project,contract,version,today);
    }

    public static LocalDate due(StageBalance stage,List<FrEngPlanNodeDO> nodes,FormalDelivery delivery) {
        if (!stage.afterDelivery()) {
            return ordinaryDue(stage.trigger(), stage.stage(), stage.nodeIndex(), stage.dueDate(), nodes, false);
        }
        return stage.stageId() == null ? null : deliveryDue(stage.trigger(),stage.dueDate(),stage.planVersion(),delivery);
    }

    private static LocalDate deliveryDue(String trigger, LocalDate promisedDate, Integer planVersion, FormalDelivery delivery) {
        if (delivery == null || !Objects.equals(planVersion, delivery.planVersion())) return null;
        // A fixed date on a delivery term never makes the balance due before actual delivery.
        if ("ON_FINISH".equals(trigger)) return delivery.date();
        if (("DATE".equals(trigger) || "MANUAL".equals(trigger)) && promisedDate != null) {
            return promisedDate.isAfter(delivery.date()) ? promisedDate : delivery.date();
        }
        return null;
    }

    public static boolean futureFixedDate(StageBalance stage,LocalDate today) {
        return !stage.afterDelivery() && ("DATE".equals(stage.trigger()) || "MANUAL".equals(stage.trigger()))
                && stage.dueDate()!=null && stage.dueDate().isAfter(today);
    }

    public static boolean deliveryTermNotDue(StageBalance stage, LocalDate due, LocalDate today) {
        return stage.afterDelivery() && (due == null || due.isAfter(today));
    }

    static LocalDate dueForSales(Term term, List<FrEngPlanNodeDO> nodes, FormalDelivery delivery) {
        return term.afterDelivery() ? deliveryDue(term.trigger(),term.dueDate(),term.planVersion(),delivery)
                : ordinaryDue(term.trigger(), term.stage(), term.nodeIndex(), null, nodes, true);
    }

    private static LocalDate ordinaryDue(String trigger, String stage, Integer nodeIndex, LocalDate dueDate,
                                         List<FrEngPlanNodeDO> nodes, boolean actualLegacyCompletion) {
        String resolvedTrigger = trigger != null ? trigger : switch(stage) {
            case "SIGN_AFTER","START" -> "BEFORE_START";
            case "BASE_DONE" -> "LEGACY_BASE_DONE";
            case "CAP_DONE","TOPPING" -> "LEGACY_TOPPING";
            default -> "MANUAL";
        };
        return switch(resolvedTrigger) {
            case "ON_SIGN","DATE","MANUAL" -> dueDate;
            case "BEFORE_START" -> nodes.stream().filter(n->"START".equals(n.getMilestone())).map(FrEngPlanNodeDO::getStartDate).filter(Objects::nonNull).findFirst().orElse(null);
            case "NODE_COMPLETED" -> nodes.stream().filter(n->Objects.equals(n.getNodeIndex(),nodeIndex) && "DONE".equals(n.getStatus())).map(FrEngPlanNodeDO::getCompletedAt).filter(Objects::nonNull).findFirst().orElse(null);
            case "ON_FINISH" -> !nodes.isEmpty() && nodes.stream().allMatch(n->"DONE".equals(n.getStatus()) && n.getCompletedAt()!=null)
                    ? nodes.stream().map(FrEngPlanNodeDO::getCompletedAt).max(LocalDate::compareTo).orElse(null) : null;
            // An old capping term names only a milestone type, not a node id. One
            // completed original is evidence; picking any of two candidates is not.
            case "LEGACY_TOPPING" -> {
                var roofs=nodes.stream().filter(n->"TOPPING".equals(n.getMilestone())).toList();
                yield roofs.size()==1 && "DONE".equals(roofs.get(0).getStatus()) ? roofs.get(0).getCompletedAt() : null;
            }
            case "LEGACY_BASE_DONE" -> nodes.stream()
                    .filter(n -> "DONE".equals(n.getStatus()) && !"TOPPING".equals(n.getMilestone()) && !"START".equals(n.getMilestone()))
                    .map(actualLegacyCompletion ? FrEngPlanNodeDO::getCompletedAt : FrEngPlanNodeDO::getEndDate)
                    .filter(Objects::nonNull).findFirst().orElse(null);
            default -> null;
        };
    }
    // Also controls the existing arrival-evidence form: physical completion and eligibility to remind are different.
    public static boolean waitingForWork(StageBalance stage,List<FrEngPlanNodeDO> nodes) {
        String t=stage.trigger();
        return ("ON_START".equals(t) || "ON_TOPPING".equals(t) || "NODE_COMPLETED".equals(t) || "ON_FINISH".equals(t) || "LEGACY_TOPPING".equals(t)
                || t==null && ("CAP_DONE".equals(stage.stage()) || "TOPPING".equals(stage.stage())))
                && ordinaryDue(t,stage.stage(),stage.nodeIndex(),stage.dueDate(),nodes,false)==null;
    }
}
