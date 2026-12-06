package cn.iocoder.yudao.module.franchise.api;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

public interface EngineeringDocumentAccessPort {
    /** Non-null contractId identifies the signed original. Other references retain their separate file permissions. */
    record Reference(Long customerId, Long contractId, boolean projectContract, Long settlementUploader) {
        public Reference(Long customerId, Long contractId, boolean projectContract) {
            this(customerId, contractId, projectContract, null);
        }
    }
    Reference requireProjectFile(PostSnapshot post, long projectId, long assetId);
    java.util.List<Long> readableLegacyProjects(PostSnapshot post, long assetId);
}
