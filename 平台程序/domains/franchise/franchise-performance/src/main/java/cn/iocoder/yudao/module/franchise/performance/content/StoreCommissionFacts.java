package cn.iocoder.yudao.module.franchise.performance.content;

import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/** Only a verified formal signature after a previously saved rate qualifies for automatic rules. */
final class StoreCommissionFacts {
    private StoreCommissionFacts() {}

    record Source(String rateId, int businessBps, int engineeringBps, String signerId, String managerId) {}
    record Claim(String key, String label, long amountCents, String receiptId) {}

    static boolean enabled(JdbcTemplate jdbc,long org) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_perf_store_commission_rate WHERE company_id=?)",
                Boolean.class,org));
    }

    static Map<String,Source> sources(JdbcTemplate jdbc, long org, Long contractId) {
        if (!enabled(jdbc,org)) return Map.of();
        return jdbc.query("""
            SELECT c.id, r.id AS policy_id,r.business_bps,r.engineering_bps,
              CASE WHEN sign.actor_role_code IN ('sales','sales-lead')
                        AND sign.actor_user_id=c.author_user_id THEN sign.actor_user_id END AS signer_id,
              (SELECT CASE WHEN count(*)=1 THEN min(p.manager_user_id) END FROM fr_eng_project p
                WHERE p.company_id=c.company_id AND p.sale_contract_id=c.id AND p.parent_project_id IS NULL) AS manager_id
            FROM fr_sale_contract c
            JOIN LATERAL (
                SELECT CASE WHEN count(*)=1 THEN min(actor_user_id) END AS actor_user_id,
                    CASE WHEN count(*)=1 THEN min(actor_role_code) END AS actor_role_code,
                    CASE WHEN count(*)=1 THEN min(occurred_at) END AS occurred_at
                FROM pf_command_event
                WHERE org_id=c.company_id AND domain='franchise' AND aggregate_type='fr-sale-contract'
                    AND aggregate_id=c.id AND command='sale-contract-sign'
            ) sign ON TRUE
            JOIN LATERAL (
                SELECT id,business_bps,engineering_bps FROM fr_perf_store_commission_rate
                WHERE company_id=c.company_id AND effective_at <= sign.occurred_at
                ORDER BY revision DESC LIMIT 1
            ) r ON TRUE
            WHERE c.company_id=? AND (?::bigint IS NULL OR c.id=?) AND NOT c.deleted AND c.status='SIGNED'
            """,(rs,i)->Map.entry(rs.getString("id"),new Source(rs.getString("policy_id"),rs.getInt("business_bps"),
                    rs.getInt("engineering_bps"),rs.getString("signer_id"),rs.getString("manager_id"))),
                org,contractId,contractId).stream().collect(Collectors.toMap(Map.Entry::getKey,Map.Entry::getValue));
    }

    static boolean reservesProject(JdbcTemplate jdbc, long org, long projectId) {
        if (!enabled(jdbc,org)) return false;
        var contractIds=jdbc.queryForList("""
            SELECT c.id FROM fr_eng_project p JOIN fr_sale_contract c ON c.company_id=p.company_id
             AND (p.sale_contract_id=c.id OR p.sale_contract_id IS NULL AND p.customer_id=c.customer_id)
            WHERE p.company_id=? AND p.id=? AND c.status='SIGNED' AND NOT c.deleted
            """,Long.class,org,projectId);
        for (var contractId:contractIds) {
            // Customer fallback may prevent a duplicate entry; it is never proof to grant one.
            var byContract=sources(jdbc,org,contractId).get(contractId.toString());
            if (byContract==null || byContract.businessBps()==0 && byContract.engineeringBps()==0) continue;
            var contract=ContractCommissionFacts.read(jdbc,org,contractId,true).stream().findFirst().orElse(null);
            if (contract!=null && !contract.historical()) return true;
        }
        return false;
    }

    static List<Claim> eligible(ContractCommissionFacts.Contract c, boolean engineering, int bps, long total) {
        if (!engineering) return c.receipts().stream().map(r -> new Claim("receipt:"+r.receiptId(),"到账原单 "+r.receiptId(),
                ContractCommissionService.share(r.amountCents()-r.refundedCents(),bps,10000),r.receiptId())).toList();
        if (!c.toppingPaid() || total<=0) return List.of();
        var first=new Claim("topping","封顶验收提成（50%）",total/2,null);
        if (c.delivered() && c.net(null)==c.signedCents())
            return List.of(first,new Claim("delivery","工程交付提成（50%）",total-first.amountCents(),null));
        return List.of(first);
    }
}
