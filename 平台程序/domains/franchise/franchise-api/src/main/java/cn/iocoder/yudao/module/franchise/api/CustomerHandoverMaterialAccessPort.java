package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

/** Membership in the submitted customer handover and the actor's present access to that version. */
public interface CustomerHandoverMaterialAccessPort {
    void requireBusinessMaterial(PostSnapshot actor, long customerId, int version, String stepCode, long assetId);
}
