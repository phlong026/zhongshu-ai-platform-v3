# 工程项目主页与四入口

项目列表「查看项目」和工程首页的重点项目沿用 `/pages/build/record/index?view=overview&id=<主工程ID>`。待开工、在建、待交付、已交付待结算和已归档都从当前身份重新读取同一工程。工程岗位底栏沿用「首页 / 项目 / 材料 / 我的」。

## 任务 03–05 路由约定

调用 `pages/build/project-home.js` 的 `url(id, view, context)`。所有路径使用小程序分包内的 `/pages/build/record/index`。ID 通过字符串传递，支持超过 JavaScript 安全整数的工程号和带负号的旧节点号。

| 入口 | view | 标签与事项 | 当前承接页面 |
| --- | --- | --- | --- |
| 进度与现场 | `progress` | `tab=plan` 为默认。指定 `tab=site` 或单独传 `nodeId` 可查节点 | 原施工计划、节点、现场记录 |
| 记现场 | `progress` | `tab=site&nodeId=<当前节点>&focus=record` | 同一节点的原现场表单和保存命令 |
| 材料与款项 | `funds` | 默认材料。可传 `planId`、`materialId` 或供货事项 `homeSupply`。款项用 `tab=payments`，可带 `installmentId` 或 `stage` | 原材料计划、材料详情、项目款项、期次 |
| 项目资料 | `documents` | `id` 指向主工程 | 既有资料正文，由任务 02 维护 |
| 交付与结算 | `closure` | `tab=delivery / settlement / archive`。主页根据实际交付、结算和归档事实选定标签 | 原交付、项目结算、交付档案 |

归档保留以上四个查阅入口和原始凭据。现场填写要求有效门店工程身份、有写权限且属于本工程负责人或指定工程师。可见但无写权限的人员从主操作进入查阅。页面使用后端当前任职和项目详情判定，URL 中的身份或权限参数无效。

## 兼容与回退

- 旧 `/pages/build/index` 保留登录返回路径、原工程及事项。旧 `schedule / site / inspection / projects` 对应 `project / node / node / overview`。新的分组与旧详情 URL 均能直接打开。
- 已有项目列表保留原工具入口。首页节点、待到货供货、合同期次保留原事项，财务尾款继续打开原财务账。没有工程 ID 的旧入口回到带相应筛选的项目选择页，缺 ID 的详情直链显示「选择项目」。跨工程选择会丢弃原工程的事项 ID。
- 未知标签回到该组默认页。材料或款项入口没有具体事项时显示同工程列表。明确给定的节点、材料行、计划、供货或期次需要匹配当前工程。失效的施工节点回本工程施工计划，节点材料或材料事项回本工程材料清单，节点资金或款项期次回本工程款项清单。清单说明原因，保留原标签、筛选和仍有效的材料所属节点。可直接返回项目主页，刷新继续读取当前清单。
- 材料、节点和款项表单按当前任职、工程及事项核对控件和提交目标。款项同时传入具体编号与旧编码时，两者须指向同一条汇总记录。只用旧编码且原单没有具体编号时可查阅历史款项。催收沿用服务端以工程和账期键提交的接口，账期键取自核对过具体编号的同一行。
- 同组织换岗也会刷新工程权限、清除旧展示和草稿，旧请求回包无法替换新岗位的工程。归档成本原账的独立历史补凭据流程继续使用既有权限。

## 验证

在仓库根目录运行 `npm ci --no-audit --no-fund`、`npm run check`、`npm run check:role-homes` 和 `npm run check:packages`。五阶段、权限、换岗、失败重试、缺失 ID、原节点表单和事项回退可单独运行 `node --test scripts/verify-engineering-project-home.cjs`。

原生模拟器脚本使用空登录状态的独立微信开发者工具窗口和本机只读 HTTP 夹具。先在该窗口允许本机调试地址，选择窄屏设备，再运行以下命令。动态端口、角色、路由、原生入口边界和底栏位置见 [运行记录](result.json)。

```sh
/Applications/wechatwebdevtools.app/Contents/MacOS/cli auto --project "$PWD" --auto-port 9961 --trust-project true
npm run check:engineering-project-home:native -- /tmp/project-home-native
```

脚本通过原生点击「查看项目」「项目资料」和「记现场」，核对主工程与节点 ID、四入口的首屏位置以及现场表单的保存动作。本次使用微信开发者工具 2.02.2611301、基础库 3.17.4、miniprogram-automator 0.13.0 和 Node 24.14.1。iPhone 12/13 mini 视口为 375 × 812，四入口底边依次为 362、362、426、426 px，底栏顶边为 743 px。已逐项核对原型的项目摘要、主按钮、两列入口、图标和原有底栏。真实账号接口联调、真机操作和发布仍待验收。[项目主页](project-home.png) · [现场表单](field-record.png)

现场保存回执不明时，本轮只验证不会自动再次提交。离开、重入和手动重试后的去重由任务 03 的交付闭环回归跟进。
