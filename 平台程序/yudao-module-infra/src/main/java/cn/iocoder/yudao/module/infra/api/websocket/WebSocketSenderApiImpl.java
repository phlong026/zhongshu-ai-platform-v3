package cn.iocoder.yudao.module.infra.api.websocket;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.exception.enums.GlobalErrorCodeConstants;
import cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil;
import cn.iocoder.yudao.framework.websocket.core.sender.WebSocketMessageSender;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * WebSocket 发送器的 API 实现类
 *
 * @author 芋道源码
 */
@Component
@Slf4j
public class WebSocketSenderApiImpl implements WebSocketSenderApi {

    @SuppressWarnings("SpringJavaAutowiredFieldsWarningInspection")
    @Autowired(required = false) // 由于 yudao.websocket.enable 配置项，可以关闭 WebSocket 的功能，所以这里只能不强制注入
    private WebSocketMessageSender webSocketMessageSender;

    /**
     * [审计 raw/02 补充，Codex 评审 D3] WebSocket 关闭时上游原来是 NPE 500；改为明确的 501，
     * 调用方（公告推送等管理动作）得到可理解的原因。
     */
    private WebSocketMessageSender sender() {
        if (webSocketMessageSender == null) {
            log.warn("[sendWebSocket][WebSocket 通道未启用（yudao.websocket.enable=false），消息未发送]");
            throw ServiceExceptionUtil.exception0(
                    GlobalErrorCodeConstants.NOT_IMPLEMENTED.getCode(), "WebSocket 通道未启用，无法推送");
        }
        return webSocketMessageSender;
    }

    @Override
    public void send(Integer userType, Long userId, String messageType, String messageContent) {
        sender().send(userType, userId, messageType, messageContent);
    }

    @Override
    public void send(Integer userType, String messageType, String messageContent) {
        sender().send(userType, messageType, messageContent);
    }

    @Override
    public void send(String sessionId, String messageType, String messageContent) {
        sender().send(sessionId, messageType, messageContent);
    }

}
