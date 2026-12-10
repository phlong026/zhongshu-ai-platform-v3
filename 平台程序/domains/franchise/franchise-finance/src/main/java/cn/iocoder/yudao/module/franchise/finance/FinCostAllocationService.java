package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.DateTimeException;
import java.time.YearMonth;
import java.util.*;
import com.fasterxml.jackson.annotation.JsonInclude;

import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

/** 分配已确认公司费用的成本归属。原应付和真实收付款留在原账。 */
@Service
public class FinCostAllocationService {
    static final String SHARES = """
        SELECT a.id,a.company_id,a.payable_id,a.version,a.reason,
               line.project_id, line.amount_cents, line.basis
        FROM (SELECT DISTINCT ON (payable_id) *
              FROM fr_fin_cost_allocation WHERE company_id=%s
              ORDER BY payable_id,version DESC) a
        CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(project_id bigint, amount_cents bigint, basis text)
        """;
    static final String PROJECT_SHARES = """
        SELECT a.*, q.business_date, q.stage, q.category
        FROM active_allocations a JOIN chosen p ON p.company_id=a.company_id AND p.id=a.project_id
        JOIN fr_fin_payable q ON q.id=a.payable_id AND q.company_id=a.company_id
        WHERE NOT q.deleted AND q.status<>'已作废' AND q.project_id IS NULL AND q.book_id IS NULL
        """;
    private static final String ELIGIBLE_SOURCE = """
        FROM fr_fin_payable WHERE company_id=? AND project_id IS NULL AND book_id IS NULL
          AND source_type='manual' AND COALESCE(source_ref,'')='' AND NOT deleted AND status<>'已作废'
        """;

    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;

