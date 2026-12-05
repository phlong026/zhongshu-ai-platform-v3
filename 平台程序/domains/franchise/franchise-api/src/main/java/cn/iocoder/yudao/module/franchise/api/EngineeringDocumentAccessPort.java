package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

public interface EngineeringDocumentAccessPort {
    /** Returns the current signed contract only when its file is being read through the filed main project. */
    record SignedContract(long customerId, long contractId) {}
    SignedContract requireProjectFile(PostSnapshot post, long projectId, long assetId);
    void requireLegacyReferencesReadable(PostSnapshot post, long assetId);
}
