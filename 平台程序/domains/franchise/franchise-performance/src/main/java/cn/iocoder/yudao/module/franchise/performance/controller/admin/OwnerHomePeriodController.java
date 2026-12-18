package cn.iocoder.yudao.module.franchise.performance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.performance.content.BusinessHomePeriod;
import cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/home/owner-period")
@PreAuthorize("@post.has('franchise:performance:query')")
public class OwnerHomePeriodController {
    private final CurrentPost current;
    private final HomeMetricsService service;

    public OwnerHomePeriodController(CurrentPost current,HomeMetricsService service) {
        this.current=current;
        this.service=service;
    }

    @GetMapping
    public CommonResult<?> home(@RequestParam String range,@RequestParam String asOf,
                                @RequestParam(defaultValue="false") boolean includeCurrent,
                                @RequestParam(required=false) String department) {
        return success(service.ownerHome(current.require(),BusinessHomePeriod.anchored(range,asOf),includeCurrent,department));
    }

    @GetMapping("/metrics/{key}")
    public CommonResult<?> detail(@PathVariable String key,@RequestParam String range,@RequestParam String asOf,
                                  @RequestParam(defaultValue="1") int page) {
        return success(service.ownerDetail(current.require(),BusinessHomePeriod.anchored(range,asOf),key,page));
    }

    @GetMapping("/metrics/{key}/record")
    public CommonResult<?> record(@PathVariable String key,@RequestParam String range,@RequestParam String asOf,
                                  @RequestParam String type,@RequestParam long id,
                                  @RequestParam(required=false) Long contractId,@RequestParam(required=false) Integer planVersion,
                                  @RequestParam(required=false) Long projectId) {
        return success(service.ownerRecord(current.require(),BusinessHomePeriod.anchored(range,asOf),key,type,id,contractId,planVersion,projectId));
    }
}
