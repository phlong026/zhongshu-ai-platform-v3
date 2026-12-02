package cn.iocoder.yudao.module.franchise.commission.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.commission.DirectCustomerHandoverService;
import cn.iocoder.yudao.module.franchise.commission.DirectCustomerHandoverModel.*;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise")
public class DirectCustomerHandoverController {
    private static final String BASE="/customers/{id}/engineering-handover";
    private static final String READ="@post.has('franchise:customer:query') or @post.has('franchise:commission:query') or @post.has('franchise:engineering:query')";
    private static final String SUBMIT="@post.has('franchise:customer:write') or @post.has('franchise:commission:submit')";
    private final DirectCustomerHandoverService service;
    private final CurrentPost posts;
    public DirectCustomerHandoverController(DirectCustomerHandoverService service,CurrentPost posts) {this.service=service;this.posts=posts;}

    @GetMapping(BASE) @PreAuthorize(READ)
    public CommonResult<View> get(@PathVariable long id){return success(service.get(posts.require(),id));}
    @GetMapping(BASE+"/receivers") @PreAuthorize(SUBMIT)
    public CommonResult<List<Receiver>> receivers(@PathVariable long id){return success(service.receivers(posts.require(),id));}
    @GetMapping("/engineering-handover/inbox") @PreAuthorize("@post.has('franchise:commission:receive')")
    public CommonResult<List<InboxItem>> inbox(){return success(service.inbox(posts.require()));}
    @PostMapping(BASE+"/submit") @PreAuthorize(SUBMIT)
    public CommonResult<View> submit(@PathVariable long id,@RequestBody Submit input,@RequestHeader("Idempotency-Key") String key){
        return success(service.submit(posts.require(),id,input,key));
    }
    @PostMapping(BASE+"/receive") @PreAuthorize("@post.has('franchise:commission:receive')")
    public CommonResult<View> receive(@PathVariable long id,@RequestBody Decision input,@RequestHeader("Idempotency-Key") String key){
        return success(service.decide(posts.require(),id,input,key,true));
    }
    @PostMapping(BASE+"/return") @PreAuthorize("@post.has('franchise:commission:receive')")
    public CommonResult<View> returnPacket(@PathVariable long id,@RequestBody Decision input,@RequestHeader("Idempotency-Key") String key){
        return success(service.decide(posts.require(),id,input,key,false));
    }
}
