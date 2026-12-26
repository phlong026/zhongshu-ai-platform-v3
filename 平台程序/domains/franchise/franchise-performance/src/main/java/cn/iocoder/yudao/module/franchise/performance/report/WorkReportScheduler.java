package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.sql.SQLException;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

import static cn.iocoder.yudao.module.franchise.performance.report.WorkReportEngine.*;

/**
 * 三线工作报告定时调度任务（BE-08，全部按北京时间 Asia/Shanghai 触发）。
 * 可通过 zhongshu.work-reports.scheduler.enabled=false 在本地/测试环境关闭。
 */
@Component
@ConditionalOnProperty(prefix = "zhongshu.work-reports.scheduler", name = "enabled", havingValue = "true", matchIfMissing = true)
public class WorkReportScheduler {

    private static final Logger log = LoggerFactory.getLogger(WorkReportScheduler.class);

    private final WorkReportSnapshotService reports;

    public WorkReportScheduler(WorkReportSnapshotService reports) {
        this.reports = reports;
    }

    @Scheduled(cron = "0 0 18 * * *", zone = "Asia/Shanghai")
    public void generateBizDaily() {
        runForAllStores(LINE_BIZ, "DAILY", WorkReportPeriod.today().toString());
    }

    @Scheduled(cron = "0 30 18 * * *", zone = "Asia/Shanghai")
    public void generateEngDaily() {
        runForAllStores(LINE_ENG, "DAILY", WorkReportPeriod.today().toString());
    }

    @Scheduled(cron = "0 0 19 * * *", zone = "Asia/Shanghai")
    public void generateFinDaily() {
        runForAllStores(LINE_FIN, "DAILY", WorkReportPeriod.today().toString());
    }

    @Scheduled(cron = "0 5 19 * * *", zone = "Asia/Shanghai")
    public void deliverBossDailyDigest() {
        deliverDigestForAllStores("DAILY", WorkReportPeriod.today().toString());
    }

    @Scheduled(cron = "0 30 8 * * MON", zone = "Asia/Shanghai")
    public void generateWeeklyAll() {
        String prevWeek = WorkReportPeriod.weekKeyOf(WorkReportPeriod.today().minusWeeks(1));
        for (String line : LINES) {
            runForAllStores(line, "WEEKLY", prevWeek);
        }
        deliverDigestForAllStores("WEEKLY", prevWeek);
    }

    @Scheduled(cron = "0 0 9 1 * *", zone = "Asia/Shanghai")
    public void generateBizAndEngMonthly() {
        String prevMonth = YearMonth.from(WorkReportPeriod.today()).minusMonths(1).toString();
        runForAllStores(LINE_BIZ, "MONTHLY", prevMonth);
        runForAllStores(LINE_ENG, "MONTHLY", prevMonth);
    }

    @Scheduled(cron = "0 0 9 3 * *", zone = "Asia/Shanghai")
    public void generateFinMonthlyAndDigest() {
        String prevMonth = YearMonth.from(WorkReportPeriod.today()).minusMonths(1).toString();
        runForAllStores(LINE_FIN, "MONTHLY", prevMonth);
        deliverDigestForAllStores("MONTHLY", prevMonth);
    }

    /** 晚间 23:59 补跑校对：仅当源数据签名变更时才递增版本号生成修订快照。 */
    @Scheduled(cron = "0 59 23 * * *", zone = "Asia/Shanghai")
    public void reconcileDailyNightly() {
        LocalDate today = WorkReportPeriod.today();
        String key = today.toString();
        for (String line : LINES) {
            runForAllStores(line, "DAILY", key);
        }
        // 首轮某线缺报时延后合稿，已完成的老板批次由唯一键去重。
        deliverDigestForAllStores("DAILY", key);
    }

    private void runForAllStores(String line, String reportType, String periodKey) {
        List<WorkReportSnapshotService.StoreTarget> stores = reports.listActiveStores();
        for (var store : stores) {
            Long prevTenant = TenantContextHolder.getTenantId();
            try {
                TenantContextHolder.setTenantId(store.tenantId());
                try {
                    reports.generateSnapshot(store.tenantId(), store.orgId(), line, reportType, periodKey);
                } catch (DataAccessException failure) {
                    // Monthly stock is measured at this run, not reconstructed several days later.
                    if (!"MONTHLY".equals(reportType) || !retryableSnapshotFailure(failure)) throw failure;
                    log.warn("retrying monthly snapshot once org={} line={} period={}: {}",
                            store.orgId(), line, periodKey, failure.getClass().getSimpleName());
                    reports.generateSnapshot(store.tenantId(), store.orgId(), line, reportType, periodKey);
                }
            } catch (Exception ex) {
                log.warn("work report generation failed org={} line={} type={} period={}: {}",
                        store.orgId(), line, reportType, periodKey, ex.getMessage());
            } finally {
                if (prevTenant == null) TenantContextHolder.clear();
                else TenantContextHolder.setTenantId(prevTenant);
            }
        }
    }

    private static boolean retryableSnapshotFailure(DataAccessException failure) {
        // The active JDBC translator may leave PostgreSQL lock_not_available uncategorized.
        return failure instanceof TransientDataAccessException
                || (failure.getMostSpecificCause() instanceof SQLException sql && "55P03".equals(sql.getSQLState()));
    }

    private void deliverDigestForAllStores(String reportType, String periodKey) {
        List<WorkReportSnapshotService.StoreTarget> stores = reports.listActiveStores();
        for (var store : stores) {
            Long prevTenant = TenantContextHolder.getTenantId();
            try {
                TenantContextHolder.setTenantId(store.tenantId());
                reports.deliverBossDigest(store.tenantId(), store.orgId(), reportType, periodKey);
            } catch (Exception ex) {
                log.warn("boss digest delivery failed org={} type={} period={}: {}",
                        store.orgId(), reportType, periodKey, ex.getMessage());
            } finally {
                if (prevTenant == null) TenantContextHolder.clear();
                else TenantContextHolder.setTenantId(prevTenant);
            }
        }
    }
}
