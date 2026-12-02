package cn.iocoder.yudao.module.franchise.asset.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.asset.AssetAccessService;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/commissions/{commissionId}/external-handover/versions/{version}/business-materials")
public class HandoverMaterialFileController {
    private final AssetAccessService access;
    private final AssetAccessPort assets;

    public HandoverMaterialFileController(AssetAccessService access, AssetAccessPort assets) {
        this.access = access;
        this.assets = assets;
    }

    @PostMapping("/{stepCode}/{assetId}/download-tickets")
    @PreAuthorize("@post.has('franchise:commission:query') or @post.has('franchise:engineering:query')")
    public CommonResult<AssetAccessPort.DownloadUrlView> download(@PathVariable long commissionId, @PathVariable int version,
                                                                  @PathVariable String stepCode, @PathVariable long assetId) {
        return success(assets.createHandoverMaterialDownloadUrl(access.actor(access.post()), commissionId, version, stepCode, assetId));
    }
}
