package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinCashOverviewController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinFlowReadController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController;
import cn.iocoder.yudao.module.franchise.finance.dal.*;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.context.ApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.sql.DriverManager;
import java.util.ArrayList;
import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

import static org.springframework.test.util.ReflectionTestUtils.setField;

/** 财务页面所需的真实控制器和隔离样本。 */
final class FinanceDeskBenchmark {
    static void run(String script, PostSnapshot post, CurrentPost current, JdbcTemplate jdbc,
                    FinWorkbenchService workbench, ApplicationContext context) throws Exception {
        int size = Integer.getInteger("finance.desk.size", 0);
        long base = IdWorker.getId();
        seed(jdbc, post, size, base);
        int instances = Integer.getInteger("finance.desk.instances", 0);
        if (instances > 0) {
            FinanceDeskCluster.run(script, jdbc, post, base, size, instances);
            return;
        }
        var finance = new FinanceController();
        setField(finance, "currentPost", current);
        setField(finance, "workbench", workbench);
        setField(finance, "paymentService", context.getBean(FinPaymentService.class));
        setField(finance, "receiptMapper", context.getBean(FinReceiptMapper.class));
        setField(finance, "paymentMapper", context.getBean(FinPaymentMapper.class));
        setField(finance, "payableMapper", context.getBean(FinPayableMapper.class));
        setField(finance, "refundMapper", context.getBean(FinRefundMapper.class));
        setField(finance, "flowMapper", context.getBean(FinBankFlowMapper.class));
        setField(finance, "reconciliationService", context.getAutowireCapableBeanFactory().createBean(FinReconciliationService.class));
        var cash = new FinCashOverviewService(jdbc, context.getBean(FinProjectAccountingAccess.class));
        var controller = new FinWorkbenchController(workbench, current);
        var flow = new FinFlowReadController(context.getAutowireCapableBeanFactory().createBean(FinFlowReadService.class), current);
        var overview = new FinCashOverviewController(cash, current);
        if (!Boolean.getBoolean("finance.desk.concurrent")) {
            var mvc = MockMvcBuilders.standaloneSetup(finance, controller, flow, overview).build();
            cn.iocoder.yudao.module.franchise.test.PageReadBenchmark.run(script, mvc, "finance");
            return;
        }
        boolean churn = size > 0 && Boolean.getBoolean("finance.desk.churn");
        String writes = System.getProperty("finance.desk.writes", "");
        int samples = Integer.getInteger("finance.desk.samples", 3);
        long writerId = base + size + 1;
        if (!writes.isEmpty()) {
            boolean month = writes.equals("month");
            jdbc.update("""
                    INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date)
                    VALUES(?,?,'manual','独立写入',10000,?,DATE '2025-04-15')
                    """, writerId, month ? post.orgId() : IdWorker.getId(), post.userId());
        }
        for (int workers : new int[]{1, 8}) {
            var load = new Load(workers, jdbc, churn || writes.equals("mixed") ? () -> {
                int changed = jdbc.update("""
                        UPDATE fr_fin_receipt SET amount_cents=amount_cents+100, revision_version=revision_version+1
                        WHERE company_id=? AND id=?
                        """, post.orgId(), base + 1);
                if (changed != 1) throw new IllegalStateException("未能更正基准收款");
            } : null, writes.isEmpty() ? 0 : writerId);
            var server = MockMvcBuilders.standaloneSetup(finance, controller, flow, overview, load)
                    .setControllerAdvice(new Conflict()).build();
            var pool = Executors.newFixedThreadPool(workers);
            var tenant = TenantContextHolder.getTenantId();
            var clients = new ArrayList<Future<?>>();
            try {
                for (int i = 0; i < workers; i++) {
                    String scenario = size > 0
                            ? "scale:" + workers + ":" + i + ":" + size + ":" + base + ":" + samples + ":" + churn + ":" + writes
                            : (Boolean.getBoolean("finance.desk.writeCycle") ? "cycle:" : "reads:") + workers + ":" + i;
                    clients.add(pool.submit(() -> {
                        try {
                            TenantContextHolder.setTenantId(tenant);
                            cn.iocoder.yudao.module.franchise.test.PageReadBenchmark.run(script, server, scenario);
                        } finally {
                            TenantContextHolder.clear();
                        }
                        return null;
                    }));
                }
                for (var client : clients) client.get(310, TimeUnit.SECONDS);
            } finally {
                pool.shutdownNow();
                load.sampler.shutdownNow();
                load.writer.shutdownNow();
            }
        }
    }

