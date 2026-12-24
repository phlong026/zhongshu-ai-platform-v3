package cn.iocoder.yudao.module.franchise.test;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.LoggerFactory;
import org.springframework.test.web.servlet.MockMvc;

import java.util.concurrent.TimeUnit;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 仅用于显式指定的本地小程序回放。每个页面独立使用自己的测试线程和岗位上下文。 */
public final class PageReadBenchmark {
    private PageReadBenchmark() {}

    public static void run(String script, MockMvc mvc, String scenario) throws Exception {
        var json = new ObjectMapper();
        var node = new ProcessBuilder("node", script, scenario).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        node.onExit().orTimeout(5, TimeUnit.MINUTES).exceptionally(timeout -> node.destroyForcibly());
        try (var fromPage = node.inputReader(UTF_8); var toPage = node.outputWriter(UTF_8)) {
            String line;
            while ((line = fromPage.readLine()) != null) {
                if (line.startsWith("BENCH ")) {
                    LoggerFactory.getLogger(PageReadBenchmark.class).info("{}", line);
                    continue;
                }
                var query = json.readTree(line);
                String path = query.required("path").asText();
                assertThat(path).startsWith("/franchise/");
                var request = query.has("payment") ? post(path) : get(path);
                if (query.has("payment")) {
                    assertThat(scenario).startsWith("cycle:");
                    assertThat(path).isEqualTo("/franchise/finance/payments");
                    request.contentType("application/json")
                            .header("Idempotency-Key", query.required("key").asText())
                            .content(json.writeValueAsBytes(query.required("payment")));
                }
                query.path("params").fields().forEachRemaining(p -> request.param(p.getKey(), p.getValue().asText()));
                var response = mvc.perform(request).andExpect(status().isOk()).andReturn().getResponse();
                toPage.write(response.getContentAsString(UTF_8));
                toPage.newLine();
                toPage.flush();
            }
            assertThat(node.waitFor()).isZero();
        } finally {
            node.destroyForcibly();
        }
    }

}
