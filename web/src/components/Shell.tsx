/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { memo, useEffect, useRef, useState, type ReactNode } from "react"
import {
    ArrowUpRight,
    Check,
    ChevronDown,
    CornerDownLeft,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    GitBranch,
    ChartNoAxesCombined,
    LayoutDashboard,
    Palette,
    RefreshCw,
    BookMarked,
    CircleDashed,
    CircleDot,
    CircleCheck,
    MessagesSquare,
    Tags,
    X,
    Menu,
    Rss,
    Copy,
    Star,
    Languages,
    Sun,
    Moon,
    Monitor,
    UserRound,
    Users,
    FolderGit2,
    ImagePlus,
    Paintbrush,
    Trash2,
    RotateCcw,
} from "lucide-react"
import type { Issue } from "../../../shared/api"
import { useUI, useFields } from "../app/store"
import {
    apiURL,
    avatarURL,
    gitlab,
    source,
    sources,
    targetPath,
    parseTarget,
    remote,
    withoutRecent,
} from "../lib/source"
import { useFeedback } from "../lib/clipboard"
import { GitHubSession } from "../features/github/GitHubSession"
import { ReadmeButton } from "./Repository"
import { Biography } from "./Biography"
import { themes, type Theme, type Feed, type summary } from "../lib/model"
import { Landscape } from "../features/appearance/Landscape"
import { useLocale, useTheme } from "../app/preferences"
import { languages, type Preference } from "../i18n"
import { motionAllowed, switchView } from "../lib/motion"
import {
    builtIn,
    removeDesign,
    selectSavedDesign,
    resetDesign,
    startEditor,
    useDesign,
} from "../features/appearance/appearance"
import { PictureLayer } from "../features/appearance/Picture"
import { navigate, openIssues } from "../app/router"
import { issuePath, pagePath } from "../lib/links"

function Subscribe() {
    const { t } = useLocale()
    const login = useUI((s) => s.login)
    const issueFeed = useUI((s) => s.tab === "issues")
    const repo = useUI((s) => (s.feed?.project || s.tab === "issues" ? "" : s.repo))
    const { message: feedback, begin } = useFeedback()
    const url =
        location.origin +
        apiURL("rss/" + encodeURIComponent(login)) +
        (issueFeed ? "?type=issues" : repo ? "?repo=" + encodeURIComponent(repo) : "")
    return (
        <Popup label={t("RSS 订阅")} className="rss" keep button={<Rss size={18} />}>
            <strong>
                {t("RSS 订阅")} · {issueFeed ? "Issues" : gitlab ? "MR" : "PR"}
            </strong>
            <p>
                {login}
                {!login.includes("/") && " · " + (repo || t("全部公开仓库"))}
            </p>
            <input readOnly aria-label={t("订阅地址")} value={url} onFocus={(e) => e.target.select()} />
            <button
                className="primary"
                onClick={async () => {
                    const show = begin()
                    try {
                        await navigator.clipboard.writeText(url)
                        show("已复制")
                    } catch {
                        document.querySelector<HTMLInputElement>(".rss input")?.select()
                        show("请手动复制")
                    }
                }}
            >
                {feedback === "已复制" ? <Check size={15} /> : <Copy size={15} />}
                <span aria-live="polite">{t(feedback || "复制订阅地址")}</span>
            </button>
            <a href={url} target="_blank" rel="noreferrer">
                {t("打开 RSS")} <ArrowUpRight size={14} />
            </a>
        </Popup>
    )
}

export function Avatar({ login }: { login: string }) {
    const [failed, fail] = useState("")
    return failed === login ? (
        <span className="fallback">{login[0].toUpperCase()}</span>
    ) : (
        <img
            loading="lazy"
            decoding="async"
            src={avatarURL(!gitlab ? login.split("/")[0] : login)}
            alt=""
            onError={() => fail(login)}
        />
    )
}

export function Github() {
    if (gitlab)
        return (
            <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M22.8 9.5 20.5 2a.8.8 0 0 0-1.5-.1l-2.7 7H7.7L5 1.9a.8.8 0 0 0-1.5.1L1.2 9.5c-1 3-.1 5 1.8 6.5l9 6.5 9-6.5c1.9-1.5 2.8-3.5 1.8-6.5Z" />
            </svg>
        )
    return <GitHubMark />
}

