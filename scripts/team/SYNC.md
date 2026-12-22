# 多端开发同步

每台 Mac 或 Linux 开发机维护一份允许更新的目录清单。定时任务每 60 秒尝试取回 GitHub 主线，当前分支、跟踪关系及工作区安全检查全部通过后才快进。离线、休眠、未登录或上次任务仍在运行时，下一次有效检查再继续。提交尚未推送时，别的电脑无法通过 GitHub 获取。

## 登记开发目录

需要 `/usr/bin/git`（Git 2.31 及以上）、`/usr/bin/python3`（Python 3.9 及以上），以及 macOS 登录会话或 Linux 用户级 systemd。运行命令的目录为小程序仓库根目录。先用 `git worktree list` 和各目录的 `git status -sb` 核对现有分支。项目的 origin 必须是以下地址之一，拉取和推送地址均需匹配。

- `https://github.com/phlong026/zhongshu-ai-platform-v3.git`
- `git@github.com:phlong026/zhongshu-ai-platform-v3.git`

使用 SSH 时需要已验证的主机记录和非交互访问。HTTPS 支持从系统设置取得本机回环代理。同步工具不保存凭据。

首次在用户目录建立仅限本人写入的配置目录。

```sh
mkdir -p -m 700 "$HOME/.config/zhongshu-v3-dev-sync"
```

在此目录保存 `targets.json`。示例中的路径要替换为实际存在的绝对路径，不使用符号链接或 `~`。只登记已准备好的工作区，可单独登记一条主线。

```json
[
  {"path": "/home/developer/v3-mini", "branch": "main", "upstream": "origin/main"},
  {"path": "/home/developer/v3-server", "branch": "sync/backend-main", "upstream": "origin/backend-main"}
]
```

`main`、`sync/main` 跟踪 `origin/main`，`backend-main`、`sync/backend-main` 跟踪 `origin/backend-main`。同一 Git 仓库的工作树合并为一次 fetch，只取已登记主线，不清理其他引用、不写 FETCH_HEAD。

**已有生产同步的电脑**须将生产副本与开发目录分开。工具拒收 `~/.local/share/zhongshu-v3-production` 及原有 `~/.config/zhongshu-platform-b/production-sync/targets.json` 仍登记的目录。转交前备份原清单、提醒程序及相关任务，先核对其目录数量校验，保留两个生产副本和生产核验逻辑，再将开发目录交给新任务。避免同时启动两个写入相同工作区的同步程序。

## 立即同步与新任务

```sh
python3 -I -B scripts/team/sync.py
python3 -I -B scripts/team/sync.py --start main feat/report-layout "$HOME/worktrees/report-layout"
python3 -I -B scripts/team/sync.py --start backend-main fix/report-filter "$HOME/worktrees/report-filter"
```

`--start` 在同步后，从清单里第一个已就绪的对应工作区，按本轮确认的准确提交号建立独立的 `feat/` 或 `fix/` 分支。目标必须为尚不存在的绝对路径，不能嵌入现有工作树。新分支不跟踪主线。已有未保存的编辑器缓冲区无法被 Git 检测，日常编辑和跨端接续请使用独立任务分支，保持同步目录空闲。

## 安装与停用

先手动检查一轮，确认清单和结果正确，再从已审查的代码版本安装。安装工具把独立脚本复制到 `~/.local/share/zhongshu-v3-dev-sync/sync.py`，定时任务只运行该副本，开发目录更新不会自行替换后台程序。可从任意目录用 `python3 -I -B "$HOME/.local/share/zhongshu-v3-dev-sync/sync.py"` 立即同步。

```sh
python3 -I -B scripts/team/install_sync.py install
cat "$HOME/.config/zhongshu-v3-dev-sync/status.json"
```

macOS 可用 `launchctl print "gui/$(id -u)/local.zhongshu.v3.dev-sync"` 查看调度状态。若后台无法访问文稿，检查系统授予调度程序的目录权限或改用允许访问的独立开发目录。Linux 可用 `systemctl --user status local.zhongshu.v3.dev-sync.timer` 查看计时器。离开登录会话后是否继续运行取决于本机用户服务配置。

停用保留配置、脚本和上次状态。升级前先停用，确认本轮已结束后重新安装。若需回退，从上一个已验证版本重新安装。恢复旧生产同步清单前先确认开发同步已停用，避免两个服务争抢。恢复调度不改变本地分支历史。

```sh
python3 -I -B scripts/team/install_sync.py disable
```

两个脚本均支持 `--config /绝对路径/targets.json`。同一设备应使用唯一配置目录。状态与互斥锁都放在清单旁，不要放在仓库里。

## 判断结果

- `status.json` 的 `time` 是本轮检查时间。每行有分支、状态和可确认的提交号。核对时间可以区别新结果和上次运行留下的旧结果。
- `current` 已一致，`updated` 已快进。遇到本地领先、分叉、被忽略的文件即将被覆盖、存在未提交或未跟踪的文件、操作中、切换分支或历史回退时会跳过，原因见 `reason`。工具不会自动暂存、重置、推送、合并 PR 或部署。
- 如果 GitHub 不可达或取回失败，会记录 `error`，不使用上轮缓存更新工作区。不同仓库分别处理。主线历史回退或被重写时，保留本地现场并人工核对 GitHub 和本地提交关系。
- 同步命令退出码 0 表示全部成功，1 为配置或执行错误，2 为存在保护性跳过，3 为同一配置目录下已有任务运行。使用 `--start` 成功创建新工作树后返回 0，其余工作区状态仍可在报告中查看。

## 隔离验证

```sh
python3 -I -B -m unittest discover -s scripts/team -p test_sync.py -v
```

测试使用临时本地仓库，不连接真实远端、不安装调度服务。覆盖快进、互斥、远端错配、脏工作区、被忽略文件冲突、网络失败、主线回退、保护生产目录、建立工作树和调度描述文件。
