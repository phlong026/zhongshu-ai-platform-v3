package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

import java.util.Set;

/** Called after the engineering caller has authorized the project summary. Returns current movement IDs only. */
public interface MaterialReturnSettlementStatusPort {
    Set<Long> effectiveSettlements(PostSnapshot authorizedPost, long projectId);
}
