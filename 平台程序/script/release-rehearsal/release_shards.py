"""Split release selectors and check the resulting Surefire evidence."""
import argparse
import shutil
from pathlib import Path
from xml.etree import ElementTree as ET


# Backend CI #885. Counts are floors, so new cases can run without weakening
# the existing coverage. Keep the nested suite separate from its outer class.
GROUPS = {
    "a": {
        "domains/franchise/franchise-asset": {
            "CosObjectStorageAdapterTest": 3,
            "CustomerWorkflowAssetPgIntegrationTest": 17,
            "ExternalCommissionPgIntegrationTest": 15,
            "ExternalHandoverPgIntegrationTest": 63,
            "LocalAssetServiceTest": 31,
            "LocalAssetWiringTest": 3,
            "SaleContractEvidencePgIntegrationTest": 17,
        },
        "domains/franchise/franchise-commission": {
            "CommissionIntegrationTest": 13,
            "DepartureHandoverDomainsIntegrationTest": 11,
            "HandoverFreezeIntegrationTest": 20,
            "SixRoleCommissionIntegrationTest": 7,
        },
        "platform/platform-identity": {
            "FranchiseAccountAuthServiceIntegrationTest": 44,
            "LoginConsentControllerTest": 9,
            "StaffWechatLoginIntegrationTest": 12,
        },
        "yudao-module-commerce": {
            "PaymentP8AContractTest": 34,
            "PaymentRecoveryTest": 9,
            "PointsP4AContractTest": 15,
            "RechargeOrderAdminControllerTest": 4,
            "RefundRecoveryIntegrationTest": 8,
        },
        "yudao-module-identity": {
            "AccountReRegistrationAfterDeleteContractTest": 3,
            "AccountResolutionConcurrencyContractTest": 8,
            "IdentityP2AContractTest": 21,
        },
        "yudao-module-infra": {
            "FileServiceImplTest": 28,
        },
        "yudao-module-system": {
            "OAuth2TokenServiceImplTest": 17,
            "AdminUserServiceImplTest": 38,
        },
        "yudao-platform-server": {
            "DesignPostRetirementPgIntegrationTest": 6,
            "PlatformBootIntegrationTest": 3,
            "StandbySchedulingConfigurationTest": 5,
            "FranchiseBusinessMessagesTest": 24,
        },
    },
    "b": {
        "domains/franchise/franchise-crm": {
            "CrmIntegrationTest": 33,
            "DepartureHandoverIntegrationTest": 8,
            "LeadImportServiceIntegrationTest": 17,
            "CustomerWorkflowIntegrationTest": 50,
        },
        "domains/franchise/franchise-performance": {
            "BusinessHomePeriodPgIntegrationTest": 6,
            "ContractCommissionPgIntegrationTest": 23,
            "EngineeringHomePeriodPgIntegrationTest": 4,
            "PerfBoundArchiveScopeIT": 3,
            "PerfBoundTaskCyclePgIntegrationTest": 2,
            "PerfCommissionExportPgIntegrationTest": 26,
            "PerfCommissionUnifiedBalanceTest": 4,
            "PerfCycleReviewPgIntegrationTest": 8,
            "PerfFinanceWorkbenchIntegrationTest": 46,
            "WorkReportCrossDomainIT": 1,
            "WorkReportEngineTest": 3,
            "WorkReportMetricsPgIntegrationTest": 14,
            "WorkReportPgIntegrationTest": 6,
        },
        "platform/platform-authz": {
            "RequestCurrentPostTest": 12,
            "FranchiseDirectorySecurityTest": 3,
            "MyPostControllerTest": 20,
            "StaffIdentityWorkflowIntegrationTest": 6,
            "StaffImportAccessLogFilterTest": 3,
            "StaffImportControllerConditionalTest": 8,
            "StaffImportControllerHttpContractTest": 9,
            "StaffOrgAdminControllerTest": 19,
            "FranchiseDirectoryIntegrationTest": 38,
            "FranchiseDirectoryWorkbookTest": 10,
            "FranchiseOnboardIntegrationTest": 18,
            "FranchiseRegionCatalogTest": 11,
            "OrgDirectoryIntegrationTest": 13,
            "OrgOnboardIntegrationTest": 7,
        },
        "platform/platform-org": {
            "DepartureHandoverServiceIntegrationTest": 15,
            "MemberRevocationPolicyIntegrationTest": 10,
            "OrdinaryMemberRemovalIntegrationTest": 7,
            "StaffHandoverHistoryQueryIntegrationTest": 4,
            "StaffImportServiceIntegrationTest": 10,
            "StaffImportServicePiiLogTest": 7,
            "StaffImportTransactionIntegrationTest": 1,
        },
        "platform/platform-workflow": {
            "MessageCenterReadSnapshotIntegrationTest": 1,
        },
        "yudao-platform-operations": {
            "AnnouncementIntegrationTest": 11,
            "HeadquartersDocumentReferenceTest": 1,
            "HeadquartersExternalEntrustControllerTest": 3,
            "HeadquartersExternalEntrustIntegrationTest": 9,
            "HeadquartersReadControllerTest": 7,
            "HeadquartersReadIntegrationTest": 24,
            "OperationsIntegrationTest": 20,
            "TrainingIntegrationTest": 27,
        },
    },
    "c": {
        "domains/franchise/franchise-content": {
            "ContentTaskResultSweepTest": 3,
        },
        "domains/franchise/franchise-design": {
            "DesignAccessPublicCaseRoutingTest": 2,
            "DesignGenerationRetirementTest": 5,
            "DesignOrgPointChargeIntegrationTest": 10,
            "PublicCaseAccessServiceTest": 12,
            "PublicCaseImageServiceTest": 5,
            "RemoteDesignCommandStoreTest": 14,
        },
        "domains/franchise/franchise-engineering": {
            "SalesTodayTodoPgIntegrationTest": 8,
            "WorkflowSourceFactsPgIntegrationTest": 5,
            "CustomerHandoverProjectTest": 1,
            "EngClosurePayloadTest": 1,
            "EngGateNetReconcileIntegrationTest": 50,
            "EngLaborExpenseIntegrationTest": 5,
            "EngMaterialAndPlanGuardIntegrationTest": 120,
            "EngPaymentDatesTest": 6,
            "EngProgressCameraIntegrationTest": 22,
            "EngProgressTest": 5,
            "EngProjectServiceCoOwnerVisibilityTest": 1,
            "EngRectificationRollbackIntegrationTest": 1,
            "EngReschedulePreviewIntegrationTest": 4,
        },
        "domains/franchise/franchise-finance": {
            "FinPayrollIntegrationTest": 29,
            "FinProjectAccountingIntegrationTest": 68,
            "FinWorkbenchIntegrationTest$FirstReceiptTodos": 7,
            "FinWorkbenchIntegrationTest": 77,
        },
        "domains/franchise/franchise-org": {
            "FranchiseRolesTest": 2,
            "FranchiseSystemSeedTest": 1,
        },
        "domains/franchise/franchise-sales": {
            "CustomerPaymentPlanDraftIntegrationTest": 5,
            "FlexiblePaymentPlanIntegrationTest": 13,
            "PaymentPlanRulesTest": 7,
            "SaleContractThreeStageIntegrationTest": 30,
            "SaleQuoteBudgetIntegrationTest": 17,
            "SaleReceiptAllocationScopeIntegrationTest": 7,
            "SaleReceiptCorrectionIntegrationTest": 9,
            "SalesTodoProviderBusinessDateTest": 4,
            "SalesTodoProviderCoOwnerTest": 1,
        },
        "platform/platform-wallet": {
            "CompanyRechargeStateTest": 1,
            "PaymentFactValidatorTest": 4,
            "VirtualPaymentAdapterSafetyTest": 12,
            "WalletAccountingIntegrationTest": 26,
            "WalletControllerSecurityTest": 5,
            "WalletRecoveryWiringTest": 4,
            "WalletRefundRecoveryIntegrationTest": 27,
            "WalletXpayNotifyHttpTest": 10,
            "CompanyPoolOnboardingIntegrationTest": 4,
            "OrgPointFlywayUpgradeIntegrationTest": 2,
            "OrgPointHeadquartersIntegrationTest": 17,
        },
    },
}

