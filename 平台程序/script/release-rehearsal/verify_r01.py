"""Validate R01 Surefire and paired JUnit evidence. No network, DB access or secrets."""
import argparse
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET


PROJECT = "FinProjectAccountingIntegrationTest"
MANAGER = "managerGrantsAreProjectScopedReadOnlyAndKeepOnePayableAndPaymentChain"
NODE_CASE = "真实后端款项明细在小程序保持同一项目、金额口径与授权范围"

# Tests already in backend-main when R01 was introduced. Check names, not suite totals.
REQUIRED = {
    ("crm", "LeadImportServiceIntegrationTest"): [
        "retrySameOperatorAllSkipped",
        "samePhoneExistingPendingLeadIsSkipped",
        "crossOrgPhoneIsolationCreatesSeparateCustomer",
    ],
    ("crm", "DepartureHandoverIntegrationTest"): [
        "normalHandoverMovesInFlightCustomersToReceiverAndKeepsHistory",
        "crossRoleStaffSeeNoCustomerListWhileReceiverSeesTransferredOnes",
    ],
    ("sales", "SaleQuoteBudgetIntegrationTest"): [
        "communicatedQuoteWithoutIndependentOriginalsStaysADraft",
        "communicatedQuoteMissingDesignStaysADraft",
        "communicatedQuoteMissingFormalFileStaysADraft",
        "workflowLinksOneFormalQuoteAndKeepsTheCommunicatedVersionWithoutAnotherUpload",
        "reopenedQuotationKeepsTheOldCommunicationAndRequiresAResultForTheReplacement",
        "workflowQuoteReadsFollowCurrentCustomerAssignmentAndDoNotExposeDetailsInThePicker",
    ],
    ("finance", PROJECT): [
        MANAGER, "purchaseBatchRejectsVoidingEitherSplitButKeepsRealExpenseReturns",
    ],
    ("finance", "FinWorkbenchIntegrationTest"): [
        "upgradingExistingRecoveryRefundRefreshesOnlyDerivedStateWithoutWaitingForAnotherEntry",
        "recoveryRejectsCustomerMutationsButHistoricalRefundAndItsVoidChangeTheSameNetBalance",
        "netRecoveryEnablesOnlyTheActualShortfallAndReplayDoesNotCollectTwice",
        "reversingSupplierRebateReopensOnlyNetEmployeeDebtAndReceiptRefundVoidRefreshesStatus",
    ],
    ("finance", "FinPayrollIntegrationTest"): [
        "payrollPaymentUsesExactlyOneOriginalAcrossRetriesAndTracksRealRefundsVoidsAndVersions",
    ],
}
# These sets arrive in separate PRs. The first matching method makes the ENTIRE set
# required even for candidate CI. Final acceptance always requires all three sets.
INCOMING = {
    "F01": (PROJECT, [
        "refundVoidRejectsEvenOneCentOverTheCurrentInstallmentAndLeavesOriginalIntact",
        "refundVoidAtExactLimitUsesOnlyItsOwnStageAndEffectiveRefundsAndIsIdempotent",
        "simultaneousVoidsOnDifferentReceiptsCannotSpendTheSameStageCapacityTwice",
        "refundVoidWaitsForCollectionAndChecksTheNewBalanceAfterTheContractLock",
    ]),
    "F04": ("FinPayrollIntegrationTest", [
        "voidedPayrollRepostsToTheSameOriginalAcrossMonthsAndRejectsStaleForms",
        "sameAmountRepostUsesExplicitPayrollLinkNotAnotherEmployeesIdenticalBill",
        "payrollExpenseRefundAndManualPartialRepaymentRestoreOnlyTheOriginalBalance",
        "ambiguousOrDownwardRevisedPayrollDoesNotCreateAnExtraPayable",
    ]),
    "F05": (PROJECT, [
        "confirmedLegacyCommissionIsNotChargedAgainOnTheCompanyPayroll",
        "priorPayrollOnlyOffsetsCommissionWhenTheProjectIsConfirmed",
        "identicalAmountsDoNotIdentifyAnUnlinkedOrRevisedPayrollOriginal",
        "unlinkedHistoricalWageWithConfirmedCommissionNeedsReviewNotAnAmountBasedDeduction",
    ]),
}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def selected_cases(report, expected, label, *, classname=None):
    cases = list(report.iter("testcase"))
    require(cases, f"{label}: zero testcases")
    for case in cases:
        require(not any(case.find(tag) is not None for tag in
                        ("skipped", "failure", "error", "flakyFailure", "flakyError")),
                f"{label}: non-passing case {case.get('name')}")
        if classname:
            require(case.get("classname") == classname, f"{label}: wrong suite")
    names = [case.get("name") for case in cases]
    for name in expected:
        require(names.count(name) == 1, f"{label}: expected exactly one {name}")
    return names


