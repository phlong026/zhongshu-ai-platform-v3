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
     * 只允许显式标注 @ApiAccessLog(responseEnable = true) 的接口记录；关闭后所有响应正文均省略。
     */
    private boolean responseEnable = true;

    /**
     * 响应结果的最大记录长度（字符数），超出部分截断
     */
    private int responseMaxLength = 16384;

}