function GitHubMark() {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="19" height="19" aria-hidden="true">
            <path d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.79-.25.79-.56v-2.16c-3.23.7-3.91-1.37-3.91-1.37-.53-1.35-1.3-1.71-1.3-1.71-1.06-.72.08-.71.08-.71 1.17.08 1.79 1.2 1.79 1.2 1.04 1.78 2.73 1.27 3.4.97.1-.75.41-1.27.74-1.56-2.58-.3-5.3-1.29-5.3-5.74 0-1.27.46-2.31 1.2-3.12-.12-.29-.52-1.47.12-3.08 0 0 .98-.31 3.19 1.19a11 11 0 0 1 5.81 0c2.21-1.5 3.19-1.2 3.19-1.2.64 1.62.24 2.8.12 3.1a4.49 4.49 0 0 1 1.2 3.11c0 4.46-2.72 5.44-5.31 5.73.42.36.79 1.06.79 2.15v3.2c0 .31.2.67.8.56A11.6 11.6 0 0 0 12 .7Z" />
        </svg>
    )
}

export function Popup({
    label,
    button,
    children,
    className = "",
    align = "right",
    keep = false,
}: {
    label: string
    button: ReactNode
    children: ReactNode
    className?: string
    align?: string
    keep?: boolean
}) {
    const [open, toggle] = useState(false)
    const [closing, mark] = useState(false)
    const ref = useRef<HTMLDivElement>(null)
    function dismiss() {
        if (motionAllowed()) mark(true)
        toggle(false)
    }
    useEffect(() => {
        if (!closing) return
        const timer = window.setTimeout(() => mark(false), 155)
        return () => window.clearTimeout(timer)
    }, [closing])
    useEffect(() => {
        if (!open) return
        function outside(e: PointerEvent) {
            if (!ref.current?.contains(e.target as Node)) dismiss()
        }
        function key(e: KeyboardEvent) {
            if (e.key === "Escape") dismiss()
        }
        document.addEventListener("pointerdown", outside)
        document.addEventListener("keydown", key)
        return () => {
            document.removeEventListener("pointerdown", outside)
            document.removeEventListener("keydown", key)
        }
    }, [open])
    return (
        <div ref={ref} className={`popup ${className}`}>
            <button
                className="control"
                title={label}
                aria-label={label}
                aria-expanded={open}
                onClick={() => {
                    if (open) dismiss()
                    else {
                        mark(false)
                        toggle(true)
                    }
                }}
            >
                {button}
            </button>
            {(open || closing) && (
                <div
                    className={"menu " + align}
                    inert={closing}
                    aria-hidden={closing}
                    data-closing={closing ? "yes" : undefined}
                    onClick={(e) => {
                        if ((e.target as Element).closest(keep ? "[data-close]" : "button,a")) dismiss()
                    }}
                >
                    {children}
                </div>
            )}
        </div>
    )
}

export function Option({
    chosen,
    children,
    onClick,
}: {
    chosen: boolean
    children: ReactNode
    onClick: () => void
}) {
    return (
        <button className={"option" + (chosen ? " chosen" : "")} onClick={onClick}>
            {children}
            {chosen && <Check size={15} />}
        </button>
    )
}

function RecentOption({
    name,
    current,
    onSelect,
    onRemove,
}: {
    name: string
    current: boolean
    onSelect: () => void
    onRemove: () => void
}) {
    const { t } = useLocale()
    const label = t("从最近查看中删除 {name}", { name })
    const [ready, setReady] = useState(false)
    const timer = useRef(0)
    useEffect(() => () => window.clearTimeout(timer.current), [])
    function cancel() {
        window.clearTimeout(timer.current)
        setReady(false)
    }
    return (
        <div
            className="recent-option"
            data-ready={ready || undefined}
            onPointerEnter={(e) => {
                if (e.pointerType !== "touch") timer.current = window.setTimeout(() => setReady(true), 600)
            }}
            onPointerLeave={cancel}
            onPointerCancel={cancel}
        >
            <button type="button" className="option" onClick={onSelect}>
                {name.includes("/") ? <FolderGit2 size={16} /> : <UserRound size={16} />}
                <span>{name}</span>
                {current && <Check size={14} />}
            </button>
            <button
                type="button"
                className="remove-recent"
                title={label}
                aria-label={label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onRemove}
            >
                <Trash2 size={15} />
            </button>
        </div>
    )
}

