package cn.iocoder.yudao.module.franchise.performance.content;

import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.PERF_INPUT_INVALID;

/** A closed-open range through the chosen Shanghai day. Detail requests pin the homepage's day. */
public record BusinessHomePeriod(String range, LocalDate startDate, LocalDate endDateExclusive, LocalDate asOf) {
    static LocalDate today() {
        return LocalDate.now(ZoneId.of("Asia/Shanghai"));
    }

    public static BusinessHomePeriod current(String range) {
        LocalDate today = today();
        return at(range, today.toString(), today);
    }

    public static BusinessHomePeriod anchored(String range, String anchor) {
        return at(range, anchor, today());
    }

    static BusinessHomePeriod at(String range, String anchor, LocalDate today) {
        if (anchor == null || !anchor.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            throw exception(PERF_INPUT_INVALID, "统计日期无效");
        }
        LocalDate asOf;
        try {
            asOf = LocalDate.parse(anchor);
        } catch (DateTimeException ex) {
            throw exception(PERF_INPUT_INVALID, "统计日期无效");
        }
        if (asOf.getYear() < 1 || asOf.isAfter(today)) {
            throw exception(PERF_INPUT_INVALID, "统计日期无效");
        }
        LocalDate start = switch (range == null ? "" : range) {
            case "day" -> asOf;
            case "week" -> asOf.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            case "month" -> asOf.withDayOfMonth(1);
            case "year" -> asOf.withDayOfYear(1);
            default -> throw exception(PERF_INPUT_INVALID, "统计期间无效");
        };
        return new BusinessHomePeriod(range, start, asOf.plusDays(1), asOf);
    }
}
