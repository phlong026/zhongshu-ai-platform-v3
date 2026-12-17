package cn.iocoder.yudao.module.franchise.engineering.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.engineering.EngineeringPermissions;
import cn.iocoder.yudao.module.franchise.engineering.content.EngMaterialBudgetService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/engineering/{id}/material-budget")
public class EngMaterialBudgetController {
    private final CurrentPost currentPost;
    private final EngMaterialBudgetService budgets;

    public EngMaterialBudgetController(CurrentPost currentPost, EngMaterialBudgetService budgets) {
        this.currentPost=currentPost;
        this.budgets=budgets;
    }

    @GetMapping
    @PreAuthorize("@post.has('" + EngineeringPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> detail(@PathVariable long id) {
        return success(budgets.detail(currentPost.require(),id));
    }

    @GetMapping("/quote")
    @PreAuthorize("@post.has('" + EngineeringPermissions.WRITE + "')")
    public CommonResult<List<EngMaterialBudgetService.Line>> quote(@PathVariable long id) {
        return success(budgets.quote(currentPost.require(),id));
    }

    @PostMapping
    @PreAuthorize("@post.has('" + EngineeringPermissions.WRITE + "')")
    public CommonResult<Long> save(@PathVariable long id, @RequestBody EngMaterialBudgetService.Command input,
                                    @RequestHeader("Idempotency-Key") String key) {
        return success(budgets.save(currentPost.require(),id,input,key));
    }
}
