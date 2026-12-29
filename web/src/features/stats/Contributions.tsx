/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useMemo, useRef, useState, memo } from "react"
import {
    ArrowUpRight,
    ChevronRight,
    Download,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    Users,
} from "lucide-react"
import { contributions, type ContributionRow, type ContributionScope } from "./contribution"
import { Virtuoso } from "react-virtuoso"
import { useUI, useFields } from "../../app/store"
import { excludeBots, statuses, urlFor, type PR } from "../../lib/model"
import { useLocale } from "../../app/preferences"
import { navigate, openPull } from "../../app/router"
import { pagePath } from "../../lib/links"
import { contributionCSV } from "./export"
import { noun, remote, sign, gitlab, validAccount } from "../../lib/source"
import { ReadmeButton, Sheet } from "../../components/Repository"
import { Avatar } from "../../components/Shell"
import { Fade } from "../../components/Fade"
import { ShareTools, saveFile } from "../../components/ShareTools"
import { RoundAvatar, clip } from "../../components/PullArtwork"
import { artFont } from "../../i18n"
import { switchView } from "../../lib/motion"

const names = { external: "外部贡献", owned: "账号名下", authors: "贡献者排行" } as const
const states = ["open", "merged", "closed"] as const
const colors = { open: "#16ac75", merged: "#239cda", closed: "#e65e72" }

function Report({
    rows,
    scope,
    close,
}: {
    rows: ContributionRow[]
    scope: ContributionScope
    close: () => void
}) {
    const { t, num, locale } = useLocale()
    const login = useUI((s) => s.login)
    const time = useUI((s) => s.feed!.at.slice(0, 10))
    const ref = useRef<SVGSVGElement>(null)
    const title = t(names[scope]),
        name = login.replaceAll("/", "-") + "-" + scope
    const total = rows.reduce((sum, r) => sum + r.all, 0)
    const merged = rows.reduce((sum, r) => sum + r.merged, 0)
    const top = rows.slice(0, 8)
    const height = 242 + top.length * 76
    const noBots = useUI((s) => s.repo === excludeBots)
    const link =
        location.origin +
        pagePath(login, "stats") +
        (scope === "authors" ? (noBots ? "?bots=hide" : "") : "?scope=" + scope)
    const markdown = [
        `[![${login} · ${title}]({image})](${remote(login)})`,
        "",
        `| ${t(scope === "authors" ? "贡献者" : "仓库")} | ${noun} | ${t("进行中")} | ${t("已合并")} | ${t("已关闭")} |`,
        "| --- | ---: | ---: | ---: | ---: |",
        ...top.map(
            (r) => `| [${r.key}](${remote(r.key)}) | ${r.all} | ${r.open} | ${r.merged} | ${r.closed} |`,
        ),
        "",
        ...top.slice(0, 5).flatMap((r) => {
            const p = r.items.find((item) => item.state === "merged")
            return p ? [`- [${p.repo}${sign}${p.number}](${urlFor(p)})`] : []
        }),
    ].join("\n")
    return (
        <Sheet title={title + " · README"} close={close}>
            <div className="report-frame">
                <svg
                    ref={ref}
                    width={1200}
                    height={height}
                    viewBox={`0 0 1200 ${height}`}
                    xmlns="http://www.w3.org/2000/svg"
                    fontFamily={artFont(locale)}
                    fill="#202c39"
                    role="img"
                    aria-label={title}
                >
                    <rect width="1200" height={height} rx={25} fill="#ffffff" />
                    <RoundAvatar x={50} y={38} size={86} login={gitlab ? login : login.split("/")[0]} />
                    <text x="159" y="71" fontSize="36" fontWeight="bold">
                        {clip(login, 670, 36, true)}
                    </text>
                    <text x="159" y="113" fontSize="27" fill="#627284">
                        {title}
                        {noBots ? " · " + t("排除机器人") : ""} · {time}
                    </text>
                    <text x="1140" y="77" textAnchor="end" fontSize="40" fontWeight="bold">
                        {num(total)} {noun}
                    </text>
                    <text x="1140" y="115" textAnchor="end" fontSize="25" fill="#13789c">
                        {num(merged)} {t("已合并")}
                    </text>
                    {[noun, ...states.map((k) => t(statuses[k]))].map((s, i) => (
                        <text key={s} x={682 + i * 151} y={182} fontSize={23} textAnchor="end" fill="#627284">
                            {s}
                        </text>
                    ))}
                    {top.map((r, i) => (
                        <g key={r.key} transform={`translate(54 ${231 + i * 76})`}>
                            <text fontSize={27} fontWeight="600">
                                {clip(r.key, 540, 27, true)}
                            </text>
                            <text x="628" textAnchor="end" fontSize={27} fontWeight={700}>
                                {r.all}
                            </text>
                            {states.map((k, j) => (
                                <g key={k}>
                                    <text
                                        x={779 + j * 151}
                                        fontWeight={650}
                                        fontSize={27}
                                        textAnchor="end"
                                        fill={colors[k]}
                                    >
                                        {r[k]}
                                    </text>
                                    <rect
                                        x={
                                            (states.slice(0, j).reduce((sum, q) => sum + r[q], 0) * 1080) /
                                            top[0].all
                                        }
                                        y={18}
                                        width={(1080 * r[k]) / top[0].all}
                                        height={8}
                                        fill={colors[k]}
                                    />
                                </g>
                            ))}
                        </g>
                    ))}
                </svg>
            </div>
            <ShareTools art={ref} name={name} url={link} markdown={markdown} />
        </Sheet>
    )
}

