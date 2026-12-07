package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.StageBalance;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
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
    public static LocalDate due(StageBalance stage,List<FrEngPlanNodeDO> nodes) {
        return due(stage.trigger(), stage.stage(), stage.nodeIndex(), stage.dueDate(), nodes, false);
    }

    static LocalDate dueForSales(Term term, List<FrEngPlanNodeDO> nodes) {
        return due(term.trigger(), term.stage(), term.nodeIndex(), null, nodes, true);
    }

    private static LocalDate due(String trigger, String stage, Integer nodeIndex, LocalDate dueDate,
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
            // Keep the legacy milestone mapping. Sales today's tasks require a recorded completion date.
            case "LEGACY_BASE_DONE", "LEGACY_TOPPING" -> nodes.stream()
                    .filter(n -> "DONE".equals(n.getStatus()) && ("LEGACY_TOPPING".equals(resolvedTrigger)
                            ? "TOPPING".equals(n.getMilestone())
                            : !"TOPPING".equals(n.getMilestone()) && !"START".equals(n.getMilestone())))
                    .map(actualLegacyCompletion ? FrEngPlanNodeDO::getCompletedAt : FrEngPlanNodeDO::getEndDate)
                    .filter(Objects::nonNull).findFirst().orElse(null);
            default -> null;
        };
    }
    public static boolean waitingForWork(StageBalance stage,List<FrEngPlanNodeDO> nodes) {
        String t=stage.trigger();
        return ("NODE_COMPLETED".equals(t) || "ON_FINISH".equals(t) || "LEGACY_TOPPING".equals(t)
                || t==null && ("CAP_DONE".equals(stage.stage()) || "TOPPING".equals(stage.stage()))) && due(stage,nodes)==null;
    }
}
