package cn.iocoder.yudao.module.franchise.performance.report;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 工作报告纯函数规则引擎（Phase 1：零 AI、零补录说明、null 绝不误转为 0）。
 * 覆盖：角色矩阵、健康灯判定、确定性规则模板摘要、分精度金额与环比格式化、快照签名。
 */
public final class WorkReportEngine {

    public static final String LINE_BIZ = "BIZ";
    public static final String LINE_ENG = "ENG";
    public static final String LINE_FIN = "FIN";

    public static final String HEALTH_GREEN = "GREEN";
    public static final String HEALTH_AMBER = "AMBER";
    public static final String HEALTH_RED = "RED";
    public static final String HEALTH_UNKNOWN = "UNKNOWN";

    public static final String SUMMARY_SOURCE_TEMPLATE = "TEMPLATE";

    public static final List<String> LINES = List.of(LINE_BIZ, LINE_ENG, LINE_FIN);

    private static final Map<String, Set<String>> ALLOWED_ROLES = Map.of(
            LINE_BIZ, Set.of(FranchiseRoles.SALES, FranchiseRoles.SALES_LEAD, FranchiseRoles.BOSS, FranchiseRoles.OWNER),
            LINE_ENG, Set.of(FranchiseRoles.ENGINEER, FranchiseRoles.PROJECT_MANAGER, FranchiseRoles.BOSS, FranchiseRoles.OWNER),
            LINE_FIN, Set.of(FranchiseRoles.FINANCE, FranchiseRoles.FINANCE_LEAD, FranchiseRoles.BOSS, FranchiseRoles.OWNER)
    );

    private WorkReportEngine() {
    }

    public static boolean validLine(String line) {
        return line != null && ALLOWED_ROLES.containsKey(line);
    }

    public static boolean canReadLine(PostSnapshot post, String line) {
        return post != null && FranchiseRoles.atStore(post) && validLine(line)
                && ALLOWED_ROLES.get(line).contains(post.roleCode());
    }

    public static boolean canReadOverview(PostSnapshot post) {
        return post != null && FranchiseRoles.atStore(post) && FranchiseRoles.isBoss(post);
    }

    /** 项目、个人及分组主管按当前岗位实时计算，历史链接也不得绕过范围限制。 */
    public static boolean isPersonalOnly(PostSnapshot post, String line) {
        if (post == null) return false;
        return isScopedRole(post.roleCode(), post.teamId(), post.lead(), line);
    }

    static boolean isScopedRole(String role, Long teamId, boolean lead, String line) {
        return switch (line) {
            case LINE_BIZ -> FranchiseRoles.SALES.equals(role)
                    || (FranchiseRoles.SALES_LEAD.equals(role) && (!lead || teamId != null));
            case LINE_ENG -> FranchiseRoles.ENGINEER.equals(role) || FranchiseRoles.PROJECT_MANAGER.equals(role);
            default -> false;
        };
    }

    public static boolean isLineLead(PostSnapshot post, String line) {
        if (post == null) return false;
        return switch (line) {
            case LINE_BIZ -> FranchiseRoles.SALES_LEAD.equals(post.roleCode());
            case LINE_ENG -> FranchiseRoles.PROJECT_MANAGER.equals(post.roleCode());
            case LINE_FIN -> FranchiseRoles.FINANCE_LEAD.equals(post.roleCode());
            default -> false;
        };
    }

    public static String leadRoleForLine(String line) {
        return switch (line) {
            case LINE_BIZ -> FranchiseRoles.SALES_LEAD;
            case LINE_ENG -> FranchiseRoles.PROJECT_MANAGER;
            case LINE_FIN -> FranchiseRoles.FINANCE_LEAD;
            default -> "";
        };
    }

    public static String lineTitle(String line) {
        return switch (line) {
            case LINE_BIZ -> "业务工作报告";
            case LINE_ENG -> "工程工作报告";
            case LINE_FIN -> "财务工作报告";
            default -> "工作报告";
        };
    }