def suite(base, module, name, methods):
    full_name = f"cn.iocoder.yudao.module.franchise.{module}.{name}"
    path = base / f"franchise-{module}/target/surefire-reports/TEST-{full_name}.xml"
    report = ET.parse(path).getroot()
    names = selected_cases(report, methods, name, classname=full_name)
    require(report.tag == "testsuite" and report.get("name") == full_name
            and int(report.get("tests", "-1")) == len(names)
            and all(report.get(k) == "0" for k in ("errors", "failures", "skipped")),
            f"{name}: incomplete or inconsistent Surefire summary")
    print(f"R01 {name}: {len(names)} tests, no skips")
    return names


def verify_suites(base, final):
    pending = []
    for (module, name), methods in REQUIRED.items():
        names = suite(base, module, name, methods)
        for group, (owner, required) in INCOMING.items():
            if owner != name:
                continue
            if not set(names).intersection(required):
                # A changed selector must not make cases already in source look pending.
                source = (base / f"franchise-{module}/src/test/java/cn/iocoder/yudao/module"
                          / f"franchise/{module}/{name}.java").read_text(encoding="utf-8")
                require(not any(method in source for method in required),
                        f"{group}: present in source but not executed")
                pending.append(group)
                continue
            for method in required:
                require(names.count(method) == 1, f"{group}: expected exactly one {method}")
    if pending:
        message = "R01 NOT READY FOR FINAL ACCEPTANCE: " + ", ".join(sorted(pending))
        require(not final, message)
        print("::notice::" + message)
    else:
        print("R01 finance and business PostgreSQL checklist complete (not device acceptance)")


def verify_pair(base, fixture, backend, junit):
    require(re.fullmatch(r"[a-f0-9]{40}", backend), "Bad backend SHA")
    data = json.loads(fixture.read_text(encoding="utf-8"))
    require(data.get("backendSha") == backend, "Wrong project ledger backend SHA")
    project = data.get("projectId")
    require(isinstance(project, str) and re.fullmatch(r"[1-9]\d*", project), "Bad project ID")
    url = f"/franchise/finance/projects/{project}/ledger/manager"
    for key, phases in (("http", ["default", "granted", "revoked"]),
                        ("breakdown", ["receipts", "receivables", "payments", "payables", "costs", "revoked"])):
        rows = data[key]
        require([row["phase"] for row in rows] == phases, f"Wrong {key} sequence")
        for row in rows:
            section = "costs" if row["phase"] == "revoked" else row["phase"]
            path = url if key == "http" else f"{url}?section={section}"
            require(row["method"] == "GET" and row["path"] == path
                    and row["status"] == 200 and row["body"]["code"] == 0,
                    f"Unexpected {key} response: {row['phase']}")
    names = suite(base, "finance", PROJECT, [MANAGER])
    require(len(names) == 1, "Unexpected manager suite selection")
    replay = selected_cases(ET.parse(junit).getroot(), [NODE_CASE], "Node project ledger replay")
    require(len(replay) == 1, "Unexpected project ledger replay selection")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("candidate", "final", "pair"))
    parser.add_argument("--root", type=Path, default=Path("平台程序/domains/franchise"))
    parser.add_argument("--fixture", type=Path)
    parser.add_argument("--backend")
    parser.add_argument("--junit", type=Path)
    args = parser.parse_args()
    if args.mode == "pair":
        if not (args.fixture and args.backend and args.junit):
            parser.error("pair requires --fixture, --backend and --junit")
        verify_pair(args.root, args.fixture, args.backend, args.junit)
    else:
        verify_suites(args.root, args.mode == "final")
