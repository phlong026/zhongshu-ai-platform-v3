# 事项 31 工程四入口集成回归

验收依据为 2026 年 12 月 5 日《众墅之家 V3 业务移交与工程模块开发文档》的 E01–E19，以及同日四入口派工《00-范围与顺序》《06-集成回归》。

## 小程序页面模拟

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test scripts/verify-engineering-fullchain-31.cjs
npm run check:integration
npm run check
npm run check:role-homes
npm run check:packages
git diff --check
```

专项用例运行仓库的 Page 生命周期和 WXML 控件。合成组织、客户、正式合同和主工程贯穿四入口，项目与凭据使用字符串长编号。工程、财务通过同一份状态读取合成事实，`wx.request`、凭据存取和确认弹窗均由测试夹具处理。节点完工、材料收齐及交付前期次确认由夹具推进，相关写操作仍由原有专项和后端测试覆盖。

| 基线 | 本次跨页检查 | 可复跑的既有覆盖及待验范围 |
| --- | --- | --- |
| E01–E03 | 同一客户的已接收 V2 与同一合同及主工程联结，合同原件按客户、版本和资料步骤出票 | `check:external-handover` 检查原件、历史版本和撤权。Spring 配对检查提交、接收及重放。图纸新版正式确认后切换默认版本仍待合成环境联验 |
| E04 | 从工程项目主页实际点击四入口，每次核对原项目编号 | `verify-engineering-project-home.cjs` 检查阶段、旧路由和身份切换。`check:role-homes` 检查岗位首页 |
| E05 | 从已开工合成工程进入现场 | `check:payment-plan` 检查正式付款计划和开工页面。后端原始事实与净收款守卫见下节 |
| E06–E07 | 归档内展开原施工计划版本，从计划与现场入口读取同一记录编号 | `verify-engineering-joint-flow.cjs` 检查原节点关联。后端计划守卫覆盖引用和版本。实际 Excel 导入及日期顺延界面联验待补 |
| E08–E09 | 从两条入口回显一条现场记录，缺料直达原计划及原供货行 | `verify-engineering-progress-site.cjs` 和 `verify-engineering-node-correction.cjs` 检查现场重放及更正。`verify-engineering-project-home.cjs` 检查缺料直达 |
| E10–E14 | 部分到货关联原供货行，完整到货状态供交付页读取 | `verify-engineering-project-home.cjs`、`verify-pr531-round2.cjs`、`verify-engineering-material-flow.cjs` 检查三栏、原行、收退和到货约束。现场选图及真机权限仍待验 |
| E15–E16 | 原材料应付单与金额在工程款项中可查，从款项和财务结算均进入同一合同期次及版本，无申报时待核实为零 | `verify-engineering-material-terms.cjs`、`verify-finance-payable-progress.cjs`、`check:payment-plan` 和 Spring 合同分期配对覆盖原单与申报 |
| E17–E18 | 缺料、前期缺款时隐藏交付确认，交付后保留期次仍有原余额。补齐后分别确认交付、结算、归档，归档从四入口只读且保留现场记录和原计划版本 | `verify-engineering-closeout.cjs` 检查缺项、重试及凭据迟到回包。Spring 工程守卫与结算凭据专项见下节 |
| E19 | 同一项目切门店财务后，结算凭据只按当前工程和原资产出票，拒绝替换为签收资产，查阅没有新增写请求 | `verify-engineering-session.cjs` 和 `check:finance-project-readonly` 检查角色切换与原账只读。跨门店、转交及失权另见后端测试，六岗位真实账号待验 |

表中 `verify-*.cjs` 可用 `node --test scripts/<文件名>` 单独执行。

交付时从 `main` 的 `63e90e0aa8b24343d22a0bf53854b936e34a2170` 开工，原有专项 243 例通过。加上新用例后，集成 503 例、全量 `node:test` 汇总 2,094 例、岗位首页 212 例、包体 11 例均通过，原有静态检查也通过。用例和文档位于 `miniprogramRoot` 之外。主包 1,964,632 B，距离 2 MiB 上限还有 132,520 B，超过 128 KiB 保留线 1,448 B。

## Spring 与 PostgreSQL 配对

前端 PR 的 `.github/workflows/paired-release.yml` 读取 PR 中单独一行的 `Paired-Backend-SHA`，固定前端 PR head 与该后端提交，在仓库的既有 Spring、MockMvc 和 PostgreSQL 测试夹具运行配对。后端基线取远端 `backend-main` 的实际提交，验收时从工作流摘要核对两个 SHA、实际执行的方法和跳过数。

| 配对或后端证据 | 覆盖范围 |
| --- | --- |
| `verify-paired-external-handover.cjs` 与 `ExternalHandoverPgIntegrationTest#pairedMiniProgramRegistersExternalResultsAndReceivesOneEngineeringProject` | 两条移交路径、正式合同及付款快照和原件、工程接收、重放同一主工程 |
| 同类 `pairedNativeInstallmentsUseTheSamePrepaidReceiptDeclarationAndFinanceConfirmation` | 原合同期次、预收抵扣、工程申报和财务核实 |
| 同类 `financeSettlementTicketOnlyOpensTheRecordedProjectProof` | PostgreSQL 原结算资产、财务出票、读取原件、拒绝其他工程或原资产关系已变化的票据 |
| `EngGateNetReconcileIntegrationTest`、`EngMaterialAndPlanGuardIntegrationTest`、`WorkflowSourceFactsPgIntegrationTest`、`SaleReceiptCorrectionIntegrationTest` | 工程门禁与原账净额、材料/计划约束、签约/开工来源、原收款更正 |

固定两端后可从前端 Git 工作区发起同一仓库配对工作流。替换变量为本次要核验的完整 SHA。

```sh
gh workflow run paired-release.yml --ref main \
  -f frontend_sha="$ENGINEERING_FRONTEND_SHA" \
  -f backend_sha="$ENGINEERING_BACKEND_SHA" \
  -f require_external_handover=true
```

在独立的后端检出目录、可用 Docker 的环境，可用现有 Testcontainers 合成数据库补跑工程与结算凭据守卫。前端配对客户端指向固定前端检出，先完成该检出的 `npm ci`，再从后端仓库根目录运行。

```sh
mvn -B -ntp -f 平台程序/pom.xml \
  -pl domains/franchise/franchise-engineering,domains/franchise/franchise-sales,domains/franchise/franchise-asset -am \
  -Dtest='EngGateNetReconcileIntegrationTest,EngMaterialAndPlanGuardIntegrationTest,WorkflowSourceFactsPgIntegrationTest,SaleReceiptCorrectionIntegrationTest,ExternalHandoverPgIntegrationTest#pairedMiniProgramRegistersExternalResultsAndReceivesOneEngineeringProject+pairedNativeInstallmentsUseTheSamePrepaidReceiptDeclarationAndFinanceConfirmation+financeSettlementTicketOnlyOpensTheRecordedProjectProof' \
  -Dsurefire.failIfNoSpecifiedTests=false \
  "-Dfranchise.external-handover.client=$ENGINEERING_FRONTEND_CHECKOUT/scripts/verify-paired-external-handover.cjs" test
```

核对各模块的 Surefire XML。配对方法须实际通过，跳过视为缺证。最终组合还需再次固定已合并的两端，补验材料三栏、节点实绩、门槛和关联修复。真实微信需验六岗位、真机选图与预览、弱网重试、跨门店和转交、历史项目与原件下载，并记录各自帐号和可见范围。
