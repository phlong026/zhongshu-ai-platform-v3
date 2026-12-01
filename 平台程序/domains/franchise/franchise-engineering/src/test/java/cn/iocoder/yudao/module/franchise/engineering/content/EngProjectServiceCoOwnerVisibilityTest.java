package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

class EngProjectServiceCoOwnerVisibilityTest {

    @Test
    void eachCoOwnerGetsOrganizationWideProjectReadScope() {
        PostSnapshot primary = new PostSnapshot(201L, 2001L, 990L, "store", "boss", null, false, Set.of());
        PostSnapshot coOwner = new PostSnapshot(202L, 2002L, 990L, "store", "boss", null, false, Set.of());
        PostSnapshot engineer = new PostSnapshot(203L, 2003L, 990L, "store", "engineer", 44L, false, Set.of());

        assertThat(primary.userId()).isNotEqualTo(coOwner.userId());
        assertThat(primary.orgId()).isEqualTo(coOwner.orgId());
        assertThat(EngProjectService.isFinanceOrAbove(primary)).isTrue();
        assertThat(EngProjectService.isFinanceOrAbove(coOwner)).isTrue();
        assertThat(EngProjectService.isFinanceOrAbove(engineer)).isFalse();
    }
}
