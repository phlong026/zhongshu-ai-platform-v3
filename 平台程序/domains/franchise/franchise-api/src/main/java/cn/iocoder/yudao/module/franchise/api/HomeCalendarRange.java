package cn.iocoder.yudao.module.franchise.api;

import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;

/** Shanghai natural period, including the anchor day but no future days. */
public record HomeCalendarRange(String range, LocalDate startDate, LocalDate endDateExclusive, LocalDate asOf) {
    public static LocalDate today() {
        return LocalDate.now(ZoneId.of("Asia/Shanghai"));
    }

    public static HomeCalendarRange at(String range, String anchor, LocalDate today) {
        if (anchor == null || !anchor.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            throw new IllegalArgumentException("统计日期无效");
        }
        LocalDate asOf;
        try {
            asOf = LocalDate.parse(anchor);
        } catch (DateTimeException ex) {
            throw new IllegalArgumentException("统计日期无效", ex);
        }
        if (asOf.getYear() < 1 || asOf.isAfter(today)) {
            throw new IllegalArgumentException("统计日期无效");
        }
        LocalDate start = switch (range == null ? "" : range) {
            case "day" -> asOf;
            case "week" -> asOf.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            case "month" -> asOf.withDayOfMonth(1);
            case "year" -> asOf.withDayOfYear(1);
            default -> throw new IllegalArgumentException("统计期间无效");
        };
        return new HomeCalendarRange(range, start, asOf.plusDays(1), asOf);
    }
}
