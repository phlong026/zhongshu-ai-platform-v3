package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import java.util.List;

/** A cost-authorized project may read receipt basis, not suppliers, payments or bank data. */
public interface MaterialBudgetCostPort {
    record Cost(String materialId, String planId, String name, String spec, String unit, String received,
                String receipts, String returns, String grossCents, String reductionCents, String actualCents,
                boolean pendingReturn, String issue) {}
    List<Cost> read(PostSnapshot authorizedPost, long projectId);
}
