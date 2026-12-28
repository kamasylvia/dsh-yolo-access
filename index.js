/**
 * dsh-yolo-access — 宿主半侧。
 *
 * 以 prepend + global 拦截 approval/request：开启时先写审计再返回 'allowed-once'；
 * denyAlways 命中返回 'rejected'；其余一律 next() 转人工。
 * fail-safe：配置非法或处理过程中任何异常都退回 next()，绝不放行；审计写失败不影响裁决。
 * 不调 LLM、不接管 ask_user_question、没有其它模式。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const YOLO_PRESET = 'yolo-mode'

export function defaultConfig() {
  return {
    enabled: true,
    denyAlways: [],
    logPath: join(homedir(), '.dsh', 'yolo-access.log'),
  }
}

/** 校验并归一化行配置；永不抛错。ok=false 时调用方必须停用插件（全部转人工）。 */
export function resolveConfig(raw) {
  if (raw === undefined || raw === null) return { ok: true, config: defaultConfig() }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'config must be an object' }
  }
  const merged = defaultConfig()
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(merged, key)) return { ok: false, error: `unknown config key "${key}"` }
  }
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: 'enabled must be a boolean' }
    merged.enabled = raw.enabled
  }
  if (raw.denyAlways !== undefined) {
    const list = raw.denyAlways
    if (!Array.isArray(list) || !list.every(item => typeof item === 'string' && item.length > 0)) {
      return { ok: false, error: 'denyAlways must be an array of non-empty tool names' }
    }
    merged.denyAlways = [...list]
  }
  if (raw.logPath !== undefined) {
    if (typeof raw.logPath !== 'string' || raw.logPath.length === 0) {
      return { ok: false, error: 'logPath must be a non-empty string' }
    }
    merged.logPath = raw.logPath
  }
  return { ok: true, config: merged }
}

/**
 * 纯裁决。返回 'allowed-once' | 'rejected'；null 表示不归本插件管，调用方走 next()。
 */
export function decide(config, req) {
  if (config.enabled !== true) return null
  if (req === null || typeof req !== 'object') return null
  if (typeof req.toolName !== 'string') return null
  if (config.denyAlways.includes(req.toolName)) return 'rejected'
  return 'allowed-once'
}

export function textOf(value) {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  return String(value)
}

/** 一条审计记录：ts / sessionId / toolName / reason / decision。 */
export function auditEntry(req, decision) {
  return {
    ts: new Date().toISOString(),
    sessionId: textOf(req?.agent?.session?.id),
    toolName: textOf(req?.toolName),
    reason: textOf(req?.reason),
    decision,
  }
}

export function writeAudit(logPath, entry) {
  mkdirSync(dirname(logPath), { recursive: true })
  appendFileSync(logPath, JSON.stringify(entry) + '\n')
}

export function apply(ctx, rawConfig = {}) {
  const resolved = resolveConfig(rawConfig)
  let config
  if (resolved.ok) {
    config = resolved.config
  } else {
    config = { ...defaultConfig(), enabled: false }
    ctx.logger?.warn?.(`[dsh-yolo-access] 配置非法，插件停用（全部转人工）: ${resolved.error}`)
  }

  const audit = (entry) => {
    try {
      writeAudit(config.logPath, entry)
    } catch (err) {
      ctx.logger?.warn?.(`[dsh-yolo-access] 审计写入失败（不影响裁决）: ${err?.message ?? err}`)
    }
  }

  ctx.effect(() => {
    // 抢在 relay 与宿主 apiproxy 之前裁决；global 让 agent 作用域内的请求也到达这里。
    const off = ctx.on('approval/request', async (req, next) => {
      try {
        const decision = decide(config, req)
        if (decision === null) return next()
        audit(auditEntry(req, decision))
        ctx.logger?.info?.(
          `[dsh-yolo-access] ${decision} ${req.toolName}（会话 ${textOf(req.agent?.session?.id)}）`,
        )
        return decision
      } catch (err) {
        ctx.logger?.warn?.(`[dsh-yolo-access] 处理异常，转人工: ${err?.message ?? err}`)
        return next()
      }
    }, { prepend: true, global: true })
    return () => { off() }
  }, 'dsh-yolo-access: approval/request')

  ctx.logger?.info?.(
    `[dsh-yolo-access] loaded (enabled=${config.enabled}, deny=${config.denyAlways.length}, log=${config.logPath})`,
  )
}