    public static String lineDailyAt(String line) {
        return switch (line) {
            case LINE_BIZ -> "18:00";
            case LINE_ENG -> "18:30";
            case LINE_FIN -> "19:00";
            default -> "19:00";
        };
    }

    // ===================== 健康灯判定（PRD §2.2） =====================

    public static String healthBiz(Long overdueCount, boolean missingCoreMetric) {
        if (overdueCount == null || missingCoreMetric) return HEALTH_UNKNOWN;
        if (overdueCount >= 3) return HEALTH_RED;
        if (overdueCount >= 1) return HEALTH_AMBER;
        return HEALTH_GREEN;
    }

    public static String healthEng(Long overdueNodes, Long maxOverdueDays, Long rectifications, Long materials) {
        if (overdueNodes == null) return HEALTH_UNKNOWN;
        if ((maxOverdueDays != null && maxOverdueDays > 3) || (rectifications != null && rectifications > 0)) {
            return HEALTH_RED;
        }
        if (overdueNodes >= 1 || (materials != null && materials > 0)) {
            return HEALTH_AMBER;
        }
        return HEALTH_GREEN;
    }

    public static String healthFin(Long overdueDueCount, Long reimbursements, Long incomplete, Long unassigned) {
        if (overdueDueCount == null) return HEALTH_UNKNOWN;
        if (overdueDueCount > 0) return HEALTH_RED;
        if ((reimbursements != null && reimbursements > 0)
                || (incomplete != null && incomplete > 0)
                || (unassigned != null && unassigned > 0)) {
            return HEALTH_AMBER;
        }
        return HEALTH_GREEN;
    }

    // ===================== 金额与环比格式化（分精度不丢尾数） =====================

    public static String formatMoney(Long cents) {
        if (cents == null) return "待核实";
        long abs = Math.abs(cents);
        String sign = cents < 0 ? "-" : "";
        BigDecimal yuan = BigDecimal.valueOf(abs).divide(BigDecimal.valueOf(100), 2, RoundingMode.HALF_UP);
        if (abs >= 1_000_000L) {
            BigDecimal wan = yuan.divide(BigDecimal.valueOf(10_000), 2, RoundingMode.HALF_UP).stripTrailingZeros();
            return sign + wan.toPlainString() + "万元";
        }
        return sign + yuan.stripTrailingZeros().toPlainString() + "元";
    }

    public static String formatCountDelta(Long current, Long previous) {
        if (current == null || previous == null) return "";
        long diff = current - previous;
        if (diff == 0) return "持平";
        return (diff > 0 ? "↑" : "↓") + Math.abs(diff);
    }

    public static String formatMoneyDelta(Long currentCents, Long previousCents) {
        if (currentCents == null || previousCents == null || previousCents == 0L) return "";
        long diff = currentCents - previousCents;
        if (diff == 0) return "持平";
        BigDecimal pct = BigDecimal.valueOf(Math.abs(diff))
                .multiply(BigDecimal.valueOf(100))
                .divide(BigDecimal.valueOf(Math.abs(previousCents)), 1, RoundingMode.HALF_UP)
                .stripTrailingZeros();
        return (diff > 0 ? "↑" : "↓") + pct.toPlainString() + "%";
    }

    // ===================== 规则模板摘要（Phase 1 固定 TEMPLATE，零 AI） =====================

