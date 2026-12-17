package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.Map;
import java.util.Set;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.*;

/** Channel ownership is the customer's recorded originating lead. Later links retain their own lead event. */
@Service
public class PerfChannelJourneyService {
    private final JdbcTemplate jdbc;

    public PerfChannelJourneyService(JdbcTemplate jdbc) {
        this.jdbc=jdbc;
    }

    private static final String JOURNEY = """
        WITH cfg AS (SELECT ?::bigint org,?::date first_date,?::date next_date,?::date today),
        """+ContractCashSql.ATTRIBUTION+"""
        , leads AS (
          SELECT l.*, (l.create_time AT TIME ZONE 'Asia/Shanghai')::date lead_date
          FROM fr_lead l WHERE l.company_id=(SELECT org FROM cfg)
        ), customers AS (
          SELECT c.id,c.name,c.origin_lead_id,l.id lead_id,l.source channel,l.lead_date
          FROM fr_customer c LEFT JOIN leads l ON l.id=c.origin_lead_id AND l.customer_id=c.id AND l.status='CONVERTED'
          WHERE c.company_id=(SELECT org FROM cfg)
        ), visits AS (
          SELECT DISTINCT ON (customer_id,date) customer_id,date,source_id,source_type FROM (
            SELECT w.customer_id,s.occurred_on date,w.id source_id,'introduction' source_type
            FROM fr_customer_workflow_step s JOIN fr_customer_workflow w
              ON w.id=s.workflow_id AND w.company_id=s.company_id AND w.tenant_id=s.tenant_id
            WHERE s.company_id=(SELECT org FROM cfg) AND s.step_code='INTRODUCTION' AND s.status='COMPLETED' AND s.occurred_on IS NOT NULL
            UNION ALL
            SELECT f.customer_id,f.occurred_on,f.id,'visit'
            FROM fr_customer_follow f WHERE f.company_id=(SELECT org FROM cfg) AND f.contact_kind='VISIT' AND f.occurred_on IS NOT NULL
          ) visit_sources ORDER BY customer_id,date,source_type,source_id
        ), events AS (
          SELECT 'LEAD' type,'lead' source_type,l.id source_id,l.lead_date date,l.name title,l.id lead_id,
            c.id customer_id,NULL::bigint contract_id,NULL::bigint receipt_id,l.source channel,l.lead_date,
            CASE WHEN l.status='INVALID' THEN 'INVALID' WHEN c.id IS NULL THEN 'UNLINKED'
                 WHEN c.lead_id=l.id THEN 'LINKED' ELSE 'DUPLICATE' END link_state, 0::bigint net_cents
          FROM leads l LEFT JOIN customers c ON c.id=l.customer_id
          UNION ALL
          SELECT 'VISIT',v.source_type,v.source_id,v.date,c.name,c.lead_id,c.id,NULL,NULL,c.channel,c.lead_date,
            CASE WHEN c.lead_id IS NULL THEN 'UNLINKED' ELSE 'LINKED' END,0
          FROM visits v JOIN customers c ON c.id=v.customer_id
          UNION ALL
          SELECT 'CONTRACT','contract',k.id,k.signed_date,c.name,c.lead_id,c.id,k.id,NULL,c.channel,c.lead_date,
            CASE WHEN c.lead_id IS NULL THEN 'UNLINKED' ELSE 'LINKED' END,0
          FROM fr_sale_contract k LEFT JOIN customers c ON c.id=k.customer_id
          WHERE k.company_id=(SELECT org FROM cfg) AND k.status='SIGNED' AND NOT k.deleted
          UNION ALL
          SELECT 'RECEIPT','receipt',r.id,r.received_date,r.name,c.lead_id,c.id,a.contract_id,r.id,c.channel,c.lead_date,
            CASE WHEN c.lead_id IS NULL THEN 'UNLINKED' ELSE 'LINKED' END,a.contract_cents
          FROM contract_receipt_claims a JOIN fr_fin_receipt r ON r.company_id=a.company_id AND r.id=a.receipt_id
          LEFT JOIN customers c ON c.id=a.customer_id WHERE a.contract_cents>0
          UNION ALL
          SELECT 'REFUND','refund',f.id,f.date,f.reason,c.lead_id,c.id,a.contract_id,f.receipt_id,c.channel,c.lead_date,
            CASE WHEN c.lead_id IS NULL THEN 'UNLINKED' ELSE 'LINKED' END,-fa.contract_cents
          FROM contract_refund_claims fa JOIN fr_fin_refund f ON f.company_id=fa.company_id AND f.id=fa.refund_id
          JOIN contract_receipt_claims a ON a.company_id=f.company_id AND a.receipt_id=f.receipt_id
          LEFT JOIN customers c ON c.id=a.customer_id WHERE fa.contract_cents>0
        ), month_events AS (
          SELECT *, COALESCE(date_trunc('month',lead_date)<>date_trunc('month',date),false) cross_month
          FROM events WHERE date >= (SELECT first_date FROM cfg) AND date < (SELECT next_date FROM cfg)
            AND date <= (SELECT today FROM cfg)
        )
        """;
    private static final String EVENT_FIELDS = """
        SELECT type,source_type AS "sourceType",source_id::text AS "sourceId",date::text,title,
          lead_id::text AS "leadId",customer_id::text AS "customerId",contract_id::text AS "contractId",
          receipt_id::text AS "receiptId",channel,lead_date::text AS "leadDate",
          link_state AS "linkState",cross_month AS "crossMonth",net_cents::text AS "netReceiptCents"
        FROM month_events
        """;

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> journey(PostSnapshot post,String period,int pageNo,int pageSize) {
        authorize(post,period);
        if (pageNo<1 || pageSize<1 || pageSize>100) throw exception(PERF_INPUT_INVALID,"页码或条数无效");
        LocalDate first=YearMonth.parse(period).atDay(1);
        LocalDate today=LocalDate.now(ZoneId.of("Asia/Shanghai"));
        LocalDate next=first.plusMonths(1);
        var groups=jdbc.queryForList(JOURNEY+"""
            SELECT channel,count(*) FILTER (WHERE type='LEAD') AS "leads",
              count(*) FILTER (WHERE type='VISIT') AS "visits",count(*) FILTER (WHERE type='CONTRACT') AS "contracts",
              COALESCE(sum(net_cents),0)::text AS "contractNetReceiptsCents",
              count(*) FILTER (WHERE link_state='UNLINKED') AS "unlinked",
              count(*) FILTER (WHERE link_state='DUPLICATE') AS "duplicates",
              count(*) FILTER (WHERE cross_month) AS "crossMonth"
            FROM month_events GROUP BY channel ORDER BY channel NULLS LAST
            """,post.orgId(),first,next,today);
        long total=jdbc.queryForObject(JOURNEY+"SELECT count(*) FROM month_events",Long.class,post.orgId(),first,next,today);
        var rows=jdbc.queryForList(JOURNEY+EVENT_FIELDS+" ORDER BY date DESC,type,source_type,source_id DESC LIMIT ? OFFSET ?",
                post.orgId(),first,next,today,pageSize,(long)(pageNo-1)*pageSize);
        return Map.of("period",period,"asOf",today.toString(),"groups",groups,"list",rows,"total",total);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> record(PostSnapshot post,String period,String sourceType,long sourceId) {
        authorize(post,period);
        if (!Set.of("boss","owner").contains(post.roleCode())) throw exception(PERFORMANCE_FORBIDDEN);
        if (sourceId<=0 || sourceType==null || !Set.of("lead","introduction","visit").contains(sourceType)) {
            throw exception(PERF_INPUT_INVALID,"无效渠道原单");
        }
        LocalDate first=YearMonth.parse(period).atDay(1);
        LocalDate today=LocalDate.now(ZoneId.of("Asia/Shanghai"));
        var events=jdbc.queryForList(JOURNEY+EVENT_FIELDS+" WHERE source_type=? AND source_id=?",
                post.orgId(),first,first.plusMonths(1),today,sourceType,sourceId);
        if (events.size()!=1) throw exception(PERF_INPUT_INVALID,"该原单不在当前月份及任职范围内");
        String evidence=switch(sourceType) {
            case "lead" -> """
                SELECT source,status,conversion,note FROM fr_lead WHERE company_id=? AND id=?
                """;
            case "introduction" -> """
                SELECT step_code AS kind,status,note,occurred_on::text AS "occurredOn"
                FROM fr_customer_workflow_step WHERE company_id=? AND workflow_id=? AND step_code='INTRODUCTION' AND status='COMPLETED' AND occurred_on IS NOT NULL
                """;
            case "visit" -> """
                SELECT contact_kind AS kind,note,occurred_on::text AS "occurredOn"
                FROM fr_customer_follow WHERE company_id=? AND id=? AND contact_kind='VISIT'
                """;
            default -> throw new IllegalStateException("Unknown channel source");
        };
        var facts=jdbc.queryForList(evidence,post.orgId(),sourceId);
        if (facts.size()!=1) throw exception(PERF_INPUT_INVALID,"原单资料待核实");
        return Map.of("row",events.get(0),"fact",facts.get(0));
    }

    private static void authorize(PostSnapshot post,String period) {
        if (!"store".equals(post.orgType()) || !Set.of("boss","owner","finance","finance-lead").contains(post.roleCode())) {
            throw exception(PERFORMANCE_FORBIDDEN);
        }
        if (!PerfMetrics.validPeriod(period)) throw exception(PERF_PERIOD_INVALID);
    }
}
