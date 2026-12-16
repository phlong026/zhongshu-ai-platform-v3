package cn.iocoder.yudao.module.franchise.asset.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.asset.AssetAccessService;
import cn.iocoder.yudao.module.franchise.asset.LocalAssetService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;

/** B 字节链路仍使用 ADMIN 登录和有效岗位；票据是附加授权，不能代替会话。 */
@RestController
@Slf4j
@RequestMapping("/franchise/assets")
@ConditionalOnProperty(name = "platform.legacy-design-bridge.enabled", havingValue = "false")
public class AssetContentController {
    private final AssetAccessService access;
    private final LocalAssetService assets;

    public AssetContentController(AssetAccessService access, LocalAssetService assets) {
        this.access = access;
        this.assets = assets;
    }

    @PutMapping("/{assetId}/content")
    public CommonResult<Boolean> upload(@PathVariable long assetId, @RequestParam String token,
                                        @RequestParam(required = false) Long offset,
                                        HttpServletRequest request) {
        var actor = access.actor(access.post());
        try {
            if (offset == null) assets.receiveUpload(actor, assetId, token, request.getInputStream());
            else assets.receiveUploadPart(actor, assetId, token, offset, request.getInputStream());
        }
        catch (IOException e) {
            log.warn("B upload request failed org={} asset={} error={}", actor.orgId(), assetId, e.getClass().getSimpleName());
            throw new cn.iocoder.yudao.framework.common.exception.ServiceException(1_071_000_001, "上传请求读取失败");
        }
        return CommonResult.success(true);
    }

    @GetMapping("/{assetId}/content")
    public void download(@PathVariable long assetId, @RequestParam String token, HttpServletResponse response) {
        assets.readDownload(access.actor(access.post()), assetId, token, (metadata, input) -> {
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader("Content-Disposition", "attachment");
            response.setContentType(metadata.mimeType());
            response.setContentLengthLong(metadata.sizeBytes());
            return input.transferTo(response.getOutputStream());
        });
    }
}
