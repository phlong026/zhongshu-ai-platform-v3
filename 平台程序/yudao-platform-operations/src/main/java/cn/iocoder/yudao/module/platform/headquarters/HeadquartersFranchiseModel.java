package cn.iocoder.yudao.module.platform.headquarters;

import java.math.BigDecimal;
import java.util.List;
import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardModel.*;

/** Aggregate-only franchise directory. IDs and integer cents are strings. */
public final class HeadquartersFranchiseModel {
    private HeadquartersFranchiseModel() {}

    public record Query(Long brandId, String regionCode, String period, String keyword,
                        String usageStatus, String signedStatus, String sort, int pageNo, int pageSize) {}
    public record Region(String state, String provinceName, String cityName, String districtName,
                         List<String> regionCodes) {}
    public record Row(FranchiseRow metrics, Region region) {}
    public record Summary(long franchiseCount, Long usedFranchiseCount, long observedUsedFranchiseCount,
                          BigDecimal coverageRate, long signedFranchiseCount, BigDecimal signedFranchiseRate,
                          long unresolvedRegionCount, String usageCoverageStatus) {}
    public record Page(boolean readOnly, Scope scope, String regionCode, String keyword, String usageStatus,
                       String signedStatus, String sort, Summary summary, long total, int pageNo, int pageSize,
                       List<Row> list) {}
    public record Detail(boolean readOnly, Scope scope, Row franchise, List<TrendPoint> newCustomerTrend,
                         Engineering engineering, DataQuality dataQuality) {}
}
