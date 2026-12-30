/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

import { events, type Challenge, type Rule } from "../../../shared/admin.ts"
import { validAccount, validProject } from "../../../shared/source.ts"
import type { Env } from "../platform.ts"
import { confirmationCode, digest, equal, mac, random, seal } from "./crypto.ts"
import { resolveCredentials } from "./destination.ts"
import { credentials, testConnection } from "./feishu.ts"
import { AdminError, type Configuration, type StoredBot, save, seconds, sources } from "./store.ts"

type Body = Record<string, unknown>
const invalid = () => new AdminError("请检查填写的内容")
const stale = () => new AdminError("配置已更新，请刷新后重试", 409)
const badCode = () => new AdminError("验证码无效或已过期")

function nameOf(value: unknown, max: number) {
    if (typeof value !== "string") throw invalid()
    const name = value.trim()
    if (!name || [...name].length > max || /[\p{Cc}\p{Zl}\p{Zp}]|https?:\/\//iu.test(name)) throw invalid()
    return name
}

function botName(config: Configuration, body: Body) {
    const name = nameOf(body.name, 26)
    if (config.bots.some((b) => b.id !== body.id && b.name === name)) throw new AdminError("机器人备注已使用")
    return name
}

function getBot(config: Configuration, id: unknown) {
    const bot = config.bots.find((b) => b.id === id)
    if (!bot) throw new AdminError("机器人不存在", 404)
    return bot
}

function canSend(config: Configuration) {
    if (config.paused) throw new AdminError("请先恢复全局发送")
}

function updateRule(env: Env, config: Configuration, value: unknown) {
    if (!value || typeof value !== "object") throw invalid()
    const r = value as Rule
    const name = nameOf(r.name, 40)
    if (
        !sources(env).some((s) => s.id === r.source) ||
        typeof r.subject !== "string" ||
        typeof r.enabled !== "boolean" ||
        typeof r.daily !== "boolean" ||
        typeof r.id !== "string"
    )
        throw invalid()
    const project = validProject(r.subject, !!r.source)
    if (!project && !validAccount(r.subject, !!r.source)) throw new AdminError("请输入用户名或项目路径")
    if (
        !Array.isArray(r.events) ||
        r.events.length === 0 ||
        r.events.length > events.length ||
        new Set(r.events).size !== r.events.length ||
        !r.events.every((e) => events.includes(e)) ||
        (!project && r.events.includes("star"))
    )
        throw new AdminError("请选择有效的接收类型")
    const bot = getBot(config, r.bot)
    const previous = config.rules.find((row) => row.id === r.id)
    if (r.id && !previous) throw new AdminError("规则不存在", 404)
    if (!previous && config.rules.length >= 20) throw new AdminError("最多可保存 20 条规则")
    const rule = {
        id: r.id || random(16),
        name,
        source: r.source,
        subject: r.subject,
        bot: bot.id,
        events: r.events,
        daily: r.daily,
        enabled: r.enabled,
        revision: random(16),
    }
    if (previous) Object.assign(previous, rule)
    else config.rules.unshift(rule)
}

async function connect(env: Env, session: string, config: Configuration, body: Body): Promise<Challenge> {
    canSend(config)
    const name = botName(config, body)
    const existing = body.id === "" ? undefined : getBot(config, body.id)
    if (!existing && config.bots.length >= 8) throw new AdminError("最多可接入 8 个机器人")
    const id = existing?.id ?? random(16)
    const candidate = credentials(body.webhook, body.secret)
    for (const other of config.bots) {
        if (other.id !== id && (await resolveCredentials(env, other)).hook === candidate.hook)
            throw new AdminError("该机器人已接入")
    }
    const revision = random(16)
    const sealed = await seal(env, id, revision, candidate)
    const code = confirmationCode()
    const challenge = random()
    const token = await digest(challenge)
    await testConnection(env, id, candidate, config.version, code)
    const expiresAt = seconds() + 300
    const bot: StoredBot = { id, name, revision, sealed, testedAt: seconds() }
    const data = JSON.stringify(bot)
    const expected = await mac(env, "verify", JSON.stringify([session, token, code, data]))
    await env.DB.batch([
        env.DB.prepare("DELETE FROM admin_verify WHERE session=?").bind(session),
        env.DB.prepare("INSERT INTO admin_verify VALUES(?,?,?,?,0,?,?)").bind(
            token,
            session,
            config.version,
            expiresAt,
            expected,
            data,
        ),
    ])
    return { challenge, expiresAt }
}

async function verify(env: Env, session: string, config: Configuration, body: Body) {
    canSend(config)
    if (typeof body.challenge !== "string" || typeof body.code !== "string" || !/^\d{6}$/.test(body.code))
        throw badCode()
    const token = await digest(body.challenge)
    const row = await env.DB.prepare(`UPDATE admin_verify SET attempts=attempts+1
        WHERE id=? AND session=? AND expires>? AND attempts<5 RETURNING version,digest,bot`)
        .bind(token, session, seconds())
        .first<{ version: number; digest: string; bot: string }>()
    if (
        !row ||
        !equal(row.digest, await mac(env, "verify", JSON.stringify([session, token, body.code, row.bot])))
    )
        throw badCode()
    if (row.version !== config.version) throw stale()
    const used = await env.DB.prepare("DELETE FROM admin_verify WHERE id=? AND session=? AND expires>?")
        .bind(token, session, seconds())
        .run()
    if (used.meta.changes !== 1) throw badCode()
    const bot: StoredBot = JSON.parse(row.bot)
    const index = config.bots.findIndex((b) => b.id === bot.id)
    if (index >= 0) config.bots[index] = bot
    else config.bots.unshift(bot)
    for (const rule of config.rules) if (rule.bot === bot.id) rule.revision = random(16)
}

export async function change(env: Env, session: string, config: Configuration, action: string, body: Body) {
    if (action !== "test" && body.version !== config.version) throw stale()
    switch (action) {
        case "connect":
            return connect(env, session, config, body)
        case "verify":
            await verify(env, session, config, body)
            break
        case "test": {
            canSend(config)
            const bot = getBot(config, body.id)
            await testConnection(env, bot.id, await resolveCredentials(env, bot), config.version)
            bot.testedAt = seconds()
            break
        }
        case "rename":
            getBot(config, body.id).name = botName(config, body)
            break
        case "removeBot":
            if (getBot(config, body.id).managed) throw new AdminError("请在部署端移除这个机器人")
            if (config.rules.some((r) => r.bot === body.id)) throw new AdminError("请先移除关联的通知规则")
            config.bots = config.bots.filter((b) => b.id !== body.id)
            break
        case "rule":
            updateRule(env, config, body.rule)
            break
        case "removeRule":
            if (!config.rules.some((r) => r.id === body.id)) throw new AdminError("规则不存在", 404)
            config.rules = config.rules.filter((r) => r.id !== body.id)
            break
        case "pause":
            if (typeof body.paused !== "boolean") throw invalid()
            if (config.paused !== body.paused) {
                config.paused = body.paused
                for (const rule of config.rules) rule.revision = random(16)
            }
            break
        default:
            throw new AdminError("未找到管理操作", 404)
    }
    await save(env, config)
}
