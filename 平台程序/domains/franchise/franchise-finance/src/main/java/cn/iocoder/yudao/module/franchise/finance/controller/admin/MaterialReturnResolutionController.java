package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/material-returns")
public class MaterialReturnResolutionController {
    private final CurrentPost post;
    private final MaterialReturnResolutionService service;

    public MaterialReturnResolutionController(CurrentPost post,MaterialReturnResolutionService service) {
        this.post=post;
        this.service=service;
    }

    @GetMapping("/for-supply/{supplyId}")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<MaterialReturnResolutionService.ReturnPage> forSupply(@PathVariable long supplyId,
            @RequestParam(defaultValue="1") int page) {
        return success(service.forSupply(post.require(),supplyId,page));
    }

    @GetMapping("/{movementId}")
    @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<MaterialReturnResolutionService.Detail> detail(@PathVariable long movementId) {
        return success(service.detail(post.require(),movementId));
    }

    @PostMapping("/{movementId}/confirm")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<MaterialReturnResolutionService.Result> confirm(@PathVariable long movementId,
            @RequestHeader("Idempotency-Key") String key,@RequestBody MaterialReturnResolutionService.Confirmation command) {
        return success(service.confirm(post.require(),movementId,key,command));
    }

    @PostMapping("/{movementId}/reopen")
    @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<MaterialReturnResolutionService.Result> reopen(@PathVariable long movementId,
            @RequestHeader("Idempotency-Key") String key,@RequestBody MaterialReturnResolutionService.Reopen command) {
        return success(service.reopen(post.require(),movementId,key,command));
    }
}
