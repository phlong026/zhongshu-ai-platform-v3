package cn.iocoder.yudao.framework.ratelimiter;

import cn.iocoder.yudao.framework.ratelimiter.core.VerifiedAccountRateLimiter;
import cn.iocoder.yudao.framework.ratelimiter.core.keyresolver.impl.*;
import cn.iocoder.yudao.framework.ratelimiter.core.redis.RateLimiterRedisDAO;
import org.aspectj.lang.JoinPoint;
import org.aspectj.lang.Signature;
import org.junit.jupiter.api.*;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.*;
import java.util.concurrent.TimeUnit;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class StableRateLimiterKeyTest {
    @AfterEach void clear() { RequestContextHolder.resetRequestAttributes(); }
    JoinPoint point() { var p=mock(JoinPoint.class);var s=mock(Signature.class);when(p.getSignature()).thenReturn(s);when(s.toString()).thenReturn("fixture-login");return p; }
    @Test void peerBucketIgnoresPayloadTokenAndForgedForwardedHeaders() {
        var p=point();var request=new MockHttpServletRequest();request.setRemoteAddr("127.0.0.7");
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
        var resolver=new ClientIpRateLimiterKeyResolver();String key=resolver.resolver(p,null);
        request.addHeader("X-Forwarded-For","198.51.100.99");request.addHeader("Forwarded","for=203.0.113.1");
        when(p.getArgs()).thenReturn(new Object[]{"new-code","rotated-token"});
        assertThat(resolver.resolver(p,null)).isEqualTo(key);verify(p,never()).getArgs();
        request.setRemoteAddr("127.0.0.8");assertThat(resolver.resolver(p,null)).isNotEqualTo(key);
    }
    // 生产拓扑是「同机 nginx → 127.0.0.1:端口」：对端地址对全部用户都是回环，按对端分桶等于全站共用一个配额。
    // 回环对端时读取 nginx 覆盖写的 X-Real-IP；直连客户端的 X-Real-IP 仍然不可信。
    String key(String peer,String... headers) {
        var request=new MockHttpServletRequest();request.setRemoteAddr(peer);
        for(int i=0;i<headers.length;i+=2) request.addHeader(headers[i],headers[i+1]);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
        return new ClientIpRateLimiterKeyResolver().resolver(point(),null);
    }
    @Test void loopbackProxyPeerBucketsByTheRealIpNginxWrites() {
        assertThat(key("127.0.0.1","X-Real-IP","198.51.100.10")).isNotEqualTo(key("127.0.0.1","X-Real-IP","198.51.100.11"));
        assertThat(key("127.0.0.1","X-Real-IP","198.51.100.10")).isEqualTo(key("::ffff:127.0.0.1","X-Real-IP","198.51.100.10"));
        assertThat(key("0:0:0:0:0:0:0:1","X-Real-IP","198.51.100.10")).isEqualTo(key("127.0.0.1","X-Real-IP","198.51.100.10"));
        // 回环对端但代理没给合法地址：退回对端，不把任意字符串写进 Key
        String fallback=key("127.0.0.1");
        assertThat(key("127.0.0.1","X-Real-IP","")).isEqualTo(fallback);
        assertThat(key("127.0.0.1","X-Real-IP","not-an-ip")).isEqualTo(fallback);
        assertThat(key("127.0.0.1","X-Real-IP","198.51.100.10:8080")).isEqualTo(fallback);
        assertThat(key("127.0.0.1","X-Real-IP","evil.example")).isEqualTo(fallback);
        // 其余转发头即使来自回环对端也不参与分桶
        assertThat(key("127.0.0.1","X-Forwarded-For","198.51.100.99","Forwarded","for=203.0.113.1")).isEqualTo(fallback);
    }
    @Test void directlyExposedPeerIgnoresClientSuppliedRealIp() {
        String direct=key("203.0.113.50");
        assertThat(key("203.0.113.50","X-Real-IP","198.51.100.99")).isEqualTo(direct);
        assertThat(key("203.0.113.51","X-Real-IP","203.0.113.50")).isNotEqualTo(direct);
    }
    @Test void defaultAndSecurityUserBucketsDoNotDependOnRequestArguments() {
        var p=point();var global=new DefaultRateLimiterKeyResolver();var user=new UserRateLimiterKeyResolver();
        String a=global.resolver(p,null),b=user.resolver(p,null);when(p.getArgs()).thenReturn(new Object[]{"another"});
        assertThat(global.resolver(p,null)).isEqualTo(a);assertThat(user.resolver(p,null)).isEqualTo(b);verify(p,never()).getArgs();
    }
    @Test void verifiedAccountLimitSurvivesBearerRotationAndIsolatesAccountsAndOperations() {
        var dao=mock(RateLimiterRedisDAO.class);when(dao.tryAcquire(anyString(),anyInt(),anyInt(),any())).thenReturn(true);
        var limiter=new VerifiedAccountRateLimiter(dao);limiter.check("price",901,10,60);limiter.check("price",901,10,60);
        limiter.check("price",902,10,60);limiter.check("redemption",901,10,60);
        var captor=org.mockito.ArgumentCaptor.forClass(String.class);verify(dao,times(4)).tryAcquire(captor.capture(),eq(10),eq(60),eq(TimeUnit.SECONDS));
        var keys=captor.getAllValues();assertThat(keys.get(0)).isEqualTo(keys.get(1)).isNotEqualTo(keys.get(2)).isNotEqualTo(keys.get(3));
        when(dao.tryAcquire(anyString(),anyInt(),anyInt(),any())).thenReturn(false);
        assertThatThrownBy(()->limiter.check("price",901,10,60)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(()->limiter.check("price",0,10,60)).isInstanceOf(IllegalArgumentException.class);
    }
}
