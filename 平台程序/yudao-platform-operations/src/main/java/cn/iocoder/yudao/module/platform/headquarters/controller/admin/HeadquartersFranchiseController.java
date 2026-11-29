package cn.iocoder.yudao.module.platform.headquarters.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.platform.headquarters.HeadquartersFranchiseService;
import cn.iocoder.yudao.module.platform.headquarters.HeadquartersFranchiseModel.*;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name="总部 - 加盟商经营目录")
@RestController
@RequestMapping("/platform/headquarters/franchises")
@PreAuthorize("isAuthenticated()")
@ConditionalOnProperty(name="platform.legacy-design-bridge.enabled",havingValue="false")
public class HeadquartersFranchiseController {
    private final HeadquartersFranchiseService service;
    public HeadquartersFranchiseController(HeadquartersFranchiseService service) { this.service=service; }

    @GetMapping
    @ApiAccessLog(requestEnable=false,responseEnable=false)
    public CommonResult<Page> page(@RequestParam(required=false) Long brandId,
            @RequestParam(required=false) String regionCode,@RequestParam(required=false) String period,
            @RequestParam(required=false) String keyword,@RequestParam(required=false) String usageStatus,
            @RequestParam(required=false) String signedStatus,@RequestParam(required=false) String sort,
            @RequestParam(defaultValue="1") int pageNo,@RequestParam(defaultValue="20") int pageSize) {
        return success(service.page(new Query(brandId,regionCode,period,keyword,usageStatus,signedStatus,sort,pageNo,pageSize)));
    }
    @GetMapping("/{companyId}")
    @ApiAccessLog(requestEnable=false,responseEnable=false)
    public CommonResult<Detail> detail(@PathVariable long companyId,@RequestParam(required=false) Long brandId,
                                       @RequestParam(required=false) String period) {
        return success(service.detail(companyId,brandId,period));
    }
}