export const Contributions = memo(function Contributions({ items }: { items: PR[] }) {
    const { t, num, day } = useLocale()
    const { login, feed, contributions: pref, set } = useFields("login", "feed", "contributions", "set")
    const [selection, choose] = useState("")
    const [share, show] = useState(false)
    const [limit, more] = useState(6)
    const project = !!feed?.project
    const scope: ContributionScope = project
        ? "authors"
        : pref === "auto"
          ? items.some((p) => p.repo.split("/")[0].toLowerCase() !== login.toLowerCase())
              ? "external"
              : "owned"
          : pref
    const rows = useMemo(() => contributions(items, login, scope), [items, scope, login])
    const selected = rows.find((row) => row.key === selection) ?? rows[0]
    const total = rows.reduce((n, r) => n + r.all, 0)
    const select = (choice: "external" | "owned") => {
        if (scope === choice) return
        history.replaceState(null, "", pagePath(login, "stats") + "?scope=" + choice)
        switchView(() => {
            choose("")
            more(6)
            set({ contributions: choice })
        }, "dashboard")
    }
    const ranking = (r: ContributionRow) => (
        <button
            key={r.key}
            aria-pressed={selected === r}
            onClick={() => {
                choose(r.key)
                more(6)
            }}
        >
            <div className="impact-name">
                <Avatar login={r.key} />
                <span>{r.key}</span>
                <b>
                    {r.all} {noun}
                </b>
                <ChevronRight size={14} />
            </div>
            <div className="impact-track">
                {states.map((k) => (
                    <i key={k} className={k} style={{ width: (r[k] / rows[0].all) * 100 + "%" }} />
                ))}
            </div>
            <div className="impact-counts">
                {states.map((k) => (
                    <span key={k} className={k}>
                        {t(statuses[k])} {r[k]}
                    </span>
                ))}
            </div>
        </button>
    )
    const csv = () => {
        saveFile(
            new Blob([contributionCSV(rows)], { type: "text/csv;charset=utf-8" }),
            login.replaceAll("/", "-") + "-" + scope + ".csv",
        )
    }
    return (
        <>
            <section className="panel impact">
                <div className="impact-head">
                    {project ? (
                        <h3>
                            <Users size={18} />
                            {t("贡献者排行")}
                        </h3>
                    ) : (
                        <div className="impact-groups">
                            {(["external", "owned"] as const).map((s) => (
                                <button key={s} onClick={() => select(s)} aria-pressed={scope === s}>
                                    {t(names[s])}
                                </button>
                            ))}
                        </div>
                    )}
                    <b>
                        {num(total)} {noun}
                    </b>
                </div>
                {rows.length ? (
                    <div className="impact-ranking">
                        {rows.length > 12 ? (
                            <Virtuoso
                                style={{ height: 284 }}
                                data={rows}
                                computeItemKey={(_, r) => r.key}
                                defaultItemHeight={73}
                                itemContent={(_, r) => ranking(r)}
                            />
                        ) : (
                            rows.map(ranking)
                        )}
                    </div>
                ) : (
                    <div className="empty">{t("当前范围内没有公开 PR")}</div>
                )}
                {rows.length > 0 && (
                    <div className="impact-actions">
                        <button onClick={csv}>
                            <Download size={14} />
                            CSV
                        </button>
                        <button onClick={() => show(true)}>
                            <Download size={14} />
                            {t("贡献卡片")} · README
                        </button>
                    </div>
                )}
            </section>
            {selected && (
                <section className="panel contribution-detail">
                    <Fade value={selected.key}>
                        <div className="impact-detail-head">
                            <Avatar login={selected.key} />
                            <a href={remote(selected.key)} target="_blank" rel="noreferrer">
                                {selected.key}
                                <ArrowUpRight size={15} />
                            </a>
                            {(!project || validAccount(selected.key)) && (
                                <>
                                    <ReadmeButton target={selected.key} />
                                    <a
                                        className="control"
                                        href={pagePath(selected.key)}
                                        onClick={(e) => {
                                            if (
                                                e.metaKey ||
                                                e.altKey ||
                                                e.ctrlKey ||
                                                e.shiftKey ||
                                                e.button !== 0
                                            )
                                                return
                                            e.preventDefault()
                                            void useUI.getState().load(selected.key)
                                        }}
                                    >
                                        {t(project ? "开发者主页" : "项目主页")}
                                        <ChevronRight size={14} />
                                    </a>
                                </>
                            )}
                        </div>
                        <div className="impact-metrics">
                            <span>
                                {t("PR 总数")} <b>{selected.all}</b>
                            </span>
                            <span>
                                {t("合并率")}{" "}
                                <b>{Math.round((selected.merged / selected.all) * 1000) / 10}%</b>
                            </span>
                            <span>
                                {t("平均合并耗时")}{" "}
                                <b>
                                    {selected.average == null
                                        ? "—"
                                        : t("{value} 小时", { value: selected.average.toFixed(1) })}
                                </b>
                            </span>
                            <span>
                                {t("讨论评论")} <b>{selected.comments}</b>
                            </span>
                        </div>
                        <div className="impact-items">
                            {selected.items.slice(0, limit).map((p) => {
                                const Icon =
                                    p.state === "merged"
                                        ? GitMerge
                                        : p.state === "open"
                                          ? GitPullRequest
                                          : GitPullRequestClosed
                                return (
                                    <button key={p.repo + p.number} onClick={() => openPull(p)}>
                                        <Icon size={16} className={p.state} />
                                        <em>
                                            {sign}
                                            {p.number}
                                        </em>
                                        <span>{p.title}</span>
                                        <time>{day(Date.parse(p.updated))}</time>
                                    </button>
                                )
                            })}
                        </div>
                        <div className="impact-actions">
                            {selected.all > limit && (
                                <button onClick={() => more(limit + 10)}>{t("加载更多")}</button>
                            )}
                            <button
                                onClick={() => {
                                    set({ repo: selected.key })
                                    navigate("flow")
                                }}
                            >
                                {t("查看动态")}
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    </Fade>
                </section>
            )}
            {share && <Report rows={rows} scope={scope} close={() => show(false)} />}
        </>
    )
})
