package cn.iocoder.yudao.platformserver;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.data.redis.stream.StreamMessageListenerContainer;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.annotation.ScheduledAnnotationBeanPostProcessor;

import static org.assertj.core.api.Assertions.assertThat;

class StandbySchedulingConfigurationTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withPropertyValues("spring.quartz.auto-startup=false")
            .withUserConfiguration(BackgroundJobs.class, FrameworkScheduler.class, StandbySchedulingConfiguration.class);

    @Test
    void ordinaryInstanceKeepsItsScheduledTasks() {
        runner.run(context -> assertThat(context.getBean(ScheduledAnnotationBeanPostProcessor.class)
                .getScheduledTasks()).hasSize(1));
    }

    @Test
    void standbyDoesNotRegisterTasksEvenWhenAnotherConfigurationEnablesScheduling() {
        runner.withPropertyValues("zhongshu.release.standby=true").run(context -> {
            assertThat(context).hasSingleBean(BackgroundJobs.class);
            assertThat(context).doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class);
        });
    }

    @Test
    void refusesStandbyIfQuartzIsAllowedToStart() {
        runner.withPropertyValues("zhongshu.release.standby=true", "spring.quartz.auto-startup=true")
                .run(context -> assertThat(context.getStartupFailure()).hasMessageContaining("spring.quartz.auto-startup"));
    }

    @Test
    void refusesStandbyWithAnIndependentScheduledProcessor() {
        runner.withPropertyValues("zhongshu.release.standby=true")
                .withBean("otherScheduler", ScheduledAnnotationBeanPostProcessor.class)
                .run(context -> assertThat(context.getStartupFailure()).hasMessageContaining("scheduling processor"));
    }

    @Test
    void refusesRedisConsumersBeforeTheyCanSubscribeDuringInitialization() {
        for (Class<?> consumer : new Class<?>[]{RedisMessageListenerContainer.class, StreamMessageListenerContainer.class}) {
            runner.withPropertyValues("zhongshu.release.standby=true")
                    .withBean("consumer", consumer, () -> {
                        throw new AssertionError("Standby must reject the consumer before construction");
                    })
                    .run(context -> assertThat(context.getStartupFailure()).hasMessageContaining("Redis consumer"));
        }
    }

    @EnableScheduling
    static class BackgroundJobs {
        @Scheduled(fixedDelay = 3600000, initialDelay = 3600000)
        public void poll() {
            throw new AssertionError("No job should fire during context creation");
        }
    }

    @EnableScheduling
    static class FrameworkScheduler {
    }
}
