package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkReportEngineTest {

    private static PostSnapshot post(String role, String orgType) {
        return new PostSnapshot(1L, 10L, 100L, orgType, role, null, false, Set.of());
    }

    @Test
    void periodResolverHandlesShanghaiRangesIsoYearBoundaryAndRejectsFutureOrInvalid() {
        LocalDate today = LocalDate.of(2026, 3, 2);
        var daily = WorkReportPeriod.resolve("DAILY", "2026-03-01", today);
        assertThat(daily.startDate()).isEqualTo("2026-03-01");
        assertThat(daily.endDateExclusive()).isEqualTo("2026-03-02");
        assertThat(daily.previous().periodKey()).isEqualTo("2026-02-28");

        var newYearWeek = WorkReportPeriod.resolve("WEEKLY", "2026-W01", today);
        assertThat(newYearWeek.startDate()).isEqualTo("2025-12-29");
        assertThat(newYearWeek.endDateExclusive()).isEqualTo("2026-01-05");
        assertThat(newYearWeek.previous().periodKey()).isEqualTo("2025-W52");

        var leapMonth = WorkReportPeriod.resolve("MONTHLY", "2024-02", today);
        assertThat(leapMonth.startDate()).isEqualTo("2024-02-01");
        assertThat(leapMonth.endDateExclusive()).isEqualTo("2024-03-01");
        assertThat(leapMonth.asOf()).isEqualTo("2024-02-29");
        assertThat(leapMonth.previous().periodKey()).isEqualTo("2024-01");

        var partialMonth = WorkReportPeriod.resolve("MONTHLY", "2026-03", today);
        assertThat(partialMonth.asOf()).isEqualTo(today);

        assertThatThrownBy(() -> WorkReportPeriod.resolve("DAILY", "2026-03-03", today))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> WorkReportPeriod.resolve("WEEKLY", "2026-W54", today))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> WorkReportPeriod.resolve("MONTHLY", "2026-13", today))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> WorkReportPeriod.resolve("QUARTER", "2026-Q1", today))
                .isInstanceOf(ServiceException.class);
    }

    @Test
    void roleMatrixEnforcesLineAndOverviewIsolation() {
        assertThat(WorkReportEngine.canReadLine(post("sales", "store"), "BIZ")).isTrue();
        assertThat(WorkReportEngine.isPersonalOnly(post("sales", "store"), "BIZ")).isTrue();
        assertThat(WorkReportEngine.canReadLine(post("sales", "store"), "ENG")).isFalse();
        assertThat(WorkReportEngine.canReadLine(post("sales", "store"), "FIN")).isFalse();
        assertThat(WorkReportEngine.canReadOverview(post("sales", "store"))).isFalse();

        assertThat(WorkReportEngine.isPersonalOnly(post("sales-lead", "store"), "BIZ")).isTrue();
        var storeLead = new PostSnapshot(1L, 10L, 100L, "store", "sales-lead", null, true, Set.of());
        assertThat(WorkReportEngine.isPersonalOnly(storeLead, "BIZ")).isFalse();

        assertThat(WorkReportEngine.canReadLine(post("engineer", "store"), "ENG")).isTrue();
        assertThat(WorkReportEngine.isPersonalOnly(post("engineer", "store"), "ENG")).isTrue();
        assertThat(WorkReportEngine.canReadLine(post("engineer", "store"), "FIN")).isFalse();

        assertThat(WorkReportEngine.canReadLine(post("finance-lead", "store"), "FIN")).isTrue();
        assertThat(WorkReportEngine.isLineLead(post("finance-lead", "store"), "FIN")).isTrue();
        assertThat(WorkReportEngine.canReadOverview(post("finance-lead", "store"))).isFalse();

        assertThat(WorkReportEngine.canReadOverview(post("boss", "store"))).isTrue();
        assertThat(WorkReportEngine.canReadOverview(post("owner", "store"))).isTrue();
        assertThat(WorkReportEngine.canReadOverview(post("boss", "headquarters"))).isFalse();
        assertThat(WorkReportEngine.canReadLine(post("boss", "headquarters"), "BIZ")).isFalse();
    }

    @Test
    void healthLightsAndTemplateSummariesNeverTurnNullIntoZeroOrMentionAi() {
        assertThat(WorkReportEngine.healthBiz(null, false)).isEqualTo("UNKNOWN");
        assertThat(WorkReportEngine.healthBiz(0L, true)).isEqualTo("UNKNOWN");
        assertThat(WorkReportEngine.healthBiz(0L, false)).isEqualTo("GREEN");
        assertThat(WorkReportEngine.healthBiz(2L, false)).isEqualTo("AMBER");
        assertThat(WorkReportEngine.healthBiz(3L, false)).isEqualTo("RED");

        assertThat(WorkReportEngine.healthEng(null, 0L, 0L, 0L)).isEqualTo("UNKNOWN");
        assertThat(WorkReportEngine.healthEng(0L, 0L, 0L, 0L)).isEqualTo("GREEN");
        assertThat(WorkReportEngine.healthEng(1L, 2L, 0L, 0L)).isEqualTo("AMBER");
        assertThat(WorkReportEngine.healthEng(0L, 0L, 0L, 1L)).isEqualTo("AMBER");
        assertThat(WorkReportEngine.healthEng(1L, 4L, 0L, 0L)).isEqualTo("RED");
        assertThat(WorkReportEngine.healthEng(0L, 0L, 1L, 0L)).isEqualTo("RED");

        assertThat(WorkReportEngine.healthFin(null, 0L, 0L, 0L)).isEqualTo("UNKNOWN");
        assertThat(WorkReportEngine.healthFin(0L, 0L, 0L, 0L)).isEqualTo("GREEN");
        assertThat(WorkReportEngine.healthFin(0L, 1L, 0L, 0L)).isEqualTo("AMBER");
        assertThat(WorkReportEngine.healthFin(1L, 0L, 0L, 0L)).isEqualTo("RED");

        assertThat(WorkReportEngine.formatMoney(null)).isEqualTo("待核实");
        assertThat(WorkReportEngine.formatMoney(36800000L)).isEqualTo("36.8万元");
        assertThat(WorkReportEngine.formatMoney(-125050L)).isEqualTo("-1250.5元");
        assertThat(WorkReportEngine.formatMoney(1234567890001L)).isEqualTo("1234567.89万元");

        String bizNull = WorkReportEngine.summarizeBiz("DAILY", null, null, null, null, null, null, null, null, "");
        assertThat(bizNull).contains("待核实").doesNotContain("null", "NaN", "undefined", "AI", "补录");

        String finText = WorkReportEngine.summarizeFin("MONTHLY", 50000000L, 12000000L, 38000000L, 2L, 8500000L, 1L, 3L);
        assertThat(finText).contains("50万元", "12万元", "38万元", "逾期待收 8.5万元（2 笔）", "待报销 1 笔", "待补归属流水 3 笔")
                .doesNotContain("AI", "补录");

        assertThat(WorkReportEngine.formatCountDelta(5L, 3L)).isEqualTo("↑2");
        assertThat(WorkReportEngine.formatCountDelta(2L, 4L)).isEqualTo("↓2");
        assertThat(WorkReportEngine.formatCountDelta(3L, 3L)).isEqualTo("持平");
        assertThat(WorkReportEngine.formatMoneyDelta(150L, 100L)).isEqualTo("↑50%");
        assertThat(WorkReportEngine.formatMoneyDelta(150L, 0L)).isEqualTo("");
        assertThat(WorkReportEngine.formatMoneyDelta(null, 100L)).isEqualTo("");
    }
}