function Account() {
    const { t } = useLocale()
    const {
        login,
        load,
        recent = [],
        loadingSubject,
    } = useFields("login", "load", "recent", "loadingSubject")
    const [text, change] = useState("")
    const [open, toggle] = useState(false)
    const field = useRef<HTMLInputElement>(null)
    const [instance, select] = useState(source)
    const parsed = parseTarget(text, instance)
    const last = recent.filter((name) => name.toLowerCase().includes(text.toLowerCase())).slice(0, 4)
    const examples = instance.id
        ? [instance.default].filter((v): v is string => !!v)
        : ["vitejs/vite", "vuejs/core", "antfu", "sindresorhus"]
    const submit = (name: string) => {
        toggle(false)
        field.current?.blur()
        const value = parseTarget(name || instance.default || login, instance)
        if (!value) useUI.getState().set({ error: t("请输入用户名或 owner/repo") })
        else {
            const path =
                typeof value.issue === "number"
                    ? issuePath(value.name, { repo: value.name, number: value.issue }, value.instance)
                    : targetPath(value.name, value.instance) + (value.issue ? "/issues" : "")
            if (value.instance.id !== source.id) location.assign(path)
            else if (value.issue) openIssues(path)
            else void load(value.name)
        }
        change("")
    }
    return (
        <form
            className="account"
            aria-busy={!!loadingSubject}
            onSubmit={(e) => {
                e.preventDefault()
                submit(text)
            }}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) toggle(false)
            }}
        >
            <Github />
            <input
                ref={field}
                autoComplete="off"
                spellCheck={false}
                aria-label={t("用户名或仓库")}
                title={t("用户名或仓库")}
                placeholder={open ? t("用户名或仓库") : loadingSubject || login}
                value={text}
                onChange={(e) => change(e.target.value)}
                onFocus={() => toggle(true)}
                onKeyDown={(e) => {
                    if (e.key === "Escape") {
                        change("")
                        field.current?.blur()
                    }
                }}
            />
            {text ? (
                <button type="submit" title={t("加载公开项目或账号")}>
                    <CornerDownLeft size={15} />
                </button>
            ) : (
                <button
                    type="button"
                    aria-label={t("切换账号或项目")}
                    onClick={() => {
                        field.current?.focus()
                        toggle(true)
                    }}
                >
                    <ChevronDown size={16} />
                </button>
            )}
            {open && (
                <div className="menu right">
                    {sources.length > 1 && (
                        <select
                            className="source-select"
                            value={instance.id}
                            aria-label={t("数据源")}
                            onChange={(e) => {
                                select(sources.find((v) => v.id === e.target.value) ?? source)
                                change("")
                                field.current?.focus()
                            }}
                        >
                            {sources.map((s) => (
                                <option key={s.id} value={s.id}>
                                    {s.name}
                                </option>
                            ))}
                        </select>
                    )}
                    {parsed && (
                        <button type="button" className="option selected-target" onClick={() => submit(text)}>
                            {parsed.issue ? (
                                <CircleDot size={16} />
                            ) : parsed.project ? (
                                <FolderGit2 size={16} />
                            ) : (
                                <UserRound size={16} />
                            )}
                            <span>
                                {parsed.issue ? "Issues" : t(parsed.project ? "项目" : "开发者")} ·{" "}
                                {parsed.name}
                                {typeof parsed.issue === "number" && "#" + parsed.issue}
                            </span>
                            <CornerDownLeft size={15} />
                        </button>
                    )}
                    {source.id === instance.id && last.length > 0 && (
                        <>
                            <small>{t("最近查看")}</small>
                            {last.map((n) => (
                                <RecentOption
                                    key={n}
                                    name={n}
                                    current={login.toLowerCase() === n.toLowerCase()}
                                    onSelect={() => submit(n)}
                                    onRemove={() => {
                                        field.current?.focus({ preventScroll: true })
                                        useUI.setState({ recent: withoutRecent(recent, n) })
                                    }}
                                />
                            ))}
                        </>
                    )}
                    {!text && (
                        <>
                            <small>{instance.id ? instance.name : t("热门项目与开发者")}</small>
                            {examples.map((n) => (
                                <button className="option" type="button" key={n} onClick={() => submit(n)}>
                                    {n.includes("/") ? <FolderGit2 size={16} /> : <UserRound size={16} />}
                                    <span>{n}</span>
                                </button>
                            ))}
                        </>
                    )}
                    {!parsed && text && <small>{t("请输入用户名或 owner/repo")}</small>}
                </div>
            )}
        </form>
    )
}

