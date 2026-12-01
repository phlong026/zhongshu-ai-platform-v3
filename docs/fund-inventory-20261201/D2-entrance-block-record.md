# D2 A 入口 B 前缀封堵操作记录（2026-12-01）

背景：全栈审计遗留项 D2。平台 B 的 `/admin-api/platform|franchise`、`/app-api/platform|franchise` 前缀不应出现在 A 的三个公网入口（api2.zszhj.com、api.zszhj.com、zszhj.com）。

## 封堵前核对（2026-12-01 实测）

- 近 14 天 nginx 访问日志 85,785 行中，A 入口上 B 前缀请求 **0 条**。
- B→A 内部调用不经 nginx B 前缀：design provider 使用独立 `zhongshu_design_provider` 库（127.0.0.1:55433 容器内），xpay 回调走 `/design/v1/payments/xpay/push`（无 /app-api 包装）。
- 结论：封堵不影响任何现网真实流量。

## 变更内容

`/etc/nginx/sites-enabled/api2.zszhj.com.conf`（443 块）与 `/etc/nginx/sites-enabled/zhongshu.conf`（api.zszhj.com、zszhj.com 两个 443 块）各插入：

```nginx
location ~ ^/(admin-api|app-api)/(platform|franchise)(/|$) { return 404; }
```

regex location 优先于普通 prefix 匹配，`=` 精确匹配（xpay push、/admin 301）不受影响。

## 回归验证（封堵后公网实测）

| 探测 | 结果 |
|---|---|
| api.zszhj.com/admin-api/platform/auth/login-policy | 404 ✅ |
| api.zszhj.com/app-api/franchise/posts/mine | 404 ✅ |
| api2.zszhj.com/admin-api/platform/posts/mine | 404 ✅ |
| zszhj.com/admin-api/platform/x · app-api/platform/x | 404 ✅ |
| api.zszhj.com/actuator/health · api2 同 | 200 ✅ |
| api.zszhj.com/admin-api/system/auth/get-permission-info | 200 ✅（A 自身 admin-api 通） |
| zszhj.com/admin/ | 200 ✅（A 管理台静态） |
| api.zszhj.com/design/v1/payments/xpay/push (GET) | 403（A 鉴权拒绝，代理通）✅ |
| platform.zszhj.com/admin-api/platform/auth/login-policy (tenant-id:1) | 200 ✅（B 不受影响） |

## 配套整改

`include /etc/nginx/sites-enabled/*` 是全通配——本次新增的 `.bak` 备份文件会被当作站点配置二次加载（nginx -t 报 conflicting server name warn）。两个备份已挪至 `/etc/nginx/backup-snapshots/`（不在 include 通配内），重载后告警归零。后续在 sites-enabled 留备份一律放该目录。

## 回滚

```bash
sudo cp /etc/nginx/backup-snapshots/{api2.zszhj.com.conf,zhongshu.conf}.bak-20261201-d2-block /etc/nginx/sites-enabled/   # 还原到封堵前
sudo nginx -t && sudo nginx -s reload
```

## 后续观察（七天）

每天抽查一次 A 入口日志：`grep -cE '(admin-api|app-api)/(platform|franchise)' /var/log/nginx/access.log*`——出现命中即说明有客户端仍按旧前缀调用 A（预期 0，可放行退役）。
