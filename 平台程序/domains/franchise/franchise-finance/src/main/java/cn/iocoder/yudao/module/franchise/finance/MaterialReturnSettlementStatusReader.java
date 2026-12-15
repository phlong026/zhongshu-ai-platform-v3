package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.api.MaterialReturnSettlementStatusPort;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;

import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.ELIGIBLE;
import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.PENDING;
import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.SOURCE;

@Component
public class MaterialReturnSettlementStatusReader implements MaterialReturnSettlementStatusPort {
    private final JdbcTemplate jdbc;

    public MaterialReturnSettlementStatusReader(JdbcTemplate jdbc) {
        this.jdbc=jdbc;
    }

    // A temporary finance read failure must not poison the caller's existing PostgreSQL read transaction.
    @Override
    @Transactional(readOnly=true,propagation=Propagation.REQUIRES_NEW)
    public Set<Long> effectiveSettlements(PostSnapshot post,long projectId) {
        if (post==null || !"store".equals(post.orgType()) || projectId<=0) return Set.of();
        return Set.copyOf(jdbc.queryForList("SELECT v.id " + SOURCE + """
            WHERE v.company_id=? AND v.project_id=? AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE'
              AND
            """ + ELIGIBLE + " AND NOT (" + PENDING + ")",Long.class,post.orgId(),projectId));
    }
}
