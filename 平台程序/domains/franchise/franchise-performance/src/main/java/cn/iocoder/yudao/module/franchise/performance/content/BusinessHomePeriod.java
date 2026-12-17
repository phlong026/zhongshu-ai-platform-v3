package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.api.HomeCalendarRange;

import java.time.LocalDate;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.PERF_INPUT_INVALID;

/** A closed-open range through the chosen Shanghai day. Detail requests pin the homepage's day. */
public record BusinessHomePeriod(String range, LocalDate startDate, LocalDate endDateExclusive, LocalDate asOf) {
    static LocalDate today() {
        return HomeCalendarRange.today();
    }

    public static BusinessHomePeriod current(String range) {
        LocalDate today = today();
        return at(range, today.toString(), today);
    }

    public static BusinessHomePeriod anchored(String range, String anchor) {
        return at(range, anchor, today());
    }

    static BusinessHomePeriod at(String range, String anchor, LocalDate today) {
        try {
            var window = HomeCalendarRange.at(range, anchor, today);
            return new BusinessHomePeriod(window.range(), window.startDate(), window.endDateExclusive(), window.asOf());
        } catch (IllegalArgumentException ex) {
            throw exception(PERF_INPUT_INVALID, ex.getMessage());
        }
    }
}