    public FinCostAllocationService(JdbcTemplate jdbc, FranchiseCommands commands) {
        this.jdbc = jdbc;
        this.commands = commands;
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Share(Long projectId, long amountCents, String basis) {
        public Share(Long projectId, long amountCents) { this(projectId, amountCents, null); }
    }
    public record Save(long expectedVersion, long expectedSourceCents, String reason, List<Share> shares) {}

    /** 按原单日期和编号倒序翻页；来源与版本使用同一读快照。 */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> candidates(long company, String month, int pageNo, int pageSize) {
        if (pageNo < 1 || pageSize < 1 || pageSize > 100) throw exception(REFERENCE_INVALID_FIN);
        YearMonth period;
        try {
            period = YearMonth.parse(month);
            BusinessDateGuard.requireValid(period.atDay(1));
        } catch (DateTimeException e) {
            throw exception(RECONCILIATION_MONTH_INVALID);
        }
        var first = period.atDay(1);
        var next = period.plusMonths(1).atDay(1);
        String dated = ELIGIBLE_SOURCE + " AND total_cents>0 AND business_date>=? AND business_date<?\n";
        String revision = jdbc.queryForObject("""
            SELECT md5(COALESCE(string_agg(md5(jsonb_build_array(id,stage,business_date,total_cents)::text),
                                            '' ORDER BY id),''))
            """ + dated, String.class, company, first, next);
        var rows = jdbc.queryForList("""
            SELECT id::text, stage AS name, business_date AS date, total_cents AS amount_cents
            """ + dated + """
             ORDER BY business_date DESC, fr_fin_payable.id DESC LIMIT ? OFFSET ?
            """, company, first, next, pageSize+1, (long)(pageNo-1)*pageSize);
        return Map.of("list", rows.subList(0, Math.min(rows.size(), pageSize)), "hasMore", rows.size()>pageSize,
                "revision", revision);
    }

    @Transactional(readOnly = true)
    public Map<String, Object> read(long company, long payable) {
        return view(company, payable, source(company, payable, false));
    }

    @Transactional
    public Map<String, Object> save(PostSnapshot post, String key, long payable, Save cmd) {
        long company = post.orgId();
        key = commands.requireIdempotencyKey(key);
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", Object.class,
                company + ":fin-wb:" + key);
        if (cmd == null || cmd.reason() == null || cmd.reason().isBlank() || cmd.reason().length() > 300
                || cmd.shares() == null || cmd.shares().size() > 50) throw exception(REFERENCE_INVALID_FIN);
        var input = new LinkedHashMap<String, Object>();
        input.put("payableId", payable);
        input.put("allocation", cmd);
        // 旧版本 Map.of 的两个键可能以相反次序进入已保存的摘要。
        var legacy = new LinkedHashMap<String, Object>();
        legacy.put("allocation", cmd);
        legacy.put("payableId", payable);
        // 回执丢失时返回原批次。新版本不能使旧请求变成另一笔分摊。
        var replay = commands.replayed(post, key, input, legacy);
        if (replay.isPresent()) {
            return revision(company, payable, replay.get().getAggregateId());
        }
        var source = source(company, payable, true);
        long sourceCents = ((Number) source.get("total_cents")).longValue();
        long version = jdbc.queryForObject(
                "SELECT COALESCE(max(version),0) FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=?",
                Long.class, company, payable);
        if (version != cmd.expectedVersion() || sourceCents != cmd.expectedSourceCents()) throw exception(STATE_VERSION_CONFLICT);

        var previous = new HashMap<Long, Share>();
        jdbc.query("""
            SELECT line.* FROM fr_fin_cost_allocation a
            CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(project_id bigint, amount_cents bigint, basis text)
            WHERE a.company_id=? AND a.payable_id=? AND a.version=?
            """, (org.springframework.jdbc.core.RowCallbackHandler) rs -> {
                long project = rs.getLong("project_id");
                previous.put(project, new Share(project, rs.getLong("amount_cents"), rs.getString("basis")));
            }, company, payable, version);

        long assigned = 0;
        Map<Long, Share> proposed = new TreeMap<>();
        var stored = new ArrayList<Map<String, Object>>();
        for (Share share : cmd.shares()) {
            if (share == null || share.projectId() == null || share.amountCents() <= 0
                    || share.amountCents() > sourceCents - assigned || proposed.containsKey(share.projectId())
                    || share.basis() != null && share.basis().length() > 40)
                throw exception(REFERENCE_INVALID_FIN);
            // 旧端省略依据时沿用现有值；新端传空字符串可清除在建项目的依据。
            Share existing = previous.get(share.projectId());
            String basis = share.basis() == null && existing != null ? existing.basis() : share.basis();
            basis = basis == null || basis.isBlank() ? null : basis.trim();
            proposed.put(share.projectId(), new Share(share.projectId(), share.amountCents(), basis));
            var row = new LinkedHashMap<String, Object>();
            row.put("project_id", Long.toString(share.projectId()));
            row.put("amount_cents", share.amountCents());
            if (basis != null) row.put("basis", basis);
            stored.add(row);
            assigned += share.amountCents();
        }
        var affected = new TreeSet<>(previous.keySet());
        affected.addAll(proposed.keySet());
        for (long project : affected) {
            var states = jdbc.queryForList("SELECT status FROM fr_eng_project WHERE company_id=? AND id=? FOR SHARE",
                    String.class, company, project);
            if (states.isEmpty()) throw exception(ORG_MISMATCH);
            if ("ARCHIVED".equals(states.get(0)) && !Objects.equals(previous.get(project), proposed.get(project)))
                throw exception(FIN_SOURCE_FORBIDDEN);
        }

        long id = IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_cost_allocation(id,company_id,payable_id,version,shares,reason,operator_user_id)
            VALUES(?,?,?,?,?::jsonb,?,?)
            """, id, company, payable, version + 1, JsonUtils.toJsonString(stored), cmd.reason().trim(), post.userId());
        commands.record(post, "fin-cost-allocation", id, 1, "fin-cost-allocation-save", input, key);
        return revision(company, payable, id);
    }

    static long assigned(JdbcTemplate jdbc, long company, long payable) {
        return jdbc.queryForObject("""
            SELECT COALESCE(sum(line.amount_cents),0) FROM (
              SELECT shares FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=? ORDER BY version DESC LIMIT 1
            ) a CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(amount_cents bigint)
            """, Long.class, company, payable);
    }

    private Map<String, Object> source(long company, long payable, boolean lock) {
        var rows = jdbc.queryForList("""
            SELECT id::text,stage,recipient,total_cents,business_date,category,source_ref
            """ + ELIGIBLE_SOURCE + " AND id=?" + (lock ? " FOR UPDATE" : ""), company, payable);
        if (rows.isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
        return rows.get(0);
    }

    private Map<String, Object> revision(long company, long payable, long id) {
        return jdbc.queryForMap("""
            SELECT id::text,version,reason FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=? AND id=?
            """, company, payable, id);
    }

    private Map<String, Object> view(long company, long payable, Map<String, Object> source) {
        var versions = jdbc.queryForList("""
            SELECT id::text,version,reason,created_at FROM fr_fin_cost_allocation
            WHERE company_id=? AND payable_id=? ORDER BY version DESC LIMIT 50
            """, company, payable);
        var shares = jdbc.queryForList("""
            SELECT line.project_id::text AS "projectId", p.name, p.status, line.amount_cents AS "amountCents", line.basis
            FROM (SELECT shares FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=? ORDER BY version DESC LIMIT 1) a
            CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(project_id bigint, amount_cents bigint, basis text)
            JOIN fr_eng_project p ON p.company_id=? AND p.id=line.project_id ORDER BY line.project_id
            """, company, payable, company);
        return Map.of("source", source, "shares", shares, "history", versions,
                "version", versions.isEmpty() ? 0 : versions.get(0).get("version"));
    }
}
