package cn.iocoder.yudao.module.franchise.finance.dal;

import cn.iocoder.yudao.framework.common.pojo.PageParam;
import cn.iocoder.yudao.framework.common.pojo.PageResult;
import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDate;
import java.util.List;

@Mapper
public interface FinAbnormalFundMapper extends BaseMapperX<FinAbnormalFundDO> {

    record Target(String id,String type,long amountCents,String date,String counterparty,String sourceId) {}

    /** Read-only, bounded, exact-direction choices. A human must select one; amount is never an association key. */
    @Select("""
            SELECT t.id::text AS id,t.type,t.amount_cents,t.business_date::text AS date,t.counterparty,t.source_id::text AS source_id
            FROM (
                SELECT r.id,'receipt' AS type,r.amount_cents,r.received_date AS business_date,
                       COALESCE(NULLIF(r.counterparty,''),r.name) AS counterparty,NULL::bigint AS source_id,r.transaction_no,r.project_id
                FROM fr_fin_receipt r WHERE #{fund.fundDirection}='客户收款' AND r.company_id=#{fund.companyId}
                    AND r.tenant_id IN (1,#{tenant}) AND NOT r.deleted AND r.status='已登记'
                UNION ALL
                SELECT f.id,'refund',f.amount_cents,f.date,r.counterparty,r.id,f.transaction_no,r.project_id
                FROM fr_fin_refund f JOIN fr_fin_receipt r ON r.id=f.receipt_id AND r.company_id=f.company_id
                    AND r.tenant_id IN (1,#{tenant}) AND NOT r.deleted AND r.status='已登记'
                WHERE #{fund.fundDirection}='客户退款' AND f.company_id=#{fund.companyId} AND f.tenant_id IN (1,#{tenant})
                    AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL AND f.refund_direction='client'
                UNION ALL
                SELECT f.id,'refund',f.amount_cents,f.date,b.recipient,p.id,f.transaction_no,p.project_id
                FROM fr_fin_refund f JOIN fr_fin_payment p ON p.id=f.payment_id AND p.company_id=f.company_id
                    AND p.tenant_id IN (1,#{tenant}) AND NOT p.deleted AND p.status='已核实'
                LEFT JOIN fr_fin_payable b ON b.id=p.payable_id AND b.company_id=p.company_id AND NOT b.deleted AND b.tenant_id IN (1,#{tenant})
                WHERE #{fund.fundDirection}='支出退回' AND f.company_id=#{fund.companyId} AND f.tenant_id IN (1,#{tenant})
                    AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL AND f.refund_direction='expense'
            ) t
            WHERE t.amount_cents=#{fund.amountCents} AND (#{fund.transactionNo}::text IS NULL OR t.transaction_no=#{fund.transactionNo})
                AND (#{fund.relatedProjectId}::bigint IS NULL OR t.project_id=#{fund.relatedProjectId})
                AND (#{beforeId}::bigint IS NULL OR t.id < #{beforeId})
                AND NOT EXISTS (SELECT 1 FROM fr_fin_abnormal_fund a WHERE a.company_id=#{fund.companyId} AND a.status='已关联'
                    AND a.linked_type=t.type AND a.linked_id=t.id)
            ORDER BY t.id DESC LIMIT 21
            """)
    List<Target> targets(@Param("fund") FinAbnormalFundDO fund,@Param("tenant") Long tenant,@Param("beforeId") Long beforeId);

    default List<FinAbnormalFundDO> pendingOriginals(Long companyId,Long tenantId) {
        if (tenantId==null) return List.of();
        return selectList(new LambdaQueryWrapperX<FinAbnormalFundDO>()
                .eq(FinAbnormalFundDO::getCompanyId,companyId)
                .eq(FinAbnormalFundDO::getStatus,FinAbnormalFundDO.STATUS_PENDING_LINK)
                .in(FinAbnormalFundDO::getTenantId,1L,tenantId).apply("NOT deleted")
                .apply("EXISTS (SELECT 1 FROM system_dept d WHERE d.id={0} AND d.tenant_id={1} AND d.status=0 AND d.deleted=0)",companyId,tenantId)
                .orderByDesc(FinAbnormalFundDO::getCreateTime).orderByDesc(FinAbnormalFundDO::getId));
    }

    default List<FinAbnormalFundDO> selectByCompany(Long companyId, String status, boolean datePendingOnly) {
        return selectList(new LambdaQueryWrapperX<FinAbnormalFundDO>()
                .eq(FinAbnormalFundDO::getCompanyId, companyId)
                .eqIfPresent(FinAbnormalFundDO::getStatus, status)
                // 日期待核单列待归月（M08-T05 契约）：business_date IS NULL
                .isNull(datePendingOnly, FinAbnormalFundDO::getBusinessDate)
                .orderByDesc(FinAbnormalFundDO::getCreateTime).orderByDesc(FinAbnormalFundDO::getId));
    }

    /** Web 财务核对页只读分页：datePendingOnly 沿用旧端点「businessDate IS NULL」单列待归月语义。 */
    default PageResult<FinAbnormalFundDO> selectPage(PageParam page, Long companyId, String status,
                                                     boolean datePendingOnly, LocalDate businessDateFrom,
                                                     LocalDate businessDateTo, String keyword) {
        LambdaQueryWrapperX<FinAbnormalFundDO> query = new LambdaQueryWrapperX<FinAbnormalFundDO>()
                .eq(FinAbnormalFundDO::getCompanyId, companyId)
                .eqIfPresent(FinAbnormalFundDO::getStatus, status)
                .geIfPresent(FinAbnormalFundDO::getBusinessDate, businessDateFrom)
                .leIfPresent(FinAbnormalFundDO::getBusinessDate, businessDateTo);
        // isNull 为父类方法（返回类型非 LambdaQueryWrapperX），单独调用避免中断链式
        query.isNull(datePendingOnly, FinAbnormalFundDO::getBusinessDate);
        if (keyword != null && !keyword.isBlank()) {
            String kw = keyword.trim();
            query.and(q -> q.like(FinAbnormalFundDO::getCounterparty, kw)
                    .or().like(FinAbnormalFundDO::getStageOrCategory, kw)
                    .or().like(FinAbnormalFundDO::getTransactionNo, kw)
                    .or().like(FinAbnormalFundDO::getReason, kw));
        }
        return selectPage(page, query.orderByDesc(FinAbnormalFundDO::getCreateTime).orderByDesc(FinAbnormalFundDO::getId));
    }
}
