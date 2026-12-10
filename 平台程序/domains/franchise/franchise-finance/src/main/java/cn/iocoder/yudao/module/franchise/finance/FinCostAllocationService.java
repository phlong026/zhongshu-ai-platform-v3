package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

/** 分配已确认公司费用的成本归属。原应付和真实收付款留在原账。 */
@Service
public class FinCostAllocationService {
    static final String SHARES = """
        SELECT a.id,a.company_id,a.payable_id,a.version,a.reason,
               line.project_id, line.amount_cents
        FROM (SELECT DISTINCT ON (payable_id) *
              FROM fr_fin_cost_allocation WHERE company_id=%s
              ORDER BY payable_id,version DESC) a
        CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(project_id bigint, amount_cents bigint)
        """;

    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;

    public FinCostAllocationService(JdbcTemplate jdbc, FranchiseCommands commands) {
        this.jdbc = jdbc;
        this.commands = commands;
    }

    public record Share(Long projectId, long amountCents) {}
    public record Save(long expectedVersion, long expectedSourceCents, String reason, List<Share> shares) {}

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
        var input = Map.of("payableId", payable, "allocation", cmd);
        // 回执丢失时返回原批次。新版本不能使旧请求变成另一笔分摊。
        var replay = commands.replayed(post, key, input);
        if (replay.isPresent()) {
            return revision(company, payable, replay.get().getAggregateId());
        }
        var source = source(company, payable, true);
        long sourceCents = ((Number) source.get("total_cents")).longValue();
        long version = jdbc.queryForObject(
                "SELECT COALESCE(max(version),0) FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=?",
                Long.class, company, payable);
        if (version != cmd.expectedVersion() || sourceCents != cmd.expectedSourceCents()) throw exception(STATE_VERSION_CONFLICT);

        long assigned = 0;
        Set<Long> projectIds = new HashSet<>();
        var stored = new ArrayList<Map<String, Object>>();
        for (Share share : cmd.shares()) {
            if (share == null || share.projectId() == null || share.amountCents() <= 0
                    || share.amountCents() > sourceCents - assigned || !projectIds.add(share.projectId()))
                throw exception(REFERENCE_INVALID_FIN);
            boolean exists = Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_eng_project
                  WHERE company_id=? AND id=? AND status IS DISTINCT FROM 'ARCHIVED')
                """, Boolean.class, company, share.projectId()));
            if (!exists) throw exception(ORG_MISMATCH);
            assigned += share.amountCents();
            stored.add(Map.of("project_id", Long.toString(share.projectId()), "amount_cents", share.amountCents()));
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
            FROM fr_fin_payable WHERE company_id=? AND id=? AND project_id IS NULL AND book_id IS NULL
              AND source_type='manual' AND COALESCE(source_ref,'')='' AND NOT deleted AND status<>'已作废'
            """ + (lock ? " FOR UPDATE" : ""), company, payable);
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
            SELECT line.project_id::text AS "projectId", p.name, line.amount_cents AS "amountCents"
            FROM (SELECT shares FROM fr_fin_cost_allocation WHERE company_id=? AND payable_id=? ORDER BY version DESC LIMIT 1) a
            CROSS JOIN LATERAL jsonb_to_recordset(a.shares) AS line(project_id bigint, amount_cents bigint)
            JOIN fr_eng_project p ON p.company_id=? AND p.id=line.project_id ORDER BY line.project_id
            """, company, payable, company);
        return Map.of("source", source, "shares", shares, "history", versions,
                "version", versions.isEmpty() ? 0 : versions.get(0).get("version"));
    }
}
