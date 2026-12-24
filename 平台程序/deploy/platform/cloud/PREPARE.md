# 从配对验收包生成服务器发布目录

[`prepare.py`](prepare.py) 只处理 [配对工作流](../../../../.github/workflows/paired-release.yml) 生成的 `delivery-lite` ZIP。它在本机磁盘上校验并生成 [发布执行器](../RELEASE_EXECUTOR.md) 的输入，不访问网络、数据库或 systemd，不执行包内代码，也不上传微信。

## 调用前

1. 由受信发布服务核准仓库、工作流、事件、两条主线的完整提交、检查结论、运行编号及尝试次数。下载该次运行对应的唯一轻量包，或按[分模块传输流程](README.md#分模块传输和复核)从索引、线上已校验的文件及缺失区间重建同一份 ZIP，独立取得 GitHub API 返回的制品 SHA-256。仅验证 ZIP 与包内清单相符，无法证明发布已获授权。
2. 从该后端提交解析仓库根树及 `平台程序/admin-ui` 子树的完整 Git 对象 ID。使用本次发布批准的旧 JAR、旧管理台 `index.html` 指纹和 Flyway 签名。执行器在切换前会重新核对目标机器实况。
3. 使用只有发布服务可写的父目录，目标子目录必须不存在，命名遵循 `<prefix>-<后端提交前8位>-<随机字母数字后缀>`。预留下载文件之外的快照、两个制品及 Web 检查空间，设置调用超时和系统资源上限。

在本目录执行下列命令。变量由受信调用方提供，摘要为无前缀的 64 位小写十六进制，Git 对象 ID 为 40 位小写十六进制，Flyway 签名形如 `记录数|0|32位小写十六进制`。

```sh
python3 -I -B prepare.py \
  --zip "$DELIVERY_ZIP" --digest "$ARTIFACT_SHA256" --output "$NEW_RELEASE" \
  --frontend "$FRONTEND_SHA" --backend "$BACKEND_SHA" \
  --tree "$BACKEND_TREE" --web-tree "$ADMIN_UI_TREE" \
  --old-jar "$OLD_JAR_SHA256" --old-web "$OLD_INDEX_SHA256" \
  --flyway "$FLYWAY_SIGNATURE" --prefix "$RELEASE_PREFIX"
```

退出码为 0 表示制品准备完成。标准输出是一行 JSON，包含两端提交、ZIP、JAR、管理台压缩包、首页摘要及核对的 Web 文件数。发布服务应将其与运行编号和制品编号一并留存。若失败，停止本轮，不自动改取其他包。

## 校验与产物

- 先验证私有快照的 ZIP 摘要。只接受七项常规文件，拒绝重复、遗漏、路径别名、链接及异常大小。核对 `manifest.json`、`acceptance.json` 中的双提交、配对选择及外部交接证据，并要求迁移恢复、回退和不兼容旧版拦截演练通过。
- `SHA256SUMS` 对应完整离线包，必须与验收记录相符。轻量包不含完整离线包，无法在此重算它的摘要。JAR 按 CI 清单核对，`admin-web.tgz` 逐个核对所有 `web/admin/` 文件，拒绝路径穿越、重复成员、链接、设备、缺失或多余文件。每个 Web 文件上限 32 MiB，解压后的 tar 上限 256 MiB，最多 10,000 个成员。ZIP 上限 512 MiB，JAR 与 Web 压缩包上限分别为 384、128 MiB。
- 发布目录包含 `platform.jar`、`admin-web.tgz`、`manifest.json` 和 `release-spec.json`。目录权限 0755，制品 0644，两份清单 0600。脚本只生成固定规格，禁止从下载包注入启动参数、探针或执行器。
- 由调用方在此后放入受信版本的 `release_executor.py` 并运行 `validate` 和 `preflight`。执行器会从两个 HTML 入口计算实际 Web 探针，检查迁移资源与生产签名。出现数据库迁移或需要专项业务断言时走独立审查流程。准备完成不代表上线成功，微信版本另行核验。

## 离线检查

```sh
python3 -I -B test_prepare.py -v
(cd .. && python3 -B -m unittest -v test_release_executor)
```

测试会生成一次性样本，将输出交给仓内执行器的纯校验函数，覆盖损坏、超限、证据不一致、链接、路径逃逸及目录保护。压缩包风险与系统资源控制参见 [Python ZIP 文档](https://docs.python.org/3/library/zipfile.html#decompression-pitfalls) 和 [Python tar 校验建议](https://docs.python.org/3/library/tarfile.html#hints-for-further-verification)。