SKIPS = {
    "CustomerWorkflowAssetPgIntegrationTest": {
        "realMiniCanAppendToOngoingAndCompletedStepsAndReadOnlyTheOriginalFiles",
    },
    "ExternalHandoverPgIntegrationTest": {
        "pairedEngineeringJourneyUsesOneProjectFromFilingToArchive",
        "pairedMiniProgramKeepsManualPublishingAndHistoricalCoverAfterGenerationRetirement",
        "pairedNativeInstallmentsUseTheSamePrepaidReceiptDeclarationAndFinanceConfirmation",
        "pairedMiniProgramRegistersExternalResultsAndReceivesOneEngineeringProject",
    },
    "WalletAccountingIntegrationTest": {
        "miniProgramToSpringControllersOverHttp",
    },
}
INVENTORY = Path("yudao-platform-server/target/migration-inventory.json")
A_SIDE = {"yudao-module-identity", "yudao-module-commerce"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def select(group):
    # The A-side contracts and cross-domain tests have their own Maven invocations.
    return [
        name
        for module, suites in GROUPS[group].items() if module not in A_SIDE
        for name in suites
        if "$" not in name and name != "PerfBoundArchiveScopeIT" and not name.startswith("WorkReport")
    ]


def validate(path, minimum):
    suite = ET.parse(path).getroot()
    name = path.stem.removeprefix("TEST-")
    cases = suite.findall("testcase")
    count = len(cases)
    require(suite.tag == "testsuite" and suite.get("name") == name
            and suite.get("tests") == str(count) and count >= minimum
            and suite.get("errors") == suite.get("failures") == "0",
            f"{path}: invalid summary or fewer than {minimum} tests")
    names = set()
    skipped = set()
    for case in cases:
        method = case.get("name")
        require(method and method not in names and case.get("classname") == name,
                f"{path}: wrong or duplicate case {method}")
        names.add(method)
        require(not any(case.find(tag) is not None for tag in
                        ("failure", "error", "flakyFailure", "flakyError", "rerunFailure", "rerunError")),
                f"{path}: failed case {method}")
        if case.find("skipped") is not None:
            skipped.add(method)
    allowed = SKIPS.get(name.rsplit(".", 1)[-1], set())
    require(suite.get("skipped") == str(len(skipped)) and skipped <= allowed,
            f"{path}: unexpected or inconsistent skips {sorted(skipped)}")


def check(group, root):
    for module, suites in GROUPS[group].items():
        directory = root / module / "target/surefire-reports"
        seen = set()
        for report in directory.glob("TEST-*.xml"):
            name = report.stem.rsplit(".", 1)[-1]
            require(name not in seen, f"{group}: duplicate suite {name}")
            seen.add(name)
            validate(report, suites.get(name, 1))
            text = report.with_name(report.stem.removeprefix("TEST-") + ".txt")
            require(text.is_file(), f"{group}: missing text report {text}")
        missing = suites.keys() - seen
        require(not missing, f"{group}: missing suites in {module}: {sorted(missing)}")
    if group == "a":
        require((root / INVENTORY).is_file() and (root / INVENTORY).stat().st_size,
                "Missing packaged migration inventory")


def assemble(inputs, output, status):
    require(status == "success", f"Release matrix result: {status}")
    for group in GROUPS:
        folder = inputs / f"backend-release-regression-reports-{group}"
        require(folder.is_dir(), f"Missing release shard {group}")
        check(group, folder)
        for path in folder.rglob("*"):
            if path.is_file():
                target = output / path.relative_to(folder)
                require(not target.exists(), f"Duplicate release report {target}")
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("select", "check", "assemble"))
    parser.add_argument("value")
    args = parser.parse_args()
    if args.action == "assemble":
        assemble(Path("shards"), Path("平台程序"), args.value)
    elif args.action == "check":
        check(args.value, Path("平台程序"))
    else:
        print(",".join(select(args.value)))