    @org.springframework.web.bind.annotation.RestControllerAdvice
    static class Conflict {
        @org.springframework.web.bind.annotation.ExceptionHandler
        Map<String, Object> stale(cn.iocoder.yudao.framework.common.exception.ServiceException error) {
            if (error.getCode() != 409) throw error;
            return Map.of("code", 409, "msg", error.getMessage());
        }
    }

    // 同一批独立页面一起起跑，计时区间排除进程启动、预热和统计查询。
    @RestController
    static final class Load {
        final ScheduledExecutorService sampler = Executors.newSingleThreadScheduledExecutor();
        private final AtomicInteger active = new AtomicInteger(), waiting = new AtomicInteger();
        private final CyclicBarrier start, step, end, stepWarm;
        private final JdbcTemplate jdbc;
        private long calls, nanos, warm;
        private double dbMillis;
        private ScheduledFuture<?> sample;

        final ExecutorService writer = Executors.newSingleThreadExecutor();
        private volatile boolean finished;
        private Future<long[]> commits;

        Load(int workers, JdbcTemplate jdbc, Runnable correction, long writerId) throws Exception {
            this.jdbc = jdbc;
            step = new CyclicBarrier(workers, correction);
            stepWarm = new CyclicBarrier(workers, () -> warm = System.nanoTime());
            var source = jdbc.getDataSource().unwrap(com.zaxxer.hikari.HikariDataSource.class);
            var pool = source.getHikariPoolMXBean();
            start = new CyclicBarrier(workers, () -> {
                var before = stats();
                calls = before[0].longValue();
                dbMillis = before[1].doubleValue();
                active.set(0);
                waiting.set(0);
                sample = sampler.scheduleAtFixedRate(() -> {
                    active.accumulateAndGet(pool.getActiveConnections(), Math::max);
                    waiting.accumulateAndGet(pool.getThreadsAwaitingConnection(), Math::max);
                }, 0, 2, TimeUnit.MILLISECONDS);
                nanos = System.nanoTime();
                if (writerId != 0) commits = writer.submit(() -> {
                    // 独立连接避免占用四个读连接。记录提交耗时和真正落入测量窗口的次数。
                    try (var session = DriverManager.getConnection(source.getJdbcUrl(), source.getUsername(), source.getPassword());
                         var update = session.prepareStatement("""
                                 UPDATE fr_fin_receipt SET amount_cents=amount_cents+1, revision_version=revision_version+1
                                 WHERE id=?
                                 """)) {
                        update.setQueryTimeout(5);
                        update.setLong(1, writerId);
                        long count = 0, time = 0;
                        while (!finished) {
                            long begin = System.nanoTime();
                            if (update.executeUpdate() != 1) throw new IllegalStateException("未写入独立收款");
                            if (finished) break;
                            time += System.nanoTime() - begin;
                            count++;
                            Thread.sleep(100);
                        }
                        return new long[]{count, time};
                    }
                });
            });
            end = new CyclicBarrier(workers, () -> {
                long elapsed = System.nanoTime() - nanos;
                finished = true;
                sample.cancel(false);
                if (commits != null) {
                    try {
                        long[] result = commits.get(10, TimeUnit.SECONDS);
                        if (result[0] == 0) throw new IllegalStateException("持续写入未覆盖采样");
                        org.slf4j.LoggerFactory.getLogger(Load.class).info(
                                "WRITES workers={} commits={} nanos={}", workers, result[0], result[1]);
                    } catch (Exception error) {
                        throw new IllegalStateException("并发收款写入失败", error);
                    }
                }
                if (warm != 0) org.slf4j.LoggerFactory.getLogger(Load.class).info(
                        "WARM workers={} nanos={}", workers, nanos + elapsed - warm);
                var after = stats();
                org.slf4j.LoggerFactory.getLogger(Load.class).info(
                        "LOAD workers={} pool={} nanos={} selects={} dbMillis={} active={} waiting={}",
                        workers, source.getMaximumPoolSize(), elapsed, after[0].longValue() - calls,
                        after[1].doubleValue() - dbMillis, active.get(), waiting.get());
            });
        }

        @GetMapping("/franchise/benchmark/gate")
        public Map<String, Object> gate(@RequestParam String phase) throws Exception {
            if ("warm".equals(phase)) {
                stepWarm.await(120, TimeUnit.SECONDS);
                return Map.of("code", 0, "data", true);
            }
            var barrier = switch (phase) {
                case "start" -> start;
                case "step" -> step;
                case "end" -> end;
                default -> throw new IllegalArgumentException(phase);
            };
            barrier.await(60, TimeUnit.SECONDS);
            return Map.of("code", 0, "data", true);
        }

