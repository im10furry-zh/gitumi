/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { create } from "zustand"
import type { CSSProperties } from "react"
import { useUI } from "../../app/store"
import { switchView } from "../../lib/motion"
import { accentColors, defaults, parseDesign, type Design, type DesignTab, type SavedDesign } from "./design"
import type { Theme } from "../../lib/model"

type Entry = Pick<SavedDesign, "id" | "updated"> & Pick<Design, "name" | "accent" | "theme">
type State = { active: SavedDesign | null; list: Entry[]; editing: DesignTab | null; notice: string }
export const useDesign = create<State>(() => ({ active: null, list: [], editing: null, notice: "" }))

function database() {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("public-pr-appearance", 1)
        request.onupgradeneeded = () => {
            const db = request.result
            db.createObjectStore("styles", { keyPath: "id" })
            db.createObjectStore("gallery", { keyPath: "id" })
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error("storage busy"))
    })
}

async function transaction<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction) => IDBRequest<T>) {
    const db = await database()
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = db.transaction(["styles", "gallery"], mode)
            const req = run(tx)
            tx.onabort = () => reject(tx.error)
            tx.oncomplete = () => resolve(req.result)
        })
    } finally {
        db.close()
    }
}

async function record(id: string) {
    const row = await transaction<SavedDesign | undefined>("readonly", (tx) =>
        tx.objectStore("styles").get(id),
    )
    if (!row) throw new Error("主题不存在")
    return { ...row, design: parseDesign(row.design) }
}

export async function restoreDesigns() {
    const id = useUI.getState().designID
    if ((!id || id === "site") && !document.querySelector('meta[name="gitumi-theme"][content="none"]'))
        void siteDesign()
    try {
        const list = await transaction<Entry[]>("readonly", (tx) => tx.objectStore("gallery").getAll())
        useDesign.setState({ list: list.sort((a, b) => b.updated - a.updated) })
        if (id && id !== "site" && id !== "default" && id === useUI.getState().designID) {
            const active = await record(id)
            if (id === useUI.getState().designID) useDesign.setState({ active })
        }
    } catch {
        if (id) useDesign.setState({ notice: "无法读取本地主题" })
    }
}
async function siteDesign() {
    try {
        const res = await fetch("/api/site-theme")
        if (!res.ok || res.status === 204) return
        const ext = res.headers.get("content-disposition")?.includes(".zip") ? "zip" : "yaml"
        const { importDesign } = await import("./themeIO")
        const design = await importDesign([new File([await res.blob()], "theme." + ext)])
        const current = useUI.getState().designID
        if ((!current || current === "site") && !useDesign.getState().editing) {
            const entry = { id: "site", updated: 0, design }
            apply(entry)
        }
    } catch {
        useDesign.setState({ notice: "无法读取本地主题" })
    }
}

export function startEditor(tab: DesignTab) {
    useDesign.setState({ editing: tab, notice: "" })
}
export function currentDesign() {
    const { theme, layout, card, labels, descriptions } = useUI.getState()
    return { ...(useDesign.getState().active?.design ?? defaults), theme, layout, card, labels, descriptions }
}

function apply(entry: SavedDesign | null) {
    const { theme, layout, card, labels, descriptions } = entry?.design ?? defaults
    useUI.getState().set({ theme, layout, card, labels, descriptions, designID: entry?.id ?? "default" })
    useDesign.setState({ active: entry, editing: null, notice: "" })
}

export function builtIn(theme: Theme) {
    switchView(() => {
        useUI.getState().set({ theme, designID: "default" })
        useDesign.setState({ active: null })
    })
}

export function resetDesign() {
    switchView(() => apply(null))
}

export async function selectSavedDesign(id: string) {
    try {
        const next = await record(id)
        switchView(() => apply(next))
    } catch {
        useDesign.setState({ notice: "无法读取本地主题" })
    }
}

export async function saveDesign(value: Design, id?: string) {
    const design = parseDesign(value)
    const row: SavedDesign = {
        id: id || crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
        updated: Date.now(),
        design,
    }
    const item: Entry = {
        id: row.id,
        updated: row.updated,
        name: design.name,
        accent: design.accent,
        theme: design.theme,
    }
    await transaction("readwrite", (tx) => {
        tx.objectStore("styles").put(row)
        return tx.objectStore("gallery").put(item)
    })
    useDesign.setState((s) => ({ list: [item, ...s.list.filter((v) => v.id !== row.id)] }))
    switchView(() => apply(row))
}

export async function removeDesign(id: string) {
    try {
        await transaction("readwrite", (tx) => {
            tx.objectStore("styles").delete(id)
            return tx.objectStore("gallery").delete(id)
        })
        useDesign.setState((s) => ({ list: s.list.filter((v) => v.id !== id) }))
        if (id === useUI.getState().designID) resetDesign()
    } catch {
        useDesign.setState({ notice: "无法更新本地主题" })
    }
}

// Only validated colors and numeric presentation tokens become CSS values.
export function designVars(d: Design | undefined, theme: Theme) {
    if (!d) return undefined
    return {
        ...accentColors(d.accent, theme === "day"),
        "--custom-radius": d.radius + "px",
        "--custom-gap": d.gap + "px",
        "--custom-size": d.fontSize + "px",
    } as CSSProperties & Record<`--${string}`, string>
}
