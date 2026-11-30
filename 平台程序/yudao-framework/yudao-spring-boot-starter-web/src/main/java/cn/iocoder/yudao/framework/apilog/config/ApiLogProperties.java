package cn.iocoder.yudao.framework.apilog.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * API 日志的配置属性
 */
@ConfigurationProperties(prefix = "yudao.access-log")
@Data
public class ApiLogProperties {

    /**
     * 访问日志是否记录响应结果
     *
     * 仅对未标注 @ApiAccessLog 的接口生效（标注了的以注解为准）。记录的响应结果会脱敏，并截断到 {@link #responseMaxLength}
     */
    private boolean responseEnable = true;

    /**
     * 响应结果的最大记录长度（字符数），超出部分截断
     */
    private int responseMaxLength = 16384;

}
