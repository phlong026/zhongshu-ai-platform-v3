package cn.iocoder.yudao.module.franchise.performance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.franchise.performance.content.HomeTeamService;
import io.swagger.v3.oas.annotations.Operation;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/home/team")
@PreAuthorize("@post.has('franchise:performance:query')")
public class HomeTeamController {
    private final CurrentPost current;
    private final HomeTeamService team;
    public HomeTeamController(CurrentPost current, HomeTeamService team) {this.current=current; this.team=team;}

    @GetMapping
    public CommonResult<?> team(@RequestParam String area, @RequestParam String period) {
        return success(team.members(current.require(),area,period));
    }
    @GetMapping("/{userId}")
    public CommonResult<?> records(@PathVariable long userId,@RequestParam String area,@RequestParam String period,
                                   @RequestParam String kind,@RequestParam(defaultValue="1") int page) {
        return success(team.records(current.require(),area,period,userId,kind,page));
    }
    @GetMapping("/focus")
    @Operation(summary = "客户跟进与重点项目",
            description = "工程重点项目（area=engineering）的 actual_start_at 为实际开工日期，格式 YYYY-MM-DD，未登记时为 null。")
    public CommonResult<?> focus(@RequestParam String area,@RequestParam String period,@RequestParam(defaultValue="1") int page) {
        return success(team.focus(current.require(),area,period,page));
    }
}
