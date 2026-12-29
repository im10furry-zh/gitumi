# Gitumi

[![CI](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml)

**输入用户名，看参与过哪些项目。输入仓库名，看谁在为它提交改动。**

Gitumi（吉图米）把 GitHub 的公开 PR 和 GitLab 的公开 MR 整理成一个瀑布流网页。部署一次，访客打开链接就能浏览。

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
| `https://gitlab.com/gitlab-examples/nodejs` | 查看项目 README、按作者筛选 MR，或订阅整个项目的 RSS。 |

想找某次改动，可以按日期、状态、标签和改动行数筛选。时间轴记录每条 PR 或 MR 的创建、合并和关闭时间。「同步记录」还可以回看站点过去保存的快照。

## 把成果放进自己的 README

打开一条 PR、贡献卡片或 Star 图，选择 **MD → 下载 Markdown 和配图**。解压后把 PNG 放在自己仓库的 README 旁边，粘贴导出的 Markdown 即可。图片保留导出时的数据，原站离线后仍然可以查看。

| [PR 卡片 · monero-gui #4820](https://github.com/monero-project/monero-gui/pull/4820) | [Star 趋势 · Vite](https://github.com/vitejs/vite) |
| --- | --- |
| ![PR 卡片展示标题、作者、文件数和代码增减行数](.github/images/zh-card.png) | ![Vite 近 90 天的累计 Star 估算曲线](.github/images/zh-trend.png) |

个人贡献按本人发起的 PR 和 MR 统计。Star 按仓库统计，自有项目、Fork 和上游各自计数。同一平台实例最多可以同时对比 6 个仓库。

## 部署网站

### Cloudflare

点击[一键部署](https://deploy.workers.cloudflare.com/?url=https://github.com/im10furry-zh/gitumi)，把 `GITUMI_USER` 填成 GitHub 用户名或 `owner/repo`。确认 Worker 和 D1 数据库后，打开生成的 `workers.dev` 地址。

可使用 [Workers 免费额度](https://developers.cloudflare.com/workers/platform/limits/)和 [D1 免费额度](https://developers.cloudflare.com/d1/platform/pricing/)。云端每个账号或项目读取最近 100 条公开记录，首次访问时自动建表。

### Docker

从[发布页](https://github.com/im10furry-zh/gitumi/releases/latest)下载与服务器架构匹配的 Linux 镜像。ARM64 服务器将下面的 `amd64` 换成 `arm64`。

```sh
docker load -i gitumi-1.0.0-linux-amd64.tar.gz
docker run -d --name gitumi --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v gitumi-data:/data \
  -e GITUMI_USER=vitejs/vite gitumi:1.0.0
```

也可以在源码根目录执行 `docker compose up -d --build`。

打开 [localhost:8787](http://127.0.0.1:8787/)。SQLite 数据保存在 `/data`。对外开放时，将网站域名通过 HTTPS 反向代理到本机端口，并把 `GITUMI_PUBLIC_URL` 设为公开访问地址。

## 配置

| 变量 | 用途 |
| --- | --- |
| `GITUMI_USER` | 首页默认展示的 GitHub 用户名或 `owner/repo`。 |
| `GITUMI_TOKEN` | 可选的服务端 GitHub 令牌，只授予读取公开数据所需的权限。 |
| `GITUMI_SOURCES` | Docker 容器内挂载的 [GitLab 实例配置文件](config/sources.example.yaml)路径。 |
| `GITUMI_GITLAB_URL` 和 `GITUMI_GITLAB_DEFAULT` | Workers 版可添加一个允许公开访问的自部署 GitLab，分别填写 HTTPS 地址和默认账号或项目。 |

在「外观」里调整卡片样式、上传封面或导入 [YAML 主题](config/ocean.theme.yaml)。界面跟随浏览器语言，支持简体中文、繁体中文、英语和日语。

站点展示公开活动，访客共享已保存的快照。统计以当前加载的记录为准。部分 Star 缺少加星日期，已取消的 Star 也可能无法追溯，图表会标记估算值或可见范围。

[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt)
