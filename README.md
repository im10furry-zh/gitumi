# Gitumi

[![CI](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/im10furry-zh/gitumi/actions/workflows/ci.yml)

**See where a developer contributes and who contributes to a project.**

Enter a username or paste a repository URL. Gitumi brings public GitHub and GitLab issues, pull requests and merge requests together on a web page you can host yourself.

[Live site](https://gitumi.im10furry.cn/) · [简体中文](README.zh-CN.md) · [Docker](#docker) · [Cloudflare](#cloudflare) · [MIT](LICENSE)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/im10furry-zh/gitumi)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/en-dark.png">
  <img src=".github/images/en-light.png" alt="Gitumi showing a developer’s pull requests, with a summary and a masonry feed of change cards.">
</picture>

## Explore

Type a username or a repository in the top bar. You can also paste a GitHub or GitLab URL.

| Input | What to look for |
| --- | --- |
| `im10furry-zh` | Open **Analytics** to see how many PRs the developer opened in each repository and which ones merged. |
| `vitejs/vite` | Browse the [project’s contributors](.github/images/en-project.png), exclude bots, or see which PRs are still open. |
| `vitejs/vite#24653` | Open one issue directly. GitHub and GitLab issue URLs work too. |
| `https://gitlab.com/gitlab-examples/nodejs` | Read the project README, filter MRs by author, or subscribe to the project’s RSS feed. |

Open **Issues** for reports filed by a developer or in a repository. Filter by author, repository or label, open the full discussion on the source site, or subscribe to the separate Issues RSS feed. Pull requests are counted separately.

Filter the activity feed by date, status, labels or lines changed. Open **Timeline** to see when changes were proposed, merged or closed. The separate sync history shows how the data looked when your site last checked.

## Share a change

Open a PR, a contribution report or a star chart. Choose **Copy** for a link, image or Markdown. Choose **Download → Markdown with image** for a ZIP. Keep the image next to your README and paste in the exported Markdown. The image is a snapshot, so readers can see it even when your Gitumi site is offline.

| [Pull request · monero-gui #4820](https://github.com/monero-project/monero-gui/pull/4820) | [Star history · Vite](https://github.com/vitejs/vite) |
| --- | --- |
| ![A pull request card with the title, author, files and line changes](.github/images/en-card.png) | ![Vite’s estimated cumulative stars over a 90-day window](.github/images/en-trend.png) |

Contribution counts come from authored PRs and MRs. Stars belong to repositories. Gitumi keeps forks separate from their upstream projects and lets you compare up to six repositories on the same host.

## Deploy

### Cloudflare

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/im10furry-zh/gitumi) and set `GITUMI_USER` to a GitHub username or `owner/repo`. Confirm the Worker and D1 database in the setup screen, then open the resulting `workers.dev` URL.

The Worker uses [Cloudflare’s free tier](https://developers.cloudflare.com/workers/platform/limits/) and initializes its [D1 database](https://developers.cloudflare.com/d1/platform/pricing/) on the first visit. Both backends start with the latest 100 PRs or MRs. Load older pages on demand, up to 1,000 records. Refresh updates the newest page and keeps older pages at their last observed state while the result windows overlap. Provider quotas apply.

### Docker

Download the Linux image for your CPU from [Releases](https://github.com/im10furry-zh/gitumi/releases/latest). For ARM64, replace `amd64` with `arm64`.

```sh
docker load -i gitumi-1.0.0-linux-amd64.tar.gz
docker run -d --name gitumi --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v gitumi-data:/data \
  -e GITUMI_USER=vitejs/vite gitumi:1.0.0
```

For the latest features, including Issues and optional GitHub sign-in, build from `main` with `docker compose up -d --build` in the repository root. The v1.0.0 images predate these additions.

Open [localhost:8787](http://127.0.0.1:8787/). Gitumi stores SQLite data in `/data`. To share the site, put the loopback port behind an HTTPS reverse proxy and set `GITUMI_PUBLIC_URL` to your public origin.

## Optional GitHub sign-in

Anonymous feeds show cached line counts. Gitumi fetches missing counts when you open a card, sort by changes or filter by lines. If the provider limits these requests, the tab remembers the retry time across reloads. The rest of the feed stays available.

Anonymous browsing works out of the box. To let visitors use their own [GitHub API allowance](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [register an OAuth App](https://github.com/settings/applications/new) with the callback URL `https://your-site.example/oauth/github/callback`. In Workers, set `GITUMI_OAUTH_CLIENT_ID` and store `GITUMI_OAUTH_CLIENT_SECRET` as a secret. In Compose, pass both values through the server environment and set `GITUMI_PUBLIC_URL` to the exact HTTPS origin.

Gitumi requests read-only public access with no OAuth scopes. The server exchanges a PKCE authorization code once and returns the token without storing it. The tab sends authenticated requests directly to GitHub. Its token and signed-in snapshots stay in memory, separate from the public site history. Signing out, reloading or closing the tab clears the local session. Revoke the grant in [GitHub settings](https://github.com/settings/applications). Keep callback query strings and token responses out of proxy logs.

## Search and link previews

Gitumi serves page titles, summaries, canonical URLs, RSS links and structured data in the initial HTML. Profiles, repositories, PRs, MRs and issues have shareable paths. For example, [vitejs/vite#24653](https://gitumi.im10furry.cn/r/vitejs/vite/issues/24653) opens the issue directly. Older `#issue/…` links still work.

The site publishes [robots.txt](https://gitumi.im10furry.cn/robots.txt) and a [sitemap](https://gitumi.im10furry.cn/sitemap.xml) automatically. Each configured GitLab instance has its own sitemap at `/s/<id>/sitemap.xml`. Each sitemap lists its default account or project and available public entries from its cache. Visitor searches stay out of the sitemap.

## Settings

| Variable | Use |
| --- | --- |
| `GITUMI_USER` | GitHub username or `owner/repo` to show on the homepage. |
| `GITUMI_PUBLIC_URL` | Public origin for canonical URLs, link previews and sitemaps, such as `https://gitumi.example`. Defaults to the request origin. |
| `GITUMI_TOKEN` | Optional server-side GitHub token. Restrict it to public data. |
| `GITUMI_SOURCES` | Docker path to a mounted [GitLab configuration](config/sources.example.yaml). |
| `GITUMI_GITLAB_URL` and `GITUMI_GITLAB_DEFAULT` | Workers only. Add a public, self-managed GitLab instance using its HTTPS URL and a default user or project. |

Use **Appearance** to change the theme, upload a cover or import [YAML](config/ocean.theme.yaml). The interface follows your browser language and supports English, Simplified Chinese, Traditional Chinese and Japanese.

Gitumi tracks public activity. Visitors share the site's snapshots. Analytics cover the loaded results. Star history can be incomplete when historical dates are unavailable or stars have been removed.

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)