    public static String summarizeBiz(String reportType, Long newCustomers, Long visits,
                                      Long signedCount, Long signedCents, Long customerNetCents,
                                      Long overdueCount, Long publications, Long signedCustomers,
                                      String signedDeltaText) {
        String word = "DAILY".equals(reportType) ? "日" : "WEEKLY".equals(reportType) ? "周" : "月";
        String signedDesc = (signedCount == null || signedCents == null)
                ? "签约待核实"
                : "签约 " + signedCount + " 单（" + formatMoney(signedCents) + "）";
        String netDesc = customerNetCents == null ? "净回款待核实" : "净回款 " + formatMoney(customerNetCents);
        String newDesc = newCustomers == null ? "新增客户待核实" : "新增 " + newCustomers + " 人";
        String overdueDesc = overdueCount == null
                ? "逾期跟进待核实。"
                : (overdueCount > 0 ? "逾期跟进 " + overdueCount + " 人需重点回访。" : "当前无逾期跟进客户。");
        if ("DAILY".equals(reportType)) {
            String visitDesc = visits == null ? "接待待核实" : "接待 " + visits + " 人";
            return "本" + word + newDesc + "、" + visitDesc + "、" + signedDesc + "，" + netDesc + "；" + overdueDesc;
        }
        String deltaPart = (signedDeltaText == null || signedDeltaText.isBlank()) ? "" : "，较上期" + signedDeltaText;
        String pubPart = publications == null
                ? "发布内容待核实"
                : "发布内容 " + publications + " 条" + (signedCustomers == null ? "" : "（关联签约 " + signedCustomers + " 单）");
        return "本" + word + signedDesc + deltaPart + "，" + netDesc + "，" + newDesc + "，" + pubPart + "；" + overdueDesc;
    }

    public static String summarizeEng(String reportType, Long building, Long preparing,
                                      Long completedNodes, Long onTimeNodes,
                                      Long overdueNodes, Long maxOverdueDays, Long materials) {
        String word = "DAILY".equals(reportType) ? "日" : "WEEKLY".equals(reportType) ? "周" : "月";
        String bDesc = building == null ? "在建待核实" : "在建 " + building + " 个";
        String pDesc = preparing == null ? "待开工待核实" : "待开工 " + preparing + " 个";
        String nodeDesc = completedNodes == null
                ? "完成节点待核实"
                : "完成节点 " + completedNodes + " 项" + (onTimeNodes == null ? "" : "（按期 " + onTimeNodes + " 项）");
        String overdueDesc;
        if (overdueNodes == null) {
            overdueDesc = "逾期节点待核实";
        } else if (overdueNodes > 0) {
            overdueDesc = "逾期节点 " + overdueNodes + " 个"
                    + (maxOverdueDays != null && maxOverdueDays > 0 ? "（最长 " + maxOverdueDays + " 天）" : "");
        } else {
            overdueDesc = "当前无逾期节点";
        }
        String matDesc = materials == null ? "待到货材料待核实。" : "待到货材料 " + materials + " 单。";
        return bDesc + "、" + pDesc + "，本" + word + nodeDesc + "；" + overdueDesc + "，" + matDesc;
    }

    public static String summarizeFin(String reportType, Long receivedCents, Long paidCents, Long netCents,
                                      Long overdueDueCount, Long overdueDueCents,
                                      Long reimbursements, Long unassigned) {
        String word = "DAILY".equals(reportType) ? "日" : "WEEKLY".equals(reportType) ? "周" : "月";
        String recDesc = receivedCents == null ? "已收款待核实" : "已收款 " + formatMoney(receivedCents);
        String paidDesc = paidCents == null ? "已付款待核实" : "已付款 " + formatMoney(paidCents);
        String netDesc = netCents == null ? "收支净额待核实" : "收支净额 " + formatMoney(netCents);
        String dueDesc;
        if (overdueDueCount == null) {
            dueDesc = "逾期待收待核实";
        } else if (overdueDueCount > 0) {
            dueDesc = "逾期待收 " + (overdueDueCents == null ? "待核实" : formatMoney(overdueDueCents))
                    + "（" + overdueDueCount + " 笔）";
        } else {
            dueDesc = "当前无逾期待收款";
        }
        String reimbDesc = reimbursements == null ? "待报销待核实" : "待报销 " + reimbursements + " 笔";
        String unassDesc = unassigned == null ? "待补归属流水待核实。" : "待补归属流水 " + unassigned + " 笔。";
        return "本" + word + recDesc + "、" + paidDesc + "、" + netDesc + "；" + dueDesc + "，" + reimbDesc + "，" + unassDesc;
    }

    public static String signature(String canonicalJson) {
        return DigestUtil.sha256Hex(canonicalJson == null ? "" : canonicalJson);
    }
}
