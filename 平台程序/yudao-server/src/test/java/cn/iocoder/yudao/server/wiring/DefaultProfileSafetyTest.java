package cn.iocoder.yudao.server.wiring;

import cn.iocoder.yudao.module.commerce.controller.notify.WechatPayNotifyController;
import cn.iocoder.yudao.module.commerce.controller.notify.XpayNotifyController;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.core.io.ClassPathResource;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 默认配置不得激活任何 profile：local 开启了 mock 登录，漏配 profile 的部署会让固定令牌成为超管。
 */
class DefaultProfileSafetyTest {

    @Test
    void baseConfigurationDoesNotActivateAnyProfile() throws Exception {
        List<PropertySource<?>> sources = new YamlPropertySourceLoader()
                .load("application", new ClassPathResource("application.yaml"));

        for (PropertySource<?> source : sources) {
            assertThat(source.getProperty("spring.profiles.active")).as(source.getName()).isNull();
            assertThat(source.getProperty("spring.profiles.default")).as(source.getName()).isNull();
        }
    }

    @Test
    void mockLoginIsOnlyEnabledInTheLocalProfile() throws Exception {
        for (String profile : List.of("application.yaml", "application-pg.yaml", "application-prod.yaml",
                "application-zsdev.yaml", "application-dev.yaml")) {
            ClassPathResource resource = new ClassPathResource(profile);
            if (!resource.exists()) {
                continue;
            }
            for (PropertySource<?> source : new YamlPropertySourceLoader().load(profile, resource)) {
                assertThat(source.getProperty("yudao.security.mock-enable")).as(profile).isNotEqualTo(true);
            }
        }
    }

    @Test
    void legacyCommerceNotificationsStayClosedUnlessTheSelectedProfileOrEnvironmentEnablesThem() throws Exception {
        for (Class<?> controller : List.of(WechatPayNotifyController.class, XpayNotifyController.class)) {
            String lookup = controller.getDeclaredField("notifyEnabled").getAnnotation(Value.class).value();
            assertThat(new MockEnvironment().resolveRequiredPlaceholders(lookup)).isEqualTo("false");
            assertThat(notificationSetting("pg", lookup, null)).isEqualTo("false");
            assertThat(notificationSetting("pg", lookup, "true")).isEqualTo("true");
            assertThat(notificationSetting("zsdev", lookup, null)).isEqualTo("true");
            assertThat(notificationSetting("zsdev", lookup, "false")).isEqualTo("false");
        }
    }

    private static String notificationSetting(String profile, String lookup, String override) throws Exception {
        MockEnvironment env = new MockEnvironment();
        for (PropertySource<?> source : new YamlPropertySourceLoader()
                .load(profile, new ClassPathResource("application-" + profile + ".yaml"))) {
            env.getPropertySources().addLast(source);
        }
        if (override != null) {
            env.setProperty("ZS_COMMERCE_NOTIFY_ENABLED", override);
        }
        return env.resolveRequiredPlaceholders(lookup);
    }
}
