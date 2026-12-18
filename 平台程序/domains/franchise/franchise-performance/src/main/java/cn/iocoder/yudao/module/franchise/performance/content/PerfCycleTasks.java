package cn.iocoder.yudao.module.franchise.performance.content;

import org.springframework.jdbc.core.JdbcTemplate;
import java.util.*;
import java.util.stream.LongStream;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.PERF_TASK_INVALID;

final class PerfCycleTasks {
    static final String MODE = "TASKS_V1";
    private PerfCycleTasks() {}

    static void lockAssignees(JdbcTemplate jdbc, long org, String period, long... users) {
        LongStream.of(users).distinct().sorted().forEach(user ->
                jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", rs -> {},
                        "perf-cycle:" + org + ":" + period + ":" + user));
    }

    static void requireMutable(JdbcTemplate jdbc, long org, String period, long... users) {
        check(jdbc, org, period, "status='REVIEWED'", "责任人本月绩效已复核通过", users);
    }

    static void requireMutableAssignments(JdbcTemplate jdbc, long org, String period, long... users) {
        requireMutable(jdbc, org, period, users);
        check(jdbc, org, period, "status='PENDING_REVIEW' AND COALESCE(submission->>'mode','')<>'TASKS_V1'",
                "旧目标正在复核，请退回后再下发或改派", users);
    }

    private static void check(JdbcTemplate jdbc, long org, String period, String condition, String message, long... users) {
        for (long user : users) {
            if (Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS(SELECT 1 FROM fr_perf_cycle WHERE company_id=? AND period=? AND user_id=? AND " + condition + ")",
                    Boolean.class, org, period, user))) throw exception(PERF_TASK_INVALID).setMessage(message);
        }
    }

    record Task(String id, String revision, String department, String type, String title,
                String target, String due, Map<String, Object> proof) {}

    static List<Task> assigned(JdbcTemplate jdbc, long org, String period, long user, Set<String> departments) {
        if (departments.isEmpty()) return List.of();
        return jdbc.query("""
                SELECT t.id,t.revision,t.assignee_dept,t.type,t.title,t.target_cents,t.due,t.manual_done::text
                FROM fr_perf_task t WHERE t.company_id=? AND t.period=? AND t.assignee_user_id=?
                  AND (NOT t.suggested OR EXISTS(SELECT 1 FROM pf_command_event e WHERE e.org_id=t.company_id
                    AND e.aggregate_type='fr-perf-task' AND e.aggregate_id=t.id AND e.command='perf-task-create'))
                ORDER BY t.id
                """, (rs, row) -> new Task(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getString(5), rs.getString(6), rs.getString(7), JsonUtil.parseMap(rs.getString(8))), org, period, user)
                .stream().filter(t -> departments.contains(t.department())).toList();
    }

    static List<Map<String, Object>> freeze(List<Task> tasks, List<PerfMetrics.SourceRow> facts) {
        return tasks.stream().map(task -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", task.id()); row.put("revision", task.revision()); row.put("department", task.department());
            row.put("type", task.type()); row.put("title", task.title()); row.put("due", task.due());
            if ("manual".equals(task.type())) {
                if (task.proof() != null) row.put("manualProof", task.proof());
                row.put("state", task.proof() == null ? "待登记" : "已登记");
            } else {
                row.put("unit", PerfMetrics.taskUnit(task.type())); row.put("targetCents", task.target());
                var actual = PerfMetrics.taskFacts(facts, task.type(), null);
                if (actual.pendingCount() == 0) row.put("actualCents", actual.confirmedValue().toString());
                else {
                    row.put("pendingCount", Long.toString(actual.pendingCount()));
                    if (actual.confirmedCount() > 0) row.put("confirmedActualCents", actual.confirmedValue().toString());
                }
            }
            return row;
        }).toList();
    }

    static boolean modern(Map<?, ?> submission) {
        return submission != null && MODE.equals(submission.get("mode"));
    }

    static boolean pending(Map<?, ?> submission) {
        return modern(submission) && submission.get("tasks") instanceof List<?> tasks
                && tasks.stream().anyMatch(raw -> raw instanceof Map<?, ?> row && row.containsKey("pendingCount"));
    }

    static boolean visible(Map<?, ?> submission, Set<String> departments) {
        return !modern(submission) || submission.get("tasks") instanceof List<?> tasks
                && tasks.stream().allMatch(raw -> raw instanceof Map<?, ?> row && departments.contains(row.get("department")));
    }
}
