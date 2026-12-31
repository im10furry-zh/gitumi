# Gitumi

[![CI](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml)

**输入用户名，看参与过哪些项目。输入仓库名，看谁在为它提交改动。**

Gitumi（吉图米）把 GitHub 和 GitLab 上的公开 PR、MR 和 Issue 整理成开发者或项目主页。部署一次，访客打开链接就能浏览。

[在线体验](https://gitumi.im10furry.cn/) · [English](README.md) · [Docker 部署](#docker) · [Cloudflare 部署](#cloudflare) · [MIT 许可](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/im10furry-zh/gitumi)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/zh-dark.png">
  <img src=".github/images/zh-light.png" alt="Gitumi 的开发者主页，上方汇总 PR 状态，下方按内容长短排列改动卡片。">
</picture>

## 从一个名字开始

在顶部输入用户名或仓库名，也可以直接粘贴 GitHub 或 GitLab 链接。

| 输入 | 可以看到什么 |
| --- | --- |
| `im10furry-zh` | 在「统计分析」中查看这个账号给哪些仓库提过 PR，哪些已经合并。 |
| `vitejs/vite` | 浏览[项目贡献者排行](.github/images/zh-project.png)，排除机器人，按作者查看具体改动。 |
| `vitejs/vite#24653` | 直接查看一条 Issue。也可以粘贴 GitHub 或 GitLab 的 Issue 链接。 |
| `https://gitlab.com/gitlab-examples/nodejs` | 查看项目 README、按作者筛选 MR，或订阅整个项目的 RSS。 |

打开 **Issues**，查看开发者发起的议题或仓库收到的问题。按作者、仓库或标签筛选，也可以订阅独立的 Issue RSS，或跳转到源站新建 Issue。议题和代码改动分别统计。

想找某次改动，可以按日期、状态、标签和改动行数筛选。时间轴记录每条 PR 或 MR 的创建、合并和关闭时间。「同步记录」还可以回看站点过去保存的快照。

## 把成果放进自己的 README

打开一条 PR、贡献卡片或 Star 图，在「复制」里选择链接、图片或 Markdown。需要打包时，选择 **下载 → Markdown 图文包**。解压后把 PNG 放在自己仓库的 README 旁边，粘贴导出的 Markdown 即可。图片保留导出时的数据，原站离线后仍然可以查看。

| [PR 卡片 · monero-gui #4820](https://github.com/monero-project/monero-gui/pull/4820) | [Star 趋势 · Vite](https://github.com/vitejs/vite) |
| --- | --- |
| ![PR 卡片展示标题、作者、文件数和代码增减行数](.github/images/zh-card.png) | ![Vite 近 90 天的累计 Star 估算曲线](.github/images/zh-trend.png) |

个人贡献按本人发起的 PR 和 MR 统计。Star 按仓库统计，自有项目、Fork 和上游各自计数。同一平台实例最多可以同时对比 6 个仓库。

## 部署网站

### Cloudflare

点击[一键部署](https://deploy.workers.cloudflare.com/?url=https://github.com/im10furry-zh/gitumi)，把 `GITUMI_USER` 填成 GitHub 用户名或 `owner/repo`。确认 Worker 和 D1 数据库后，打开生成的 `workers.dev` 地址。

可使用 [Workers 免费额度](https://developers.cloudflare.com/workers/platform/limits/)和 [D1 免费额度](https://developers.cloudflare.com/d1/platform/pricing/)。首次访问时自动建表。两种部署方式默认读取最近 100 条公开 PR 或 MR，按需翻页，最多 1,000 条。刷新时更新最新一页，结果范围仍有重叠时保留较早页面上次读取的状态。

### Docker

从[发布页](https://github.com/im10furry-zh/gitumi/releases/latest)下载与服务器架构匹配的 Linux 镜像。ARM64 服务器将下面的 `amd64` 换成 `arm64`。

```sh
docker load -i gitumi-1.0.0-linux-amd64.tar.gz
docker run -d --name gitumi --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v gitumi-data:/data \
  -e GITUMI_USER=vitejs/vite gitumi:1.0.0
```

要使用 Issues、可选的 GitHub 登录等新功能，请在 `main` 分支的源码根目录运行 `docker compose up -d --build`。v1.0.0 镜像发布时尚未包含这些功能。

打开 [localhost:8787](http://127.0.0.1:8787/)。SQLite 数据保存在 `/data`。对外开放时，将网站域名通过 HTTPS 反向代理到本机端口，并把 `GITUMI_PUBLIC_URL` 设为公开访问地址。

<a id="feishu"></a>

## 飞书通知

站长可以在 `/admin` 订阅公开开发者或项目的 PR、MR 和 Issue 动态。项目还可订阅每满 100 颗 Star 的提醒，Fork 单独计算。管理端默认关闭，普通 GitHub 登录不提供管理权限。

**Cloudflare**　在可信终端打开已部署站点的源码目录，使用 Node.js 24 或更高版本。把示例域名换成本站实际的 HTTPS 地址。如果 Worker 名称不是 `gitumi`，在初始化命令后加 `--name=实际名称`。

```sh
pnpm install --frozen-lockfile
pnpm exec wrangler login
node tools/admin.mjs cloudflare https://gitumi.example
```

**Docker**　使用 `main` 的源码和 HTTPS 反代。把 `172.18.0.1` 换成容器实际看到的反代 IP。反代须保留原始 Host，覆盖 `X-Forwarded-Proto` 和 `X-Forwarded-For`，只转发真实客户端地址。

```sh
node tools/admin.mjs docker https://gitumi.example --proxy=172.18.0.1
docker compose -f compose.yaml -f .gitumi-admin/compose.yaml up -d --build --force-recreate
```

保存终端仅显示一次的管理令牌。首次初始化生成独立随机令牌和通知密钥，向 Worker Secrets 或 Compose Secrets 写入令牌校验值与通知密钥。不要在 CI 里运行初始化命令。Docker 更新时继续使用上面的两个 Compose 文件，保护并备份 `.gitumi-admin/`。如需重置登录令牌，在初始化命令后加 `--reset-token`。旧会话随即失效，Docker 需重建容器。保留通知密钥，丢失后需要重新接入机器人。

**自定义管理密码**　已初始化的站点可以直接把密码填入 Cloudflare 的 `GITUMI_ADMIN_TOKEN_HASH` 密钥，Docker 则写入受保护的 `.gitumi-admin/token-hash` 文件。保留 `GITUMI_NOTIFY_KEY`。部署 Worker 或重建容器后，在 `/admin` 输入同一密码登录。更换密码会使原凭据和旧会话失效。

密码支持中文、空格和符号，去掉首尾空格后至少 8 个字符，全长最多 256 个字符。登录时保留首尾空格。请用密码管理器生成独立的长随机密码，只保存在密钥配置中。恰好 64 位的十六进制值始终按 SHA-256 哈希处理，已有哈希无需修改，登录时照常输入对应的原密码或令牌。

1. 在飞书群内添加[自定义机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)，打开签名校验。登录本站 `/admin`，填写机器人备注、Webhook 和签名密钥，点击「保存并测试」。输入群内收到的六位验证码确认接入。
2. 选择订阅对象和接收类型。首次采集只建基线，此后每 15 分钟检查一次。可选发现后发送或每天 09:00（UTC+8）汇总。轮询可能遗漏两轮之间的短暂变化。暂停后恢复仅处理新动态。
3. 也可由部署者通过机密变量 `GITUMI_FEISHU_WEBHOOK` 预置一个机器人，建议同时设置 `GITUMI_FEISHU_SECRET`。只有这种方式允许不配置签名。更换地址会暂停关联规则。预置本身不会发消息。Docker 可以用同名加 `_FILE` 的变量挂载凭据文件。

管理入口限于 `GITUMI_PUBLIC_URL`，要求 `GITUMI_ADMIN_ENABLED=true`、`GITUMI_ADMIN_TOKEN_HASH` 和 `GITUMI_NOTIFY_KEY`。同一来源 15 分钟内最多连续失败 5 次。验证码有效期 5 分钟，连接测试每台机器人每分钟 1 次、全站每小时 10 次。网页提交的机器人凭据加密后保存，接口只返回配置状态。请勿在访问日志或追踪系统中记录请求体、Cookie 或飞书 Webhook。

## 可选的 GitHub 登录

匿名浏览时，卡片先显示已缓存的改动行数。打开详情、按改动量排序或筛选时，再补齐缺少的数据。若明细请求受限，标签页会记住可重试的时间，刷新后也不会重复请求，动态流仍可浏览。

默认支持匿名浏览。若想让访客使用自己的 [GitHub API 额度](https://docs.github.com/zh/rest/using-the-rest-api/rate-limits-for-the-rest-api?apiVersion=2026-03-10)，可以[注册 OAuth App](https://github.com/settings/applications/new)，将回调地址设为 `https://你的域名/oauth/github/callback`。Workers 里设置 `GITUMI_OAUTH_CLIENT_ID`，并将 `GITUMI_OAUTH_CLIENT_SECRET` 保存为机密变量。使用 Compose 时通过服务端环境变量传入这两项，同时将 `GITUMI_PUBLIC_URL` 设置为完整的 HTTPS 站点地址。

Gitumi 只读公开数据，不申请额外权限。服务端通过 PKCE 流程交换一次授权码，返回用户令牌后不保存。登录后，当前标签页直接向 GitHub 发送授权请求。令牌和登录期间的快照只在内存中保留，不写入 Cookie、站点数据库或浏览器持久存储。退出、刷新或关闭标签页会清除本地会话。要撤销应用授权，请到 [GitHub 设置](https://github.com/settings/applications)。反向代理不要记录回调查询参数或令牌响应。

## 搜索与分享预览

Gitumi 会在首屏 HTML 中生成标题、摘要、规范网址、RSS 链接和结构化数据。开发者、仓库、PR、MR 和 Issue 都可以直接分享。例如，[vitejs/vite#24653](https://gitumi.im10furry.cn/r/vitejs/vite/issues/24653) 会直接打开议题，旧的 `#issue/…` 链接也能继续使用。

站点会自动生成 [robots.txt](https://gitumi.im10furry.cn/robots.txt) 和[站点地图](https://gitumi.im10furry.cn/sitemap.xml)。每个 GitLab 实例都有独立的 `/s/<id>/sitemap.xml`。地图仅列出该数据源配置的默认账号或仓库，以及缓存中可用的公开记录，不列出访客的搜索历史。

## 配置

| 变量 | 用途 |
| --- | --- |
| `GITUMI_USER` | 首页默认展示的 GitHub 用户名或 `owner/repo`。 |
| `GITUMI_PUBLIC_URL` | 规范网址、分享预览和站点地图使用的公开站点地址，例如 `https://gitumi.example`。默认使用请求来源。 |
| `GITUMI_TOKEN` | 可选的服务端 GitHub 令牌，只授予读取公开数据所需的权限。 |
| `GITUMI_SOURCES` | Docker 容器内挂载的 [GitLab 实例配置文件](config/sources.example.yaml)路径。 |
| `GITUMI_GITLAB_URL` 和 `GITUMI_GITLAB_DEFAULT` | Workers 版可添加一个允许公开访问的自部署 GitLab，分别填写 HTTPS 地址和默认账号或项目。 |

在「外观」里调整卡片样式、上传封面或导入 [YAML 主题](config/ocean.theme.yaml)。界面跟随浏览器语言，支持简体中文、繁体中文、英语和日语。

站点展示公开活动，访客共享已保存的快照。统计以当前加载的记录为准。部分 Star 缺少加星日期，已取消的 Star 也可能无法追溯，图表会标记估算值或可见范围。

[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)
