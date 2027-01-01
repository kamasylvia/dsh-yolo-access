/**
 * dsh-yolo-access — 宿主半侧。
 *
 * 以 prepend + global 拦截 approval/request：开启时先写审计再返回 'allowed-once'；
 * denyAlways 命中返回 'rejected'；其余一律 next() 转人工。
 * 并把 yolo-mode 补进运行中的 permissionPresets 预设表：profile 的 cordis.patch.yml 若手写
 * 了 permission 段，会整段覆盖插件的 bundle patch，静态配置里就没有 yolo-mode；这里在
 * permissionPresets 服务可用后补回该键（不改 profile 的其它 preset / defaultPreset）。
 * fail-safe：配置非法或处理过程中任何异常都退回 next()，绝不放行；审计写失败不影响裁决。
 * 不调 LLM、不接管 ask_user_question、没有其它模式。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const YOLO_PRESET = 'yolo-mode'
export const YOLO_PRESET_SPEC = Object.freeze({
  sandbox: 'danger-full-access',
  approval: 'ask',
  name: 'Yolo Mode',
  description: '全权限沙箱；到达审批的请求由 dsh-yolo-access 自动放行并写入审计日志。',
})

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

function isYoloSpec(spec) {
  return spec !== null && typeof spec === 'object'
    && spec.sandbox === YOLO_PRESET_SPEC.sandbox
    && spec.approval === YOLO_PRESET_SPEC.approval
    && spec.name === YOLO_PRESET_SPEC.name
    && spec.description === YOLO_PRESET_SPEC.description
}

/**
 * 把 yolo-mode 写入一个运行中的 permissionPresets 服务的预设表。
 *
 * DSH 0.3/0.4 的 PermissionPresetService 没有公开的“运行期新增 preset”扩展点：
 * 配置表在构造时固定（`this.presets = config.presets`），只有固定的 Auto contribution
 * 可以热加入。这里直接改它的预设表，让 profile 整段覆盖 permission 后 yolo-mode 仍可选；
 * 仅新增/修复 yolo-mode 一个键，其它 preset 与 defaultPreset 不碰。
 *
 * @returns {{ installed: boolean, changed: boolean, restore: () => boolean }}
 *   installed=false 表示当前 DSH 的服务形状不支持（已 warn，不抛错）。
 */
export function installYoloPreset(service, logger) {
  const none = () => false
  if (service === null || typeof service !== 'object') {
    return { installed: false, changed: false, restore: none }
  }
  const table = service.presets
  if (table === null || typeof table !== 'object' || Array.isArray(table)) {
    logger?.warn?.(
      '[dsh-yolo-access] 当前 DSH 的 permissionPresets 不暴露可写的 presets 表，无法在 profile 覆盖 permission 时注入 yolo-mode；请移除 profile 的 permission 段或升级插件。',
    )
    return { installed: false, changed: false, restore: none }
  }

  const had = Object.hasOwn(table, YOLO_PRESET)
  const previous = had ? table[YOLO_PRESET] : undefined
  if (had && isYoloSpec(previous)) {
    return { installed: true, changed: false, restore: none }
  }

  try {
    table[YOLO_PRESET] = { ...YOLO_PRESET_SPEC }
  } catch (err) {
    logger?.warn?.(
      `[dsh-yolo-access] 无法注入 yolo-mode（presets 表不可写）: ${err?.message ?? err}`,
    )
    return { installed: false, changed: false, restore: none }
  }
  if (had) {
    logger?.warn?.(
      '[dsh-yolo-access] profile 已自定义 yolo-mode，插件启用期间按 Yolo Mode 规范定义覆盖；停用/卸载后恢复原定义。',
    )
  }

  let restored = false
  return {
    installed: true,
    changed: true,
    restore() {
      if (restored) return false
      restored = true
      try {
        if (had) table[YOLO_PRESET] = previous
        else delete table[YOLO_PRESET]
        return true
      } catch (err) {
        logger?.warn?.(
          `[dsh-yolo-access] 还原 yolo-mode 预设失败: ${err?.message ?? err}`,
        )
        return false
      }
    },
  }
}

/** 让已打开的客户端重新拉取进程级权限目录。 */
export function notifyCatalogChanged(ctx, service) {
  try {
    if (service !== null && typeof service === 'object' && typeof service.emitCatalogChanged === 'function') {
      service.emitCatalogChanged()
      return true
    }
    if (typeof ctx?.emit === 'function') {
      ctx.emit('permission-presets/catalog-changed')
      return true
    }
  } catch (err) {
    ctx?.logger?.warn?.(
      `[dsh-yolo-access] 发送 permission-presets/catalog-changed 失败: ${err?.message ?? err}`,
    )
  }
  return false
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

  if (config.enabled) {
    const attach = (child, knownService) => {
      child.effect(() => {
        let service = knownService
        if (!service) {
          try {
            service = child.permissionPresets
          } catch (err) {
            ctx.logger?.warn?.(
              `[dsh-yolo-access] 无法取得 permissionPresets 服务，跳过 yolo-mode 运行时补入: ${err?.message ?? err}`,
            )
            return () => {}
          }
        }
        const installed = installYoloPreset(service, child.logger ?? ctx.logger)
        if (!installed.installed) return () => {}
        // 即使这次无需改动也发一次：Host 重载可能让已打开页面停在旧 catalog。
        notifyCatalogChanged(child, service)
        return () => {
          const restored = installed.restore()
          if (restored || installed.changed) notifyCatalogChanged(child, service)
        }
      }, 'dsh-yolo-access: permission preset')
    }

    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['permissionPresets'], (child) => { attach(child) })
      } else {
        // 精简 ctx（测试桩）：没有 inject 时只在服务已可直接取得的情况下立即挂载。
        let service
        try {
          service = typeof ctx.get === 'function' ? ctx.get('permissionPresets') : ctx.permissionPresets
        } catch {
          service = undefined
        }
        if (service) attach(ctx, service)
      }
    } catch (err) {
      ctx.logger?.warn?.(
        `[dsh-yolo-access] 挂载 permissionPresets 运行时补入失败: ${err?.message ?? err}`,
      )
    }
  }

  ctx.logger?.info?.(
    `[dsh-yolo-access] loaded (enabled=${config.enabled}, deny=${config.denyAlways.length}, log=${config.logPath})`,
  )
}
