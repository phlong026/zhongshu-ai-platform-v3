package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.common.pojo.PageResult;
import cn.iocoder.yudao.module.platform.authz.service.FranchiseBrandService;
import cn.iocoder.yudao.module.platform.authz.service.FranchiseBrandService.Brand;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台组织品牌管理")
@RestController
@RequestMapping("/platform/org/brands")
@PreAuthorize("@ss.hasPermission('platform:org:onboard')")
public class FranchiseBrandController {
    public record CreateRequest(String name) { }

    private final FranchiseBrandService service;

    public FranchiseBrandController(FranchiseBrandService service) {
        this.service = service;
    }

    @GetMapping
    @Operation(summary = "分页查询本租户品牌，包含尚未开通加盟商的品牌")
    public CommonResult<PageResult<Brand>> page(@RequestParam(required = false) String keyword,
                                                @RequestParam(defaultValue = "1") int pageNo,
                                                @RequestParam(defaultValue = "20") int pageSize) {
        return success(service.page(keyword, pageNo, pageSize));
    }

    @GetMapping("/{brandId}")
    @Operation(summary = "查询本租户品牌")
    public CommonResult<Brand> detail(@PathVariable long brandId) {
        return success(service.get(brandId));
    }

    @PostMapping
    @Operation(summary = "在本租户新建品牌")
    public CommonResult<Brand> create(@RequestBody CreateRequest req) {
        return success(service.create(req.name()));
    }
}
