package cn.iocoder.yudao.module.platform.headquarters;

import java.math.BigDecimal;
import java.util.List;

/** Stable, aggregate-only response. IDs and sums of integer cents never pass through a JSON double. */
public final class HeadquartersDashboardModel {
    private HeadquartersDashboardModel() {}

    public record Scope(String brandId, String period, String dateFrom, String dateTo, String asOf,
                        long franchiseCount, long brandCount, String organizationScope) {}
    public record Platform(Long usedFranchiseCount, long observedUsedFranchiseCount, BigDecimal coverageRate) {}
    public record Business(long signedFranchiseCount, BigDecimal signedFranchiseRate, long newCustomers,
                           long signedContracts, String signedAmountCents, BigDecimal newCustomersMoM,
                           BigDecimal signedContractsMoM, BigDecimal signedAmountMoM) {}
    public record Engineering(Long building, long observedBuilding, Long started, long observedStarted,
                              Long completed, long observedCompleted) {}
    public record TrendPoint(String period, String dateFrom, String dateTo, Long value,
                             long observedValue, String coverageStatus) {}
    public record Trends(List<TrendPoint> newCustomers, List<TrendPoint> usedFranchises) {}
    public record ServiceUsage(String serviceCode, Long count, long observedCount, long successfulCount,
                               String lastUsedAt, String coverageStatus, String coverageStart) {}
    public record FranchiseRow(String companyId, String name, String brandId, String brandName, String brandState,
                               long newCustomers, BigDecimal newCustomersMoM, long signedContracts,
                               String signedAmountCents, List<String> usedServices, List<ServiceUsage> services,
                               String usageStatus) {}
    public record ServiceCoverage(String serviceCode, String coverageStatus, String coverageStart) {}
    public record DataQuality(String usageCoverageStatus, boolean usageCountsAreObservedOnly,
                              List<ServiceCoverage> serviceCoverage, long unresolvedBrandCount,
                              long unverifiedStartFacts, long unverifiedCompletionFacts,
                              String historicalScope, String contractScope, String testStorePolicy) {}
    public record Dashboard(boolean readOnly, Scope scope, Platform platform, Business business,
                            Engineering engineering, Trends trends, List<FranchiseRow> franchisePreview,
                            DataQuality dataQuality) {}
}
