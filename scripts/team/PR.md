# 从任务工作区发起 V3 合并请求

在目标任务工作区运行已审查的 [pr.py](pr.py)。它只面向 GitHub 的
`phlong026/zhongshu-ai-platform-v3`。需要 Python 3.9 及以上、Git 和已登录 github.com 的 GitHub CLI。
脚本和 [policy.py](policy.py) 放在同一受信目录，后端工作区也使用这一份。运行前先同步主线、完成回归测试并提交任务代码。

## 日常操作

以下示例假设从包含 `zhongshu-ai-platform-v3` 的目录开始，主线同步副本已核对。
请将 `../task-mini` 和 `../task-api` 换成实际的独立工作区路径。

```sh
PR="$PWD/zhongshu-ai-platform-v3/scripts/team/pr.py"
cd ../task-mini
python3 -I -B "$PR" --base main
```

默认只检查本地 Git 记录，不调用 GitHub，不推送。传入 `--submit` 才会核对在线主线、
推送已检查的提交，并创建或复用 PR。默认标题取最近提交首行。提交到公开仓库前请检查标题、正文与差异中没有内部信息。

```sh
python3 -I -B "$PR" --base main --submit --auto \
  --title "改善创作页标题的显示" --body "已完成小程序检查和页面回归。"
```

后端和管理台使用 `--base backend-main`。有跨端依赖时，先让另一端的提交在 GitHub 可达，
本地也需具备该提交。执行下例前，切换到后端任务工作区。

```sh
python3 -I -B "$PR" --base backend-main --submit \
  --paired-sha "$(git rev-parse --verify refs/remotes/origin/main)"
```

小程序 PR 自动写入 `Paired-Backend-SHA`，后端 PR 写入 `Paired-Frontend-SHA`。
省略 `--paired-sha` 时，沿用现有工作流在检查开始时冻结另一条主线的规则。
指定了对侧功能分支提交时，使用人工审查。申请自动合并时只能指定对侧主线当前的完整提交号。

## 合并条件

- 只接受干净的 `feat/*` 或 `fix/*`，且最新目标主线必须是当前提交的祖先。发现远端前进时，先更新本地远端跟踪记录，在任务分支合入主线、解决冲突并重新测试。
- `auto` 覆盖 [允许清单](policy.py) 中的少量小程序和管理台样式、展示图片。`none` 表示仅普通 Markdown 文档，发布时可跳过。未列入清单的路径、删除文件、链接及权限变化交给人工审查。重命名会分别检查新旧路径。
- 只有显式 `--submit --auto` 且分类为 `auto` 时才申请自动合并。其他变更仍会创建人工审查 PR。申请人须有维护或管理员权限，并有权读取[主线保护配置](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection)。
- 仓库须允许自动合并及合并提交。目标主线须强制 PR、约束管理员、禁止强推及删除，并要求分支保持最新。必要状态必须来自 GitHub Actions，具体名称见 [CHECKS](pr.py)。保护缺失时停止，不降级为直接合并。
- 仅复用本人在同仓库、同任务分支、同目标主线的开放非草稿 PR。已有标题和正文原样保留，配对标记须与命令一致。已有自动合并请求时，追加提交前先在 GitHub 取消该请求。未完成的检查由 GitHub 等待，冲突和失败需修复后再申请。超时或中断先核对远端，重复运行会复用已确认的 PR。
- 入口调用 [gh pr merge](https://cli.github.com/manual/gh_pr_merge) 时绑定当前提交，不使用管理员绕过。若由其他途径继续推送，GitHub 对已有写权限者可能保留[原自动合并设置](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request)。本工具不限制其他客户端，生产端还须独立审核最终提交、审批及配对验收记录。

## 验证

在小程序仓库根目录执行以下命令。测试使用临时 Git 仓库，模拟 GitHub 和推送，不会写入真实远端。

```sh
python3 -B -m unittest discover -s scripts/team -p 'test_p*.py'
```
