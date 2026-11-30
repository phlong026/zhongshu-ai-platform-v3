package cn.iocoder.yudao.framework.ratelimiter.core.keyresolver.impl;

import cn.hutool.crypto.SecureUtil;
import cn.iocoder.yudao.framework.common.util.servlet.ServletUtils;
import cn.iocoder.yudao.framework.ratelimiter.core.annotation.RateLimiter;
import cn.iocoder.yudao.framework.ratelimiter.core.keyresolver.RateLimiterKeyResolver;
import jakarta.servlet.http.HttpServletRequest;
import org.aspectj.lang.JoinPoint;

import java.net.InetAddress;

/**
 * IP 级别的限流 Key 解析器，使用方法名 + 连接来源 IP，组装成一个 Key
 *
 * 为了避免 Key 过长，使用 MD5 进行“压缩”
 *
 * @author 芋道源码
 */
public class ClientIpRateLimiterKeyResolver implements RateLimiterKeyResolver {

    /**
     * 同机反向代理写入的真实客户端地址：nginx 对 API 路径固定配置
     * {@code proxy_set_header X-Real-IP $remote_addr}（覆盖写，客户端无法伪造）。
     */
    static final String REAL_IP_HEADER = "X-Real-IP";

    @Override
    public String resolver(JoinPoint joinPoint, RateLimiter rateLimiter) {
        String methodName = joinPoint.getSignature().toString();
        var request = ServletUtils.getRequest();
        String clientIp = request == null ? "unknown" : resolveClientIp(request);
        return SecureUtil.md5(methodName + ":" + clientIp);
    }

    /**
     * 分桶用的客户端地址。
     *
     * <p>原则不变：客户端可控的转发头不能制造新桶。直连暴露时连接对端就是客户端，一律用对端地址。
     *
     * <p>唯一的例外是连接对端为本机回环：这说明请求来自同机 nginx 的转发，此时对端地址对全部用户
     * 都是 127.0.0.1，按对端分桶等于全站共用一个配额（例如登录 30 次/分会让所有人互相挤占）。
     * 这种情况下读取 nginx 覆盖写的 {@value #REAL_IP_HEADER}。{@code X-Forwarded-For}/{@code Forwarded}
     * 仍然不参与分桶。
     */
    static String resolveClientIp(HttpServletRequest request) {
        String peer = request.getRemoteAddr();
        if (peer == null || peer.isBlank()) {
            return "unknown";
        }
        if (isLoopback(peer)) {
            String realIp = request.getHeader(REAL_IP_HEADER);
            if (realIp != null && isLiteralIp(realIp.trim())) {
                return realIp.trim();
            }
        }
        return peer;
    }

    private static boolean isLoopback(String address) {
        try {
            return InetAddress.getByName(address).isLoopbackAddress();
        } catch (Exception unavailable) {
            return false;
        }
    }

    /**
     * 只接受字面量 IP（不触发域名解析），且不含任何其他字符，避免把任意字符串写进限流 Key。
     */
    static boolean isLiteralIp(String value) {
        if (value.isEmpty() || value.length() > 45 || !value.matches("[0-9a-fA-F:.]+")) {
            return false;
        }
        try {
            InetAddress.getByName(value);
            return true;
        } catch (Exception invalid) {
            return false;
        }
    }

}
