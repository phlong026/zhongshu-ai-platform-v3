package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinFlowReadService;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/workbench")
public class FinFlowReadController {
    private final FinFlowReadService flows;
    private final CurrentPost current;

    public FinFlowReadController(FinFlowReadService flows, CurrentPost current) {
        this.flows = flows;
        this.current = current;
    }

    @GetMapping("/flows")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<FinFlowReadService.FlowPage> flows(
            @RequestParam(defaultValue = "1") int pageNo,
            @RequestParam(defaultValue = "20") int pageSize,
            @RequestParam(required = false) String month,
            @RequestParam(required = false) String keyword,
            @RequestParam(defaultValue = "all") String direction,
            @RequestParam(required = false) String sourceKind,
            @RequestParam(required = false) Long sourceId,
            @RequestParam(required = false) String revision) {
        return success(flows.page(current.require(), month, keyword, direction, sourceKind, sourceId,
                pageNo, pageSize, revision));
    }

    @GetMapping("/flow-summary")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<FinFlowReadService.FlowSummary> summary(@RequestParam(required = false) String month) {
        return success(flows.summary(current.require(), month));
    }
}
