package cn.iocoder.yudao.module.franchise.performance.report;

import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.temporal.IsoFields;
import java.time.temporal.TemporalAdjusters;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.PERF_PERIOD_INVALID;

/**
 * 工作报告周期解析器（北京时间 Asia/Shanghai 自然日 / ISO 自然周 / 自然月）。
 * 区间一律采用左闭右开 [startDate, endDateExclusive)。
 */
public record WorkReportPeriod(
        String reportType,
        String periodKey,
        LocalDate startDate,
        LocalDate endDateExclusive,
        LocalDate asOf
) {
    public static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");

    private static final Pattern DAY_PATTERN = Pattern.compile("^(\\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$");
    private static final Pattern WEEK_PATTERN = Pattern.compile("^(\\d{4})-W(0[1-9]|[1-4]\\d|5[0-3])$");
    private static final Pattern MONTH_PATTERN = Pattern.compile("^(\\d{4})-(0[1-9]|1[0-2])$");

    public static LocalDate today() {
        return now().toLocalDate();
    }

    public static LocalDateTime now() {
        return LocalDateTime.now(SHANGHAI);
    }

    public boolean monthlyDigestDue(LocalDateTime shanghaiNow) {
        // Finance closes the prior month's three-line report on day 3 at 09:00.
        return "MONTHLY".equals(reportType) && !shanghaiNow.isBefore(endDateExclusive.plusDays(2).atTime(9, 0));
    }

    public static String validType(String reportType) {
        if ("DAILY".equals(reportType) || "WEEKLY".equals(reportType) || "MONTHLY".equals(reportType)) {
            return reportType;
        }
        throw exception(PERF_PERIOD_INVALID, "reportType 须为 DAILY / WEEKLY / MONTHLY");
    }

    public static String currentKey(String reportType, LocalDate today) {
        return switch (validType(reportType)) {
            case "DAILY" -> today.toString();
            case "WEEKLY" -> weekKeyOf(today);
            case "MONTHLY" -> YearMonth.from(today).toString();
            default -> throw exception(PERF_PERIOD_INVALID, "reportType 无效");
        };
    }

    public static String weekKeyOf(LocalDate date) {
        int isoYear = date.get(IsoFields.WEEK_BASED_YEAR);
        int isoWeek = date.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR);
        return String.format("%04d-W%02d", isoYear, isoWeek);
    }

    public static WorkReportPeriod resolve(String reportType, String periodKey, LocalDate today) {
        String type = validType(reportType);
        String key = (periodKey == null || periodKey.isBlank()) ? currentKey(type, today) : periodKey.trim();
        return switch (type) {
            case "DAILY" -> parseDaily(key, today);
            case "WEEKLY" -> parseWeekly(key, today);
            case "MONTHLY" -> parseMonthly(key, today);
            default -> throw exception(PERF_PERIOD_INVALID, "reportType 无效");
        };
    }

    public static WorkReportPeriod parseAllowHistorical(String reportType, String periodKey, LocalDate today) {
        return resolve(reportType, periodKey, today);
    }

    /** 上一个同长度自然周期，用于环比计算。 */
    public WorkReportPeriod previous() {
        return switch (reportType) {
            case "DAILY" -> {
                LocalDate prev = startDate.minusDays(1);
                yield new WorkReportPeriod("DAILY", prev.toString(), prev, prev.plusDays(1), prev);
            }
            case "WEEKLY" -> {
                LocalDate prevStart = startDate.minusWeeks(1);
                LocalDate prevEnd = startDate;
                yield new WorkReportPeriod("WEEKLY", weekKeyOf(prevStart), prevStart, prevEnd, prevEnd.minusDays(1));
            }
            case "MONTHLY" -> {
                YearMonth prevYm = YearMonth.from(startDate).minusMonths(1);
                LocalDate prevStart = prevYm.atDay(1);
                LocalDate prevEnd = prevYm.plusMonths(1).atDay(1);
                yield new WorkReportPeriod("MONTHLY", prevYm.toString(), prevStart, prevEnd, prevEnd.minusDays(1));
            }
            default -> throw exception(PERF_PERIOD_INVALID, "reportType 无效");
        };
    }

    public String word() {
        return switch (reportType) {
            case "DAILY" -> "日";
            case "WEEKLY" -> "周";
            case "MONTHLY" -> "月";
            default -> "期";
        };
    }

    public String summaryTag() {
        return switch (reportType) {
            case "DAILY" -> "摘要";
            case "WEEKLY" -> "周评";
            case "MONTHLY" -> "月评";
            default -> "摘要";
        };
    }

    private static WorkReportPeriod parseDaily(String key, LocalDate today) {
        if (!DAY_PATTERN.matcher(key).matches()) {
            throw exception(PERF_PERIOD_INVALID, "日报 periodKey 须为 YYYY-MM-DD");
        }
        LocalDate day;
        try {
            day = LocalDate.parse(key);
        } catch (DateTimeException ex) {
            throw exception(PERF_PERIOD_INVALID, "日报日期无效");
        }
        if (day.isAfter(today)) {
            throw exception(PERF_PERIOD_INVALID, "不能查询未来日期的报告");
        }
        return new WorkReportPeriod("DAILY", day.toString(), day, day.plusDays(1), day);
    }

    private static WorkReportPeriod parseWeekly(String key, LocalDate today) {
        Matcher m = WEEK_PATTERN.matcher(key);
        if (!m.matches()) {
            throw exception(PERF_PERIOD_INVALID, "周报 periodKey 须为 YYYY-Www");
        }
        int isoYear = Integer.parseInt(m.group(1));
        int isoWeek = Integer.parseInt(m.group(2));
        LocalDate start;
        try {
            LocalDate thursdayOfFirstWeek = LocalDate.of(isoYear, 1, 4)
                    .with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
                    .plusWeeks(isoWeek - 1L);
            if (thursdayOfFirstWeek.get(IsoFields.WEEK_BASED_YEAR) != isoYear
                    || thursdayOfFirstWeek.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR) != isoWeek) {
                throw exception(PERF_PERIOD_INVALID, "周报周次超出当年范围");
            }
            start = thursdayOfFirstWeek;
        } catch (DateTimeException ex) {
            throw exception(PERF_PERIOD_INVALID, "周报周次无效");
        }
        if (start.isAfter(today)) {
            throw exception(PERF_PERIOD_INVALID, "不能查询未来周的报告");
        }
        LocalDate endExcl = start.plusWeeks(1);
        LocalDate weekEnd = endExcl.minusDays(1);
        LocalDate asOf = weekEnd.isAfter(today) ? today : weekEnd;
        return new WorkReportPeriod("WEEKLY", String.format("%04d-W%02d", isoYear, isoWeek), start, endExcl, asOf);
    }

    private static WorkReportPeriod parseMonthly(String key, LocalDate today) {
        if (!MONTH_PATTERN.matcher(key).matches()) {
            throw exception(PERF_PERIOD_INVALID, "月报 periodKey 须为 YYYY-MM");
        }
        YearMonth ym = YearMonth.parse(key);
        if (ym.isAfter(YearMonth.from(today))) {
            throw exception(PERF_PERIOD_INVALID, "不能查询未来月份的报告");
        }
        LocalDate start = ym.atDay(1);
        LocalDate endExcl = ym.plusMonths(1).atDay(1);
        LocalDate monthEnd = endExcl.minusDays(1);
        LocalDate asOf = monthEnd.isAfter(today) ? today : monthEnd;
        return new WorkReportPeriod("MONTHLY", ym.toString(), start, endExcl, asOf);
    }
}