function LanguageSwitch() {
    const { t } = useLocale()
    const language = useUI((s) => s.language)
    const set = useUI((s) => s.set)
    return (
        <Popup label={t("界面语言")} className="lang-popup" button={<Languages size={18} />}>
            <small>{t("界面语言")}</small>
            {(Object.keys(languages) as Preference[]).map((choice) => (
                <Option
                    key={choice}
                    chosen={choice === language}
                    onClick={() => switchView(() => set({ language: choice }))}
                >
                    {choice === "auto" ? t("跟随浏览器") : languages[choice]}
                </Option>
            ))}
        </Popup>
    )
}
function SavedThemes() {
    const { t } = useLocale()
    const { active, list, notice } = useDesign()
    const [confirm, ask] = useState("")
    return (
        <>
            {list.length > 0 && (
                <div className="my-designs">
                    <small>{t("我的主题")}</small>
                    {list.map((entry) => (
                        <div key={entry.id} className="saved-line">
                            {confirm === entry.id ? (
                                <>
                                    <span>{t("删除这个主题？")}</span>
                                    <button onClick={() => ask("")}>{t("取消")}</button>
                                    <button
                                        className="closed"
                                        onClick={() => {
                                            ask("")
                                            void removeDesign(entry.id)
                                        }}
                                    >
                                        {t("删除")}
                                    </button>
                                </>
                            ) : (
                                <>
                                    <button
                                        className="saved-choice"
                                        data-close
                                        aria-pressed={active?.id === entry.id}
                                        onClick={() => void selectSavedDesign(entry.id)}
                                    >
                                        <i style={{ background: entry.accent || "var(--accent)" }} />
                                        <span>{entry.name}</span>
                                        {entry.id === active?.id && <Check size={14} />}
                                    </button>
                                    <button
                                        onClick={() => ask(entry.id)}
                                        aria-label={t("删除") + " " + entry.name}
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </>
                            )}
                        </div>
                    ))}
                </div>
            )}
            {active && (
                <button data-close className="option" onClick={resetDesign}>
                    <RotateCcw size={14} />
                    {t("恢复默认")}
                </button>
            )}
            {notice && <p role="alert">{t(notice)}</p>}
        </>
    )
}

