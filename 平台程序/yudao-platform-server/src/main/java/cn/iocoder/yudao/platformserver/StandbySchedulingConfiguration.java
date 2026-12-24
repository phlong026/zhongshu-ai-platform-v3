package cn.iocoder.yudao.platformserver;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.support.BeanDefinitionRegistry;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.data.redis.stream.StreamMessageListenerContainer;
import org.springframework.scheduling.annotation.ScheduledAnnotationBeanPostProcessor;
import org.springframework.scheduling.config.TaskManagementConfigUtils;

/** The temporary HTTP instance must never run the primary's background jobs. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "zhongshu.release.standby", havingValue = "true")
class StandbySchedulingConfiguration {

    private static final Logger log = LoggerFactory.getLogger(StandbySchedulingConfiguration.class);

    @Bean
    static BeanFactoryPostProcessor disableStandbyScheduling(Environment environment) {
        return factory -> {
            if (environment.getProperty("spring.quartz.auto-startup", Boolean.class, true)) {
                throw new IllegalStateException("Standby requires spring.quartz.auto-startup=false");
            }
            // The application and framework starters all import @EnableScheduling.
            // Remove their shared processor before Spring wires any @Scheduled beans.
            BeanDefinitionRegistry registry = (BeanDefinitionRegistry) factory;
            registry.removeBeanDefinition(TaskManagementConfigUtils.SCHEDULED_ANNOTATION_PROCESSOR_BEAN_NAME);
            if (factory.getBeanNamesForType(ScheduledAnnotationBeanPostProcessor.class, true, false).length != 0) {
                throw new IllegalStateException("Unexpected standby scheduling processor");
            }
            // Redis MQ registers subscriptions in its factory / init method, before readiness.
            if (factory.getBeanNamesForType(RedisMessageListenerContainer.class, true, false).length != 0
                    || factory.getBeanNamesForType(StreamMessageListenerContainer.class, true, false).length != 0) {
                throw new IllegalStateException("Unexpected standby Redis consumer");
            }
        };
    }

    @EventListener(ApplicationReadyEvent.class)
    void confirmStandby() {
        log.info("ZHONGSHU_STANDBY_SCHEDULING_DISABLED");
    }
}