        private Number[] stats() {
            return jdbc.queryForObject("""
                    SELECT COALESCE(sum(calls),0),COALESCE(sum(total_exec_time),0) FROM pg_stat_statements
                    WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
                      AND query ~* '^\\s*(SELECT|WITH)' AND query NOT LIKE '%pg_stat_statements%'
                    """, (rs, row) -> new Number[]{rs.getLong(1), rs.getDouble(2)});
        }
    }

    private static void seed(JdbcTemplate jdbc, PostSnapshot post, int size, long base) {
        jdbc.execute("CREATE TABLE IF NOT EXISTS system_users(id bigint primary key,tenant_id bigint,username varchar(64),nickname varchar(64),password varchar(100),mobile varchar(32),status int default 0,deleted int2 default 0)");
        jdbc.execute("ALTER TABLE fr_eng_collection ADD COLUMN IF NOT EXISTS id bigint, ADD COLUMN IF NOT EXISTS stage text, ADD COLUMN IF NOT EXISTS amount_cents bigint");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_collection_term(company_id bigint,project_id bigint,stage text)");
        if (size > 0) {
            seedLedger(jdbc, post, size, base);
            return;
        }
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date,category,account_name)
            SELECT ?::bigint+n,?,'manual','营业收款',10000,?,CURRENT_DATE-(n%365),'其他收款','收款户' FROM generate_series(1,1000) n
            """,base,post.orgId(),post.userId());
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient,status)
            SELECT ?::bigint+n,?,'运费'||n,10000,'供应商',CASE WHEN n<=500 THEN '已结清' ELSE '进行中' END
            FROM generate_series(1,504) n
            """,base,post.orgId());
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date,account_name)
            SELECT id,company_id,id,CASE WHEN status='已结清' THEN 10000 ELSE 3000 END,?,CURRENT_DATE,'付款户'
            FROM fr_fin_payable WHERE company_id=?
            """,post.userId(),post.orgId());
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,reason,operator_user_id,date)
            SELECT id,company_id,id,1000,'已核实','客户退回',?,CURRENT_DATE
            FROM fr_fin_receipt WHERE company_id=? ORDER BY id LIMIT 100
            """,post.userId(),post.orgId());
        // 批量灌入后固定统计信息，避免自动分析恰好落在某轮采样中。
        jdbc.execute("ANALYZE fr_fin_receipt,fr_fin_payment,fr_fin_refund,fr_fin_payable");
    }

    static void seedLedger(JdbcTemplate jdbc, PostSnapshot post, int size, long base) {
        if (size != 10_000 && size != 100_000 && size != 120_000 && size != 150_000) {
            throw new IllegalArgumentException("finance.desk.size");
        }
        // 12 万笔只让文本超限，15 万笔让键数超限，两者都要能查到末页。
        String prefix = size == 120_000 ? "收".repeat(120) : "营业收款";
        long org = post.orgId();
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date,
                                       category,account_name,counterparty,transaction_no)
            SELECT ?::bigint+n,?,'manual',?::text||n,10000,?,CURRENT_DATE-(n%365),
                   '其他收款','收款户','客户'||(n%600),'R-'||n FROM generate_series(1,?) n
            """, base, org, prefix, post.userId(), size * 6 / 10);
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient,status)
            SELECT ?::bigint+n,?,'运费'||n,10000,'供应商MiX%_码-'||(n%100)||'/','已结清'
            FROM generate_series(1,?) n
            """, base, org, size * 3 / 10);
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date,account_name,transaction_no)
            SELECT ?::bigint+n,?,?::bigint+n,10000,?,CURRENT_DATE-(n%365),'付款户','P-'||n
            FROM generate_series(1,?) n
            """, base, org, base, post.userId(), size * 3 / 10);
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,reason,operator_user_id,date)
            SELECT ?::bigint+n,?,?::bigint+n,1000,'已核实','客户退回',?,CURRENT_DATE-(n%365)
            FROM generate_series(1,?) n
            """, base, org, base, post.userId(), size / 10);
        if ("month".equals(System.getProperty("finance.desk.writes"))) {
            jdbc.update("UPDATE fr_fin_receipt SET received_date=DATE '2025-05-31'-((id-?)%28)::int WHERE company_id=?", base, org);
            jdbc.update("UPDATE fr_fin_payment SET pay_date=DATE '2025-05-31'-((id-?)%28)::int WHERE company_id=?", base, org);
            jdbc.update("UPDATE fr_fin_refund SET date=DATE '2025-05-31'-((id-?)%28)::int WHERE company_id=?", base, org);
        }
        jdbc.execute("ANALYZE fr_fin_receipt,fr_fin_payment,fr_fin_refund,fr_fin_payable");
    }
}
