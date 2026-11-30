# 众墅之家赋能平台管理后台（B）

当前 `platform-split` 候选是用户确认的“总部运营工作台”，包含总部运营、组织开通和员工门户。不得以旧“设计管理后台”（A）的画面或运行结果作为本项目验收。

| 对象 | 当前B入口与源码 | 核对方式 |
|---|---|---|
| 总部管理后台 | `/index` → `src/views/platform/home/index.vue` | 页面标题“总部运营工作台”，总部运营与组织开通菜单 |
| 总部运营 | `/platform-ops/*` → `src/api/platform/operations.ts` | 接口 `/admin-api/platform/ops/*`，总部权限校验 |
| 员工门户 | `/platform-login`、`/fr/*` | 员工短信身份及岗位，不代替总部验收 |
| 后端制品 | `yudao-platform-server` | 代码默认 48080（`PF_SERVER_PORT` 可覆盖）；生产与仓内 Compose 均运行在 48081（生产为 `127.0.0.1:48081`，由同机 nginx 反代），独立数据库与Redis |

`src/views/zs/` 中仍有历史A代码，仅复用已明确保留的组织配置组件；入口注册与构建边界由测试约束。历史 `yudao-server`、48080及“设计管理后台”不作为本轮B运行候选。

## 本地运行

Node `>=24.14.1 <25`，pnpm `11.19.0`。在本工作树执行：

```bash
pnpm install --frozen-lockfile
cp .env.example .env.env.local
pnpm dev --port 5186 --strictPort
```

开发默认将 `/admin-api` 代理至 `http://127.0.0.1:48081`；如使用另一套隔离B后端，在本地环境文件设置 `VITE_PROXY_TARGET`。不得仅凭端口猜测版本，应核对进程工作目录、Git分支、制品SHA、页面标题与API目标。启动新候选时使用空闲端口，不停止其它工作区的服务。

无私有环境文件时，API默认为同源 `/admin-api`，品牌标题默认为“众墅之家赋能平台管理后台”。部署需由反向代理将该路径转发给同一候选B后端。需要环境覆盖时从 `.env.example` 创建对应文件；仓库不存放实际 `.env.prod`、密钥或令牌。所有 `VITE_*` 变量均会暴露到浏览器，不可放入机密。

## 总部人员与加盟商任职接口

接口均以 `/admin-api/platform/org/directory` 为前缀，业务角色编码对应「角色权限」中配置的角色。

| 方法与路径 | 用途 |
|---|---|
| `GET /user-assignments?userId=…` | 读取有权查看的账号在本租户各组织的有效任职 |
| `GET /{orgId}/member-options` | 读取当前门店可分配的员工角色及部门 |
| `GET /{orgId}/member-candidates?keyword=…` | 按姓名、手机号或账号搜索最多 20 个可复用人员 |
| `POST /{orgId}/member-accounts` | 用 `userId` 复用账号，或用姓名、手机号和 `createNew: true` 录入新人，再指派 `roleCode` 和可选 `teamId` |
| `PUT /{orgId}/members/{userId}/mobile` | 更新在该加盟商任职的员工账号手机号。路径使用十进制编号，请求体为 `{ mobile }`，成功返回布尔值 `true` |
| `GET /{orgId}/member-appointments?userId=…` | 查询人员在当前门店的有效任职 |
| `PUT /{orgId}/member-appointments/{postId}` | 提交目标 `roleCode` 和可选 `teamId`，原任职保留历史 |
| `DELETE /{orgId}/member-appointments/{postId}` | 核验在途事项后撤销单条任职 |
| `GET /{orgId}/member-handover-preview?userId=…` | 查看已接入的交接类别和本店接收人候选 |
| `POST /{orgId}/member-handover` | 以 `fromUserId` 和分域 `receivers` 办理交接并撤销该人在本店的任职 |

跨组织任职查询要求组织目录与账号查询权限。门店管理接口沿用组织开通权限和超级管理员角色，并校验目标门店所属租户与启用状态。老板和门店负责人的任职继续使用专门流程。

员工改号另需 `system:user:update` 权限。新号码须为本租户未被其他账号占用的 11 位手机号。同一账号的所有门店任职共用新手机号。员工需重新登录，微信登录时重新授权新号码。同号提交直接返回成功。老板账号改号走组织资料维护。

## 验证

```bash
node --test tests/*.test.js
pnpm ts:check
pnpm lint
pnpm build:prod
pnpm audit
```

总部与员工两套角色都要检查空态、失败、无权限、会话失效及迟到响应。自动测试和构建不替代真实角色、浏览器与渠道验收。本轮协议变更、分支与验收限制见 [联合审查变更记录](../docs/joint-review-20261114/README.md)。

`package.json`、锁文件与 `pnpm-workspace.yaml` 一起维护。只允许已登记的安装脚本；保留供应链发布年龄门禁。项目沿用 RuoYi-Vue-Pro / vue-element-plus-admin 底座，许可证见 [LICENSE](LICENSE)。
