# V3 云发布凭据录入

将已审核的 [enroll.py](enroll.py) 安装在部署机的 `/opt/zhongshu-v3-cloud/enroll.py`。安装目录和脚本由 root 管理，服务账号不可写。使用 Python 3.9 以上及 `/usr/bin/systemd-creds`。录入程序仅校验和加密，不启动发布、上传、定时器或服务。

## 生成前的人工核对

在 [GitHub 细粒度令牌设置](https://github.com/settings/personal-access-tokens/new) 选资源所有者 `phlong026`，在 **Only select repositories** 中仅勾选 `zhongshu-ai-platform-v3`。仓库权限仅给 Actions 和 Contents 各 **Read-only**，Metadata 为默认读取，其他权限保持 **No access**。设置到期时间并提前安排轮换。禁止共享个人开发用令牌。

程序通过 TLS 直连 `api.github.com`，验证登录、目标公开仓库、两条主线的提交引用，并检查 `/user/repos` 能否发现额外私有仓库。一旦发现便停止。随后选择尚未过期的 `delivery-lite`，验证[制品下载接口](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact)返回指向 HTTPS 的 302。程序既不访问该临时链接，也不转发 Authorization。其他接口不接受重定向。若已无有效制品，需先完成一次主线配对构建。

**权限边界需人工核对。** [GitHub 令牌说明](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)明确公开仓库始终可读。成功读取本项目、未发现其他私有仓库，都不能证明只勾选了一个公开仓库，也不能排除写权限或额外账号权限。程序不通过写入请求探测权限。仓库改为私有时需先重新审核此流程。

微信侧只接受本项目的代码上传密钥。程序仅检查单份未加密 PEM 的边界和编码，不验证密钥归属或可用性。上传前仍须按[微信上传说明](WECHAT.md)核对 AppID、机器人、出口白名单和真实上传回执。

## 输入与轮换

由可信入口通过固定服务器的 SSH 标准输入管道调用下列远端命令。GitHub 输入为无换行、无空格的细粒度令牌。微信输入为原始 PEM 字节。禁止把密钥放入聊天、脚本、命令行、环境变量、追踪日志或项目文件。不要启用 shell 命令展开跟踪或分配远端终端。

```sh
sudo -n python3 -I -B /opt/zhongshu-v3-cloud/enroll.py github
sudo -n python3 -I -B /opt/zhongshu-v3-cloud/enroll.py wechat
```

首次录入仅允许新建，已有密文时会拒绝覆盖。轮换只在对应密文已存在且为 root 所有的独立普通文件、权限为 `0600` 时生效。确认新凭据的权限和用途后，在同一命令末尾显式加 `--rotate`。成功替换后旧密文不会自动备份。保留前一个仍有效的凭据直至授权验证完成，必要时通过同一轮换入口重新录入，随后按平台要求撤销旧凭据。

录入使用 [systemd-creds encrypt](https://www.freedesktop.org/software/systemd/man/latest/systemd-creds.html) 的管道输入和输出，只有密文在目标文件系统内临时写入，以 `0600` 原子发布。主机默认加密方式可能初始化主机凭据密钥，密文不能直接迁移到其他主机。网络或加密失败时保留原密文。若替换期间发生磁盘故障，先核对密文文件状态再重试，不打印或导出密文。

定时服务每轮从密文解密 GitHub 只读凭据到内存，凭据不存在时仅记录等待状态。微信凭据只由独立低权限进程使用。其他服务如需挂载相应凭据，可使用 [LoadCredentialEncrypted](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#LoadCredentialEncrypted=) 配置，具体挂载名须与加密时绑定的名字一致。

```ini
LoadCredentialEncrypted=wechat:/etc/credstore.encrypted/zhongshu-v3-wechat.cred
```

返回值 0 表示密文保存成功，1 表示录入未确认成功，2 表示命令参数错误。运行中的服务不会自动刷新其凭据副本，需在下次服务启动后验证实际读取。请勿用输出明文的解密命令检查录入结果。

## 离线验证

在本目录执行 `python3 -I -B test_enroll.py -v`。测试仅使用临时目录和伪造输入，模拟 HTTPS 与 systemd-creds，不使用真实凭据。
