package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinFlowReadController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController;
import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import com.baomidou.mybatisplus.spring.MybatisSqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import cn.iocoder.yudao.module.franchise.test.PageReadBenchmark;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.zaxxer.hikari.HikariDataSource;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.Charset;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.*;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.springframework.test.util.ReflectionTestUtils.setField;

/** 每个后端进程独享事务管理器、连接池和读缓存。父进程只建样本、写库和同步阶段。 */
@EnableTransactionManagement
class FinanceDeskCluster {
    private static final long STRIDE = 1_000_000;

    static void run(String script, JdbcTemplate jdbc, PostSnapshot post, long base, int size, int instances) throws Exception {
        int companies = Integer.getInteger("finance.desk.companies", 1);
        int samples = Integer.getInteger("finance.desk.samples", 3);
        if (instances > 2 || (companies != 1 && companies != 3) || size <= 0 || samples < 1) {
            throw new IllegalArgumentException("不支持的多实例基准参数");
        }
        for (int i = 1; i < companies; i++) {
            FinanceDeskBenchmark.seedLedger(jdbc, actor(post.orgId() + i), size, base + i * STRIDE);
        }
        if (Boolean.getBoolean("finance.desk.cross")) {
            if (!"month".equals(System.getProperty("finance.desk.writes"))) {
                throw new IllegalArgumentException("跨月样本需使用指定月份");
            }
            // 保留第一笔与同月更正关联。其余退款改挂历史原单，月内金额和排序完全相同。
            for (int i = 0; i < companies; i++) {
                long org = post.orgId() + i;
                long first = base + i * STRIDE + 1;
                int added = jdbc.update("""
                        INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date)
                        SELECT id+?,company_id,'manual','跨月原单',10000,?,DATE '2025-04-30'-(id%300)::int
                        FROM fr_fin_refund WHERE company_id=? AND id<>?
                        """, size, post.userId(), org, first);
                int linked = jdbc.update("UPDATE fr_fin_refund SET receipt_id=id+? WHERE company_id=? AND id<>?",
                        size, org, first);
                if (added != size / 10 - 1 || linked != added) throw new IllegalStateException("跨月样本数错误");
            }
            jdbc.execute("ANALYZE fr_fin_receipt,fr_fin_refund");
        }
        jdbc.update("UPDATE fr_fin_receipt SET name='更正%_0/' WHERE id=?", base + 1);
        long writer = base + size + 1;
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date)
                VALUES(?,?,'manual','独立写入',10000,?,CURRENT_DATE)
                """, writer, post.orgId() + 10, post.userId());
        var load = new FinanceDeskBenchmark.Load(instances, jdbc, () -> {
            if (jdbc.update("""
                    UPDATE fr_fin_receipt SET amount_cents=amount_cents+100,revision_version=revision_version+1,
                      name=CASE WHEN revision_version%2=0 THEN '更正%_'||(revision_version/2)||'/' ELSE name END
                    WHERE company_id=? AND id=?
                    """, post.orgId(), base + 1) != 1) throw new IllegalStateException("更正目标丢失");
        }, writer);
        var source = jdbc.getDataSource().unwrap(HikariDataSource.class);
        var pool = Executors.newFixedThreadPool(instances);
        var cp = Files.createTempFile("finance-desk-", ".args");
        try {
            String classPath = System.getProperty("surefire.test.class.path").replace('\\', '/');
            Files.writeString(cp, "-cp \"" + classPath + "\"", Charset.forName(System.getProperty("native.encoding")));
            var jobs = new ArrayList<Future<?>>();
            for (int i = 0; i < instances; i++) {
                var task = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                        "-Xmx768m", "@" + cp, FinanceDeskCluster.class.getName(), script,
                        source.getJdbcUrl(), source.getUsername(), "" + post.orgId(), "" + base, "" + size,
                        "" + instances, "" + companies, "" + i, "" + samples, System.getProperty("finance.desk.writes", "all"));
                task.environment().put("PGPASSWORD", source.getPassword());
                jobs.add(pool.submit(() -> {
                    relay(task, load);
                    return null;
                }));
            }
            for (var job : jobs) job.get(330, TimeUnit.SECONDS);
            LoggerFactory.getLogger(FinanceDeskCluster.class).info("PROBE {}", jdbc.queryForMap("""
                    SELECT sum(calls) FILTER (WHERE query LIKE '%pg_current_xact_id_if_assigned%') AS probes,
                      sum(calls) FILTER (WHERE query LIKE '%bit_xor(hash_record_extended%') AS totals,
                      round((sum(total_exec_time) FILTER (WHERE query LIKE '%bit_xor(hash_record_extended%'))::numeric) AS total_ms,
                      sum(calls) FILTER (WHERE query LIKE '%to_char(coalesce(r.received_date,p.pay_date)%') AS deps,
                      round((sum(total_exec_time) FILTER (WHERE query LIKE '%to_char(coalesce(r.received_date,p.pay_date)%'))::numeric) AS dep_ms,
                      sum(calls) FILTER (WHERE query LIKE '%flow_delta%') AS deltas,
                      round((sum(total_exec_time) FILTER (WHERE query LIKE '%flow_delta%'))::numeric) AS delta_ms,
                      sum(calls) FILTER (WHERE query LIKE '%lower(concat_ws(%' AND query NOT LIKE '%flow_patch%') AS searches,
                      sum(calls) FILTER (WHERE query LIKE '%flow_patch%') AS patches,
                      sum(temp_blks_written) AS spills, round(sum(total_exec_time)::numeric) AS db_ms
                    FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
                      AND query NOT LIKE '%pg_stat_statements%' AND query ~* '^\\s*(SELECT|WITH)'
                    """));
            int changes = instances == 1 ? 2 * samples + 1 : samples;
            if (jdbc.queryForObject("SELECT amount_cents FROM fr_fin_receipt WHERE id=?", Long.class, base + 1)
                    != 10000 + 100L * changes) throw new IllegalStateException("更正金额未持久化");
        } finally {
            pool.shutdownNow();
            load.sampler.shutdownNow();
            load.writer.shutdownNow();
            Files.deleteIfExists(cp);
        }
    }

    private static void relay(ProcessBuilder command, FinanceDeskBenchmark.Load load) throws Exception {
        var process = command.redirectErrorStream(true).start();
        process.onExit().orTimeout(320, TimeUnit.SECONDS).exceptionally(timeout -> process.destroyForcibly());
        try (var input = process.inputReader(UTF_8); var output = process.outputWriter(UTF_8)) {
            String line;
            while ((line = input.readLine()) != null) {
                if (line.startsWith("GATE ")) {
                    load.gate(line.substring(5));
                    output.write("ok\n");
                    output.flush();
                } else {
                    LoggerFactory.getLogger(FinanceDeskCluster.class).info("server={} {}", process.pid(), line);
                }
            }
            if (process.waitFor() != 0) throw new IllegalStateException("流水实例异常退出");
        } finally {
            process.destroyForcibly();
        }
    }

    private static PostSnapshot actor(long company) {
        return new PostSnapshot(3L, 1L, company, "store", "finance", null, false, Set.of());
    }

    public static void main(String[] args) throws Exception {
        long company = Long.parseLong(args[3]), base = Long.parseLong(args[4]);
        int instances = Integer.parseInt(args[6]), companies = Integer.parseInt(args[7]), server = Integer.parseInt(args[8]);
        int clients = instances == 1 ? 1 : 3;
        try (var source = new HikariDataSource(); var context = new AnnotationConfigApplicationContext()) {
            source.setJdbcUrl(args[1]);
            source.setUsername(args[2]);
            source.setPassword(System.getenv("PGPASSWORD"));
            source.setMaximumPoolSize(4);
            context.registerBean(JdbcTemplate.class, () -> new JdbcTemplate(source));
            context.registerBean(DataSourceTransactionManager.class, () -> new DataSourceTransactionManager(source));
            var factory = new MybatisSqlSessionFactoryBean();
            factory.setDataSource(source);
            var session = new SqlSessionTemplate(factory.getObject());
            for (var mapper : Set.of(FinReceiptMapper.class, FinRefundMapper.class, FinAbnormalFundMapper.class)) {
                session.getConfiguration().addMapper(mapper);
                context.getBeanFactory().registerSingleton(mapper.getSimpleName(), session.getMapper(mapper));
            }
            context.register(FinanceDeskCluster.class, FinFlowReadService.class, FinReconciliationService.class);
            context.refresh();
            var flows = context.getBean(FinFlowReadService.class);
            var books = new FinWorkbenchService(context.getBean(JdbcTemplate.class), null, null, null);
            var gate = new Gate(clients);
            var pool = Executors.newFixedThreadPool(clients);
            try {
                var jobs = new ArrayList<Future<?>>();
                for (int i = 0; i < clients; i++) {
                    int org = i % companies;
                    var current = actor(company + org);
                    var controller = new FinFlowReadController(flows, () -> Optional.of(current));
                    var workbench = new FinWorkbenchController(books, () -> Optional.of(current));
                    var finance = new FinanceController();
                    setField(finance, "currentPost", (CurrentPost) () -> Optional.of(current));
                    setField(finance, "reconciliationService", context.getBean(FinReconciliationService.class));
                    var mvc = MockMvcBuilders.standaloneSetup(controller, gate, workbench, finance)
                            .setControllerAdvice(new FinanceDeskBenchmark.Conflict()).build();
                    String scenario = "scale:" + clients * instances + ":" + (server * clients + i)
                            + ":" + args[5] + ":" + (base + org * STRIDE) + ":" + args[9] + ":false:cluster:" + org + ":" + server + ":" + args[10];
                    jobs.add(pool.submit(() -> {
                        PageReadBenchmark.run(args[0], mvc, scenario);
                        return null;
                    }));
                }
                for (var job : jobs) job.get(310, TimeUnit.SECONDS);
            } finally {
                pool.shutdownNow();
            }
        }
    }

    @RestController
    static class Gate {
        private final BufferedReader input = new BufferedReader(new InputStreamReader(System.in, UTF_8));
        private final OutputStreamWriter output = new OutputStreamWriter(System.out, UTF_8);
        private final CyclicBarrier barrier;

        Gate(int clients) {
            barrier = new CyclicBarrier(clients);
        }

        @GetMapping("/franchise/benchmark/gate")
        public Map<String, Object> gate(@RequestParam String phase) throws Exception {
            if (barrier.await(120, TimeUnit.SECONDS) == 0) {
                output.write("GATE " + phase + "\n");
                output.flush();
                if (!"ok".equals(input.readLine())) throw new IllegalStateException("没有收到同步回执");
            }
            barrier.await(120, TimeUnit.SECONDS);
            return Map.of("code", 0, "data", true);
        }
    }
}