function Appearance() {
    const { t } = useLocale()
    const { theme, labels, descriptions, card, set } = useFields(
        "theme",
        "labels",
        "descriptions",
        "card",
        "set",
    )
    const custom = useDesign((s) => s.active)
    return (
        <Popup
            label={t("外观设置")}
            keep
            className="looks"
            button={
                <>
                    <Palette size={18} />
                    <span>{t("外观")}</span>
                    <ChevronDown size={14} />
                </>
            }
        >
            <button data-close className="customize-button" onClick={() => startEditor("general")}>
                <Paintbrush size={16} />
                {t("自定义外观")}
                <ImagePlus size={16} />
            </button>
            <small>{t("配色模式")}</small>
            <div className="card-options">
                {(
                    [
                        ["day", "浅色", Sun],
                        ["night", "深色", Moon],
                        ["system", "跟随系统", Monitor],
                    ] as const
                ).map(([v, label, Icon]) => (
                    <button
                        key={v}
                        aria-pressed={theme === v || (theme === "sunset" && v === "night")}
                        onClick={() => switchView(() => set({ theme: v }))}
                    >
                        <Icon size={14} />
                        {t(label)}
                    </button>
                ))}
            </div>
            <small>{t("主题风格")}</small>
            <div className="swatches">
                {(Object.keys(themes) as Theme[]).map((scene) => (
                    <button
                        key={scene}
                        aria-pressed={!custom && scene === theme}
                        onClick={() => builtIn(scene)}
                    >
                        <Landscape theme={scene} />
                        {t(themes[scene])}
                    </button>
                ))}
            </div>
            <SavedThemes />
            <small>{t("卡片风格")}</small>
            <div className="card-options">
                {(
                    [
                        ["paper", "白底预览"],
                        ["ink", "深色预览"],
                        ["classic", "文字卡片"],
                    ] as const
                ).map(([v, label]) => (
                    <button
                        key={v}
                        aria-pressed={card === v}
                        onClick={() => switchView(() => set({ card: v }), "cards")}
                    >
                        {t(label)}
                    </button>
                ))}
            </div>
            <small>{t("卡片内容")}</small>
            <button
                className="option"
                role="switch"
                aria-checked={descriptions}
                onClick={() => switchView(() => set({ descriptions: !descriptions }), "cards")}
            >
                {t("摘要")}
                <i />
            </button>
            <button
                className="option"
                role="switch"
                aria-checked={labels}
                onClick={() => switchView(() => set({ labels: !labels }), "cards")}
            >
                {t("标签")}
                <i />
            </button>
            <a className="credits" href="/licenses" target="_blank" rel="noreferrer">
                MIT · Third-party licenses
                <ArrowUpRight size={13} />
            </a>
        </Popup>
    )
}
const tabs = [
    ["flow", "动态流", LayoutDashboard],
    ["stats", "统计分析", ChartNoAxesCombined],
    ["stars", "Star 图", Star],
    ["timeline", "时间轴", GitBranch],
    ["issues", "Issues", CircleDot],
] as const

export const Header = memo(function Header() {
    const { t, date } = useLocale()
    const { tab, feed, login, busy, load, syncView } = useFields(
        "tab",
        "feed",
        "login",
        "busy",
        "load",
        "syncView",
    )
    const select = navigate
    const sourceLabel = t("在 {site} 查看 Gitumi 源码", { site: "GitHub" })
    const links = tabs.map(([page, label, Icon]) => (
        <a
            key={page}
            className={tab === page ? "active" : ""}
            href={pagePath(login, page) + (page === "timeline" && syncView ? "?view=sync" : "")}
            aria-current={tab === page ? "page" : undefined}
            onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button !== 0) return
                e.preventDefault()
                select(page)
            }}
        >
            <Icon size={17} />
            {t(label)}
            {tab === page && <i className="nav-cursor" />}
        </a>
    ))
    return (
        <header>
            <div className="wrap head">
                <nav>{links}</nav>
                <div className="tools">
                    <Account />
                    <button
                        aria-label={t("同步 GitHub")}
                        title={
                            feed?.id && tab !== "issues"
                                ? t("上次同步于 {time}", { time: date(feed.at) })
                                : t("同步 GitHub")
                        }
                        disabled={busy}
                        className="refresh"
                        onClick={() =>
                            tab === "issues"
                                ? useUI.setState((s) => ({ issueRefresh: s.issueRefresh + 1 }))
                                : void load(login, "sync")
                        }
                    >
                        <RefreshCw size={17} className={busy ? "spin" : ""} />
                    </button>
                    <Subscribe />
                    <LanguageSwitch />
                    <i />
                    <Appearance />
                    <GitHubSession />
                    <a
                        className="control source-link"
                        href="https://github.com/im10furry-zh/gitumi"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={sourceLabel}
                        title={sourceLabel}
                    >
                        <GitHubMark />
                    </a>
                    <Popup className="mobile-menu" label={t("导航菜单")} button={<Menu size={20} />}>
                        {links}
                    </Popup>
                </div>
            </div>
        </header>
    )
})

