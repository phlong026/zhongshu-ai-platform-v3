# 前后端配对验收

`main` 是小程序，`backend-main` 是 Java 服务与管理台。两个分支各自 CI 通过，只证明各自检查通过；拟交付的组合还要通过 `Paired release rehearsal`。

## 如何选择组合

- 后端 PR / push：检查该后端提交，并在运行开始时将 `main` 解析为一个固定提交。
- 小程序 PR / push：`main` 分支的薄工作流传入本次小程序的完整 SHA，调用这里的可复用工作流；后端在 checkout 时从 `backend-main` 冻结为一个提交。
- 手动演练：在 Actions 输入两个完整提交 SHA，可复验包含本版演练脚本的历史后端组合（REL-01 及以后）；更早版本请查它原有运行的验收证据，不支持直接套用本工作流。默认 `main` / `backend-main` 只用于开始时选择版本。

`freeze_pair.py` 写入 `FRONTEND_REV` / `BACKEND_REV` 后，其余步骤只使用这两个固定 checkout。运行中分支继续前进，不会替换本次候选代码。小程序调用方必须显式传入 `backend_sha: backend-main`，不能把调用方的 `github.sha` 当成后端版本。

## 通过意味着什么

本次小程序的完整 `npm run check`、真实 Spring 控制器与小程序交接握手、管理台构建、不可变交付包、失败迁移恢复、健康回滚和离线镜像验证都必须通过。`paired-release` artifact 中保留包、SHA256SUMS 和 `acceptance.json`；包内 `manifest.json` 绑定两个提交与各文件校验值。步骤摘要先标明候选组合，全部演练成功后才追加通过说明。

演练使用 GitHub 托管的临时运行器和测试数据，不部署生产，也不证明真实微信、短信、COS 或 AI 供应商联调通过。历史 `PREVIOUS_REV` 是迁移故障用例的固定旧版样本，不是当前前端版本。

## 工作流维护

小程序的调用文件引用可复用工作流的完整提交 SHA；修改这里的工作流接口时，应先合并后端，再在独立小程序 PR 更新该引用并跑通配对检查。调用文件不设置相同的 concurrency group，避免与被调用工作流互相取消。所有触发均为只读仓库权限，不继承生产密钥。

## R01 财务与业务重点回归

- 后端 `Release regressions` 运行报价换版、导客重放、人员交接、项目账、既有工资/员工往来用例。独立 PR 尚未齐套时，`verify_r01.py candidate` 会显式打印 `R01 NOT READY FOR FINAL ACCEPTANCE` 和缺项编号；这一状态只允许普通开发继续，不是整改放行。已在对应测试类中的专项不能因漏选被当成未开发。
- 最终检查必须对同一提交、同一次干净后端发布回归生成的 Surefire 报告，在仓库根目录执行 `python3 -I 平台程序/script/release-rehearsal/verify_r01.py final`。要求 F01–F05 及配套业务用例全部存在并通过；报告丢失、跳过、失败、未选、仅部分类存在都不通过。不要用后续单测覆盖整套 XML 后再检查。
- 配对演练还要同时核对原有 O05 以及 `R01_PROJECT_LEDGER_PAIR PASS frontend=<40 位 SHA> backend=<40 位 SHA>`。R01 用隔离 PostgreSQL 从控制器获取同一项目的默认可见、老板授权、撤权及分类明细，再由已冻结的小程序端运行对应 Page/WXML 单例。缺少配套用例的旧版组合不能用作本轮验收。小程序主动触发配对时，复用执行器需另行固定到含本步骤的已审提交；旧引用通过不证明执行了 R01。
- 以上不替代 R03 微信真机、R04 恢复演练或实际发布确认。
