/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useState } from "react"
import { ChevronRight } from "lucide-react"
import type { AdminState, Delivery } from "../../../shared/admin"
import { Modal } from "./Controls"
import { botName } from "./model"
import { useText } from "./preferences"
import { useEventLabel } from "./Rules"

const results = {
    success: { label: "成功", color: "mint" },
    failed: { label: "失败", color: "red" },
    skipped: { label: "已跳过", color: "quiet" },
    unknown: { label: "结果未知", color: "gold" },
} as const
const filters = ["all", "success", "failed", "skipped", "unknown"] as const

export function Logs({ data }: { data: AdminState }) {
    const { t, date, text } = useText()
    const event = useEventLabel()
    const [filter, show] = useState<"all" | Delivery["result"]>("all")
    const [selected, select] = useState<Delivery>()
    const [detail, expand] = useState(false)
    const logs = data.logs.filter((log) => filter === "all" || log.result === filter)
    const current = selected && logs.includes(selected) ? selected : logs[0]
    const info = current && (
        <>
            <div className="facts">
                <div>
                    <span>{t("时间")}</span>
                    <b>{date(current.at)}</b>
                </div>
                <div>
                    <span>{t("机器人备注")}</span>
                    <b>{botName(data, current.bot)}</b>
                </div>
                <div>
                    <span>{t("事件")}</span>
                    <b>{event(current.kind)}</b>
                </div>
            </div>
            <p className="report">{text(current.detail)}</p>
        </>
    )
    return (
        <>
            <div className="bar">
                <div className="tabs">
                    {filters.map((key) => (
                        <button aria-pressed={filter === key} key={key} onClick={() => show(key)}>
                            {t(key === "all" ? "全部" : results[key].label)}
                        </button>
                    ))}
                </div>
            </div>
            <div className={info ? "split" : "single"}>
                <section className="panel list">
                    {!logs.length && <div className="empty">{t("暂无发送记录")}</div>}
                    {logs.map((log, index) => (
                        <button
                            key={index}
                            aria-pressed={log === current}
                            className={"log " + (log === current ? "selected" : "")}
                            onClick={() => {
                                select(log)
                                if (matchMedia("(max-width: 900px)").matches) expand(true)
                            }}
                        >
                            <span className="identity">
                                <b>{log.title}</b>
                                <small>
                                    {date(log.at)} · {botName(data, log.bot)}
                                </small>
                            </span>
                            <span>{event(log.kind)}</span>
                            <span className={"status " + results[log.result].color}>
                                <i />
                                {t(results[log.result].label)}
                            </span>
                            <ChevronRight size={16} />
                        </button>
                    ))}
                </section>
                {info && (
                    <aside className="panel preview">
                        <h2>{t("发送详情")}</h2>
                        {info}
                    </aside>
                )}
            </div>
            {detail && current && (
                <Modal title={current.title} close={() => expand(false)}>
                    {info}
                </Modal>
            )}
        </>
    )
}