function issueMetrics(rows: Issue[], project: boolean) {
    const open = rows.filter((row) => row.state === "open").length
    const participants = new Set(rows.map((row) => (project ? row.author : row.repo)))
    return [
        ["Issues", rows.length, CircleDot, "total"],
        ["进行中", open, CircleDot, "open"],
        ["已关闭", rows.length - open, CircleCheck, "closed"],
        ["评论数", rows.reduce((n, row) => n + row.comments, 0), MessagesSquare, "merged"],
        ["标签", new Set(rows.flatMap((row) => row.labels)).size, Tags, "rate"],
        [project ? "提问者" : "相关仓库", participants.size, project ? Users : BookMarked, "repo"],
    ] as const
}

export const Profile = memo(function Profile({
    feed,
    stats,
    issues,
}: { feed: Feed } & (
    | { stats: ReturnType<typeof summary>; issues?: never }
    | { issues: Issue[]; stats?: never }
)) {
    const theme = useTheme()
    const { t, num } = useLocale()
    const { login, bio } = feed.user
    const project = feed.project
    const cover = useDesign((s) => s.active?.design.cover)
    const metrics = issues
        ? issueMetrics(issues, login.includes("/"))
        : ([
              [feed.partial ? "已加载 PR" : "PR 总数", stats.all, GitPullRequest, "total"],
              ["进行中", stats.open, GitPullRequest, "open"],
              ["已合并", stats.merged, GitMerge, "merged"],
              ["已关闭", stats.closed, GitPullRequestClosed, "closed"],
              ["合并率", stats.ratio, CircleDashed, "rate"],
              [
                  project ? "贡献者" : "贡献仓库",
                  project ? stats.authors : stats.repos.length,
                  project ? Users : BookMarked,
                  "repo",
              ],
          ] as const)
    return (
        <section className={"profile" + (cover ? " custom-cover" : "")}>
            {cover ? <PictureLayer slot="cover" value={cover} /> : <Landscape theme={theme} />}
            <button
                className="edit-cover"
                onClick={() => startEditor("cover")}
                title={t("更换封面")}
                aria-label={t("更换封面")}
            >
                <ImagePlus size={16} />
            </button>
            <div className="identity">
                <div className="avatar">
                    <Avatar key={login} login={login} />
                </div>
                <div>
                    <h1>
                        <a href={remote(login)} target="_blank" rel="noreferrer">
                            {login}
                            <ArrowUpRight size={19} />
                        </a>
                        <ReadmeButton target={login} />
                        {project && (
                            <button
                                className="project-stars"
                                title={t("Star 图")}
                                onClick={() => navigate("stars")}
                            >
                                <Star size={14} />
                                {num(project.stargazers_count)}
                            </button>
                        )}
                    </h1>
                    <Biography
                        key={login.toLowerCase()}
                        text={bio?.trim() || feed.user.name || t("GitHub 公开贡献")}
                        animate={!!bio?.trim()}
                    />
                </div>
            </div>
            <div className="metrics">
                {metrics.map(([label, value, Icon, style]) => (
                    <div
                        key={label}
                        title={t(!issues && style === "rate" ? "已合并数 ÷ 已加载的 PR 总数" : label)}
                    >
                        <div>
                            <Icon className={style} size={16} />
                            {t(label)}
                        </div>
                        <b>{value}</b>
                    </div>
                ))}
            </div>
        </section>
    )
})

export function Notice() {
    const { t, date, locale, issue } = useLocale()
    const { feed, error, retryAt, set } = useFields("feed", "error", "retryAt", "set")
    const issues = useUI((s) => s.tab === "issues")
    if (error)
        return (
            <aside>
                {retryAt
                    ? t("本次请求受限，可在 {time} 后重试", {
                          time: new Date(retryAt * 1000).toLocaleTimeString(locale, { hour12: false }),
                      })
                    : issue(error)}
                <button onClick={() => set({ error: "", retryAt: undefined })} aria-label={t("关闭")}>
                    <X size={15} />
                </button>
            </aside>
        )
    if (!feed || issues) return null
    if (feed.warning)
        return (
            <aside>
                {feed.retryAt
                    ? t("请求受限，{time} 后重试", {
                          time: new Date(feed.retryAt * 1000).toLocaleTimeString(locale, { hour12: false }),
                      })
                    : issue(feed.warning)}
                <span>{t("本地快照 · {time}", { time: date(feed.at) })}</span>
            </aside>
        )
    return null
}
