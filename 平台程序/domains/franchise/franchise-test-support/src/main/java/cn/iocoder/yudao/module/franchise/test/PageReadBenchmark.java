package cn.iocoder.yudao.module.franchise.test;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.LoggerFactory;
import org.springframework.test.web.servlet.MockMvc;

import java.util.concurrent.TimeUnit;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 仅用于显式指定的本地小程序回放。在测试线程上串行转发 GET，保留岗位和租户上下文。 */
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
                var request = get(path);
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
