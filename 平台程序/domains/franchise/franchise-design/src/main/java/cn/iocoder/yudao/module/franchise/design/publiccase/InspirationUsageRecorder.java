package cn.iocoder.yudao.module.franchise.design.publiccase;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** Reporting-only record after a successful explicit catalog detail response.
 * No client-supplied organization, extra billing command or duplicate favorite hydration event.
 */
final class InspirationUsageRecorder {
    private static final Logger LOG = LoggerFactory.getLogger(InspirationUsageRecorder.class);
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    private final JdbcTemplate jdbc;
    private final TransactionTemplate write;

    InspirationUsageRecorder(DataSource dataSource) {
        jdbc = new JdbcTemplate(dataSource);
        jdbc.setQueryTimeout(2);
        write = new TransactionTemplate(new DataSourceTransactionManager(dataSource));
        write.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        write.setTimeout(2);
    }

    void record(long tenantId, PostSnapshot post, long caseId) {
        if (tenantId <= 0 || post == null || !"store".equals(post.orgType())
                || post.orgId() <= 0 || post.userId() <= 0 || caseId <= 0) return;
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        String eventKey = key(post.userId(), caseId, now);
        try {
            write.executeWithoutResult(status -> jdbc.update("""
                    INSERT INTO fr_platform_service_usage_event
                      (id,tenant_id,org_id,actor_user_id,service_code,event_type,event_key,business_id,occurred_at)
                    VALUES (?,?,?,?,'INSPIRATION','CASE_DETAIL',?,?,?)
                    ON CONFLICT (tenant_id,org_id,service_code,event_key) DO NOTHING
                    """, IdWorker.getId(), tenantId, post.orgId(), post.userId(), eventKey, caseId, now));
        } catch (DataAccessException | TransactionException error) {
            // A reporting failure must not prevent the employee from using the authoritative catalog.
            // No SQL/error payload or personal data in logs; coverage is incomplete until deployment is verified.
            LOG.warn("Headquarters inspiration usage capture failed: {}", error.getClass().getSimpleName());
        }
    }

    static String key(long userId, long caseId, OffsetDateTime time) {
        return "case-detail:" + userId + ":" + caseId + ":" + time.atZoneSameInstant(BUSINESS_ZONE).toLocalDate();
    }
}
