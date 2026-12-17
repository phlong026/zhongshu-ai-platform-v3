package cn.iocoder.yudao.module.franchise.performance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.performance.content.EngineeringHomePeriodService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/home/engineering-period")
@PreAuthorize("@post.has('franchise:performance:query') && @post.has('franchise:engineering:query')")
public class EngineeringHomePeriodController {
    private final CurrentPost current;
    private final EngineeringHomePeriodService service;

    public EngineeringHomePeriodController(CurrentPost current, EngineeringHomePeriodService service) {
        this.current = current;
        this.service = service;
    }

    @GetMapping
    public CommonResult<?> home(@RequestParam(defaultValue = "month") String range) {
        return success(service.home(current.require(), range));
    }

    @GetMapping("/current")
    public CommonResult<?> current() {
        return success(service.current(current.require()));
    }

    @GetMapping("/metrics/{key}")
    public CommonResult<?> detail(@PathVariable String key, @RequestParam String range, @RequestParam String asOf,
                                  @RequestParam(defaultValue = "1") int page) {
        return success(service.detail(current.require(), range, asOf, key, page));
    }

    @GetMapping("/metrics/{key}/record")
    public CommonResult<?> record(@PathVariable String key, @RequestParam String range, @RequestParam String asOf,
                                  @RequestParam long projectId, @RequestParam long id,
                                  @RequestParam(required = false) Long contractId,
                                  @RequestParam(required = false) Integer planVersion) {
        return success(service.record(current.require(), range, asOf, key, projectId, id, contractId, planVersion));
    }
}
