package cn.iocoder.yudao.module.platform.workflow.controller.admin;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostDO;
import cn.iocoder.yudao.module.platform.workflow.message.MessageConstants;
import cn.iocoder.yudao.module.platform.workflow.message.MessageSender;
import cn.iocoder.yudao.module.platform.workflow.message.SendRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.TreeSet;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

/** 申请仅送达当前组织的管理员，核验、交接和注销仍由人工办理。 */
@RestController
@RequestMapping("/platform/account")
@RequiredArgsConstructor
@Slf4j
public class AccountClosureController {
    private final CurrentPost current;
    private final StaffPostService posts;
    private final SystemDirectory users;
    private final MessageSender sender;

    public record Request(boolean confirmed) {}
    public record Receipt(String requestId) {}

    @PostMapping("/closure-requests")
    public CommonResult<Receipt> submit(@RequestBody Request request) {
        var post = current.require();
        if (!request.confirmed()) {
            throw new ServiceException(400, "请先确认申请注销账号");
        }
        try {
            return success(notifyManager(post));
        } catch (ServiceException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            log.error("[申请注销][组织={} 任职={}] 发送失败", post.orgId(), post.postId(), ex);
            throw ex;
        }
    }

    private Receipt notifyManager(PostSnapshot post) {
        var permitted = new HashMap<String, Boolean>();
        var candidates = new TreeSet<Long>();
        for (var member : posts.listOrgPosts(post.orgId())) {
            if (member.getOrgId() == post.orgId() && member.getUserId() != post.userId()
                    && StaffPostDO.STATUS_ACTIVE.equals(member.getStatus())
                    && permitted.computeIfAbsent(member.getRoleCode(),
                            role -> users.roleHasPermission(role, "platform:org:manage"))) {
                candidates.add(member.getUserId());
            }
        }

        // 只通知一位在职管理员，按用户编号稳定选取，重试时仍命中同一条消息。
        var ids = new TreeSet<>(candidates);
        ids.add(post.userId());
        var active = new HashMap<Long, String>();
        for (var user : users.usersByIds(ids)) {
            if (user.active()) active.put(user.userId(), user.name());
        }
        var recipient = candidates.stream().filter(active::containsKey).findFirst()
                .orElseThrow(() -> new ServiceException(409, "本公司暂无其他可受理的管理员，请联系隐私政策中的客服"));
        String key = post.orgId() + ":" + post.userId() + ":" + recipient + ":" + LocalDate.now(ZoneId.of("Asia/Shanghai"));
        String description = active.getOrDefault(post.userId(), "员工") + "（任职编号 " + post.postId()
                + "）申请注销账号，请联系本人核实意愿并办理业务交接。";
        var message = sender.send(new SendRequest(recipient, post.orgId(), "account-closure",
                MessageConstants.TYPE_SYSTEM, MessageConstants.ROUTE_PRIVACY, null, "账号注销申请", description, key));
        return new Receipt(message.getId().toString());
    }
}
