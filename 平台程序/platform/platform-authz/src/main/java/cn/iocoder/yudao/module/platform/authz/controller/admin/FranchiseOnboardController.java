package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.authz.service.FranchiseBrandService;
import cn.iocoder.yudao.module.platform.authz.service.FranchiseOnboardService;
import cn.iocoder.yudao.module.platform.org.FranchiseAccountNaming;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.Resource;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpHeaders;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台 - 加盟商账号开通")
@RestController
@RequestMapping("/platform/org")
@Validated
public class FranchiseOnboardController {
    @Resource private FranchiseOnboardService service;
    @Resource private FranchiseBrandService brands;

    @org.springframework.web.bind.annotation.ExceptionHandler(IllegalArgumentException.class)
    public CommonResult<Object> invalidNaming(IllegalArgumentException error) {
        return CommonResult.error(400,error.getMessage());
    }

    public record PreviewRequest(@Size(max=40) String brand,
                                 Long brandId,
                                 @NotBlank @Size(max=40) String province,
                                 @NotBlank @Size(max=40) String city,
                                 @NotBlank @Size(max=20) String area,
                                 @NotBlank @Size(max=20) String adminName,
                                 @Size(max=80) String areaPinyin, @Size(max=80) String ownerPinyin,
                                 @Size(max=30) String customOrgName,
                                 @Size(max=100) List<String> brandIds) { }
    public record OnboardRequest(@Size(max=40) String brand,
                                 Long brandId,
                                 @NotBlank @Size(max=40) String province,
                                 @NotBlank @Size(max=40) String city,
                                 @NotBlank @Size(max=20) String area,
                                 @NotBlank @Size(max=20) String adminName,
                                 @NotBlank @Pattern(regexp="1\\d{10}") String adminMobile,
                                 @Size(max=80) String areaPinyin, @Size(max=80) String ownerPinyin,
                                 @Size(max=500) String remark, @Pattern(regexp="[0-9]{6}") String districtCode,
                                 @Size(max=30) String customOrgName,
                                 @Size(max=100) List<String> brandIds) { }

    @org.springframework.web.bind.annotation.GetMapping("/franchise-districts")
    @PreAuthorize("@ss.hasPermission('platform:org:onboard')")
    public CommonResult<java.util.List<FranchiseOnboardService.District>> districts(
            @org.springframework.web.bind.annotation.RequestParam String province,
            @org.springframework.web.bind.annotation.RequestParam String city) {
        return success(service.districts(province,city));
    }

    @PostMapping("/franchise-preview")
    @Operation(summary = "预览加盟商名称与可用账号；最终账号以正式开通响应为准")
    @PreAuthorize("@ss.hasPermission('platform:org:onboard')")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<FranchiseOnboardService.Preview> preview(@Valid @RequestBody PreviewRequest req) {
        var selection = resolveBrands(req.brandId(), req.brand(), req.brandIds());
        return success(service.preview(selection.name(), req.province(), req.city(), req.area(), req.adminName(),
                req.areaPinyin(), req.ownerPinyin(), selection.primaryId(), req.customOrgName(),
                selection.additionalIds()));
    }

    @PostMapping("/franchise-onboard")
    @Operation(summary = "开通加盟商组织及同一用户的老板身份；仅新用户返回一次初始密码")
    @PreAuthorize("@ss.hasPermission('platform:org:onboard')")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<FranchiseOnboardService.Result> onboard(@Valid @RequestBody OnboardRequest req,
                                                                 HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        var selection = resolveBrands(req.brandId(), req.brand(), req.brandIds());
        return success(service.onboardWithDistrict(selection.name(), req.province(), req.city(), req.area(),
                req.adminName(), req.adminMobile(), req.areaPinyin(), req.ownerPinyin(), req.remark(),
                SecurityFrameworkUtils.getLoginUserId(), req.districtCode(), selection.primaryId(),
                req.customOrgName(), selection.additionalIds()));
    }

    private record BrandSelection(String name, Long primaryId, List<Long> additionalIds) { }

    private BrandSelection resolveBrands(Long brandId, String brand, List<String> brandIds) {
        var selectedIds = FranchiseBrandService.parseBrandIds(brandIds);
        Long primaryId = selectedIds.isEmpty() ? brandId : selectedIds.get(0);
        if (brandId != null && !brandId.equals(primaryId)) {
            throw new ServiceException(400, "当前品牌须为首选品牌");
        }
        if (primaryId == null) return new BrandSelection(brand, null, List.of());
        String selected = brands.get(primaryId).name();
        String submitted = FranchiseAccountNaming.cleanDisplayName(brand);
        if (!submitted.isEmpty() && !selected.equals(submitted)) {
            throw new ServiceException(400, "提交的品牌与当前品牌不一致");
        }
        return new BrandSelection(selected, primaryId,
                selectedIds.isEmpty() ? List.of() : selectedIds.subList(1, selectedIds.size()));
    }
}
