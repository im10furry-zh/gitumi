/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { useId, useMemo, useRef, useState } from "react"
import { Check, Search } from "lucide-react"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import { useLocale } from "../app/preferences"
import { Option } from "./Shell"

export type Choice = string | [string, number]
export const longList = 96
const nameOf = (item: Choice) => (typeof item === "string" ? item : item[0])
export const caption = (item: Choice) => (typeof item === "string" ? item : item[0] + " · " + item[1])

// Mount options only while the menu is open. Large projects can have a
// different contributor for every row in the feed.
export function FilterOptions({
    items,
    value,
    change,
}: {
    items: Choice[]
    value: string
    change: (v: string) => void
}) {
    if (items.length <= longList)
        return items.map((item) => {
            const name = nameOf(item)
            return (
                <Option key={name} chosen={value === name} onClick={() => change(name)}>
                    {caption(item)}
                </Option>
            )
        })
    return <ChoiceSearch items={items} value={value} change={change} />
}

function ChoiceSearch({
    items,
    value,
    change,
}: {
    items: Choice[]
    value: string
    change: (v: string) => void
}) {
    const { t } = useLocale()
    const id = useId()
    const list = useRef<VirtuosoHandle>(null)
    const [query, search] = useState("")
    const [cursor, move] = useState(-1)
    const rows = useMemo(() => {
        const q = query.trim().toLowerCase()
        return q ? items.filter((item) => nameOf(item).toLowerCase().includes(q)) : items
    }, [items, query])
    return (
        <div className="choice-search">
            <label>
                <Search size={14} />
                <input
                    role="combobox"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={t("筛选选项")}
                    aria-controls={id}
                    aria-expanded={rows.length > 0}
                    aria-autocomplete="list"
                    aria-activedescendant={cursor < 0 ? undefined : id + "-" + cursor}
                    placeholder={t("筛选选项")}
                    value={query}
                    onChange={(event) => {
                        search(event.currentTarget.value)
                        move(-1)
                        list.current?.scrollTo({ top: 0 })
                    }}
                    onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || !rows.length) return
                        if (event.key === "Enter") {
                            event.preventDefault()
                            document.getElementById(id + "-" + Math.max(0, cursor))?.click()
                        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            event.preventDefault()
                            const next =
                                event.key === "ArrowDown"
                                    ? Math.min(rows.length - 1, cursor + 1)
                                    : Math.max(0, cursor - 1)
                            move(next)
                            list.current?.scrollIntoView({ index: next })
                        }
                    }}
                />
            </label>
            {rows.length ? (
                <div id={id} role="listbox" aria-label={t("筛选选项")}>
                    <Virtuoso
                        ref={list}
                        style={{ height: Math.min(7, rows.length) * 36 }}
                        fixedItemHeight={36}
                        data={rows}
                        itemContent={(index, item) => {
                            const name = nameOf(item)
                            return (
                                <button
                                    id={id + "-" + index}
                                    type="button"
                                    title={caption(item)}
                                    role="option"
                                    aria-selected={value === name}
                                    aria-setsize={rows.length}
                                    aria-posinset={index + 1}
                                    className={
                                        "option" + (cursor === index || value === name ? " chosen" : "")
                                    }
                                    onClick={() => change(name)}
                                >
                                    <span>{caption(item)}</span>
                                    {value === name && <Check size={15} />}
                                </button>
                            )
                        }}
                    />
                </div>
            ) : (
                <small role="status">{t("无匹配选项")}</small>
            )}
        </div>
    )
}
