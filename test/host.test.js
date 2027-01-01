import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    apply, auditEntry, decide, defaultConfig, installYoloPreset, resolveConfig, writeAudit, YOLO_PRESET,
    YOLO_PRESET_SPEC,
} from '../index.js'

function tempDir() {
    return mkdtempSync(join(tmpdir(), 'dsh-yolo-access-'))
}

/** 最小 ctx 桩：记录 on/effect 调用，收集日志。 */
function fakeCtx() {
    const ctx = {
        hooks: [], effects: [], warnings: [], infos: [],
        logger: {
            warn: msg => ctx.warnings.push(msg),
            info: msg => ctx.infos.push(msg),
        },
        on(name, listener, options) {
            const hook = { name, listener, options, offCalls: 0 }
            hook.off = () => { hook.offCalls++ }
            ctx.hooks.push(hook)
            return hook.off
        },
        effect(factory, label) {
            const dispose = factory()
            ctx.effects.push({ dispose, label })
            return dispose
        },
        inject(deps, callback) {
            if (deps.includes('permissionPresets') && ctx.permissionPresets) callback(ctx)
        },
    }
    return ctx
}

const req = (toolName, extra = {}) => ({
    toolName,
    reason: `${toolName} wants to run`,
    agent: { session: { id: 'session-1' } },
    ...extra,
})

/**
 * PermissionPresetService 的最小仿真：catalog 从 this.presets 推导（与 DSH
 * @deepseek-ai/dsh-permission-presets 的 catalog() 同构），并模拟 setPreset 写入
 * sandbox / approval。用于验证 profile 的 permission 段覆盖了 bundle patch 的场景。
 */
class FakePermissionPresets {
    constructor(presets, defaultPreset) {
        this.presets = structuredClone(presets)
        this.defaultPreset = defaultPreset
        this.catalogChanged = 0
        this.current = defaultPreset
        this.applied = null
        const spec = this.presets[defaultPreset]
        this.applied = { sandbox: spec.sandbox, approval: spec.approval }
    }
    get names() {
        return Object.keys(this.presets)
    }
    resolve(name) {
        const spec = this.presets[name]
        if (!spec) throw new Error(`permission: unknown preset "${name}"`)
        return spec
    }
    optionOf(name) {
        const spec = this.resolve(name)
        return { value: name, name: spec.name ?? name, ...(spec.description !== undefined ? { description: spec.description } : {}) }
    }
    catalog() {
        return {
            options: this.names.map(name => this.optionOf(name)),
            defaultOptions: Object.keys(this.presets).map(name => this.optionOf(name)),
            defaultPreset: this.defaultPreset,
        }
    }
    setPreset({ preset }) {
        const spec = this.resolve(preset)
        this.current = preset
        this.applied = { sandbox: spec.sandbox, approval: spec.approval }
        return { currentValue: this.current }
    }
    emitCatalogChanged() {
        this.catalogChanged++
    }
}

const PROFILE_PRESETS = {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    'team-review': { sandbox: 'workspace-write', approval: 'ask', name: 'Team Review', description: 'profile 自定义' },
}

test('defaultConfig: enabled + 空 denyAlways + ~/.dsh/yolo-access.log', () => {
    const c = defaultConfig()
    assert.equal(c.enabled, true)
    assert.deepEqual(c.denyAlways, [])
    assert.match(c.logPath, /\.dsh\/yolo-access\.log$/)
})

test('resolveConfig: 缺省/空对象 → 默认值；部分字段按默认补齐', () => {
    assert.deepEqual(resolveConfig(undefined), { ok: true, config: defaultConfig() })
    assert.deepEqual(resolveConfig({}), { ok: true, config: defaultConfig() })
    const r = resolveConfig({ enabled: false })
    assert.equal(r.ok, true)
    assert.equal(r.config.enabled, false)
    assert.deepEqual(r.config.denyAlways, [])
})

test('resolveConfig: 非法配置一律 ok=false（不抛错）', () => {
    for (const bad of [
        'yes', 42, [], true,
        { enabled: 'true' }, { denyAlways: 'bash' }, { denyAlways: [1] }, { denyAlways: [''] },
        { logPath: 123 }, { logPath: '' }, { enable: true }, { mode: 'allow-all' },
    ]) {
        const r = resolveConfig(bad)
        assert.equal(r.ok, false, `expected invalid: ${JSON.stringify(bad)}`)
        assert.equal(typeof r.error, 'string')
        assert.equal(r.config, undefined)
    }
})

test('decide: 开启时允许一切；denyAlways 命中拒绝；enabled=false 一律 next()', () => {
    const on = resolveConfig({ denyAlways: ['rm'] }).config
    assert.equal(decide(on, req('bash')), 'allowed-once')
    assert.equal(decide(on, req('rm')), 'rejected')
    assert.equal(decide(on, { ...req('rm'), toolName: 'rm-rf' }), 'allowed-once')
    const off = { ...on, enabled: false }
    assert.equal(decide(off, req('bash')), null)
    assert.equal(decide(off, req('rm')), null)
})

test('decide: 请求形状非法 → null（转人工），绝不放行', () => {
    const on = defaultConfig()
    assert.equal(decide(on, undefined), null)
    assert.equal(decide(on, null), null)
    assert.equal(decide(on, 'bash'), null)
    assert.equal(decide(on, {}), null)
    assert.equal(decide(on, { toolName: 42 }), null)
})

test('auditEntry: ts 为 ISO 时间，含 sessionId/toolName/reason/decision', () => {
    const e = auditEntry(req('bash', { reason: 'needs shell' }), 'allowed-once')
    assert.equal(Number.isNaN(Date.parse(e.ts)), false)
    assert.deepEqual(Object.keys(e).sort(), ['decision', 'reason', 'sessionId', 'toolName', 'ts'])
    assert.equal(e.sessionId, 'session-1')
    assert.equal(e.toolName, 'bash')
    assert.equal(e.reason, 'needs shell')
    assert.equal(e.decision, 'allowed-once')
    const bare = auditEntry({}, 'rejected')
    assert.deepEqual([bare.sessionId, bare.toolName, bare.reason], ['', '', ''])
})

test('apply: hook 以 prepend + global 注册到 approval/request，卸载时 off', () => {
    const ctx = fakeCtx()
    apply(ctx)
    assert.equal(ctx.hooks.length, 1)
    assert.equal(ctx.hooks[0].name, 'approval/request')
    assert.deepEqual(ctx.hooks[0].options, { prepend: true, global: true })
    assert.equal(ctx.effects.length, 1)
    assert.equal(ctx.hooks[0].offCalls, 0)
    ctx.effects[0].dispose()
    assert.equal(ctx.hooks[0].offCalls, 1)
})

test('apply: allow-all → 返回 allowed-once，审计 JSONL 落盘', async () => {
    const dir = tempDir()
    try {
        const logPath = join(dir, 'nested', 'audit.jsonl')
        const ctx = fakeCtx()
        apply(ctx, { logPath })
        const nextCalls = []
        const next = () => { nextCalls.push(1); return 'unavailable' }
        const out = await ctx.hooks[0].listener(req('bash'), next)
        assert.equal(out, 'allowed-once')
        assert.deepEqual(nextCalls, [])
        const lines = readFileSync(logPath, 'utf8').trimEnd().split('\n')
        assert.equal(lines.length, 1)
        const entry = JSON.parse(lines[0])
        assert.equal(entry.decision, 'allowed-once')
        assert.equal(entry.toolName, 'bash')
        assert.equal(entry.sessionId, 'session-1')
        assert.equal(entry.reason, 'bash wants to run')
        assert.ok(ctx.infos.some(m => m.includes('allowed-once bash')))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: denyAlways 命中 → rejected 并审计', async () => {
    const dir = tempDir()
    try {
        const logPath = join(dir, 'audit.log')
        const ctx = fakeCtx()
        apply(ctx, { denyAlways: ['rm'], logPath })
        const out = await ctx.hooks[0].listener(req('rm'), () => 'unavailable')
        assert.equal(out, 'rejected')
        assert.equal(JSON.parse(readFileSync(logPath, 'utf8')).decision, 'rejected')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: enabled=false → 一律 next()，不写审计', async () => {
    const dir = tempDir()
    try {
        const logPath = join(dir, 'audit.log')
        const ctx = fakeCtx()
        apply(ctx, { enabled: false, denyAlways: ['rm'], logPath })
        let nextCalls = 0
        for (const r of [req('bash'), req('rm')]) {
            assert.equal(await ctx.hooks[0].listener(r, () => { nextCalls++; return 'unavailable' }), 'unavailable')
        }
        assert.equal(nextCalls, 2)
        assert.equal(existsSync(logPath), false)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: 配置非法 → fail-safe 停用，全部 next()，且有 warn 日志', async () => {
    const ctx = fakeCtx()
    apply(ctx, { mode: 'allow-all' })
    assert.equal(ctx.hooks.length, 1)
    let nextCalls = 0
    const out = await ctx.hooks[0].listener(req('bash'), () => { nextCalls++; return 'unavailable' })
    assert.equal(out, 'unavailable')
    assert.equal(nextCalls, 1)
    assert.ok(ctx.warnings.some(m => m.includes('配置非法')))
    assert.ok(ctx.infos.some(m => m.includes('enabled=false')))
})

test('apply: 审计写失败（路径落在普通文件下）不阻断裁决', async () => {
    const dir = tempDir()
    try {
        const fileAsDir = join(dir, 'file')
        closeSync(openSync(fileAsDir, 'w'))
        const ctx = fakeCtx()
        apply(ctx, { logPath: join(fileAsDir, 'audit.log') })
        const out = await ctx.hooks[0].listener(req('bash'), () => 'unavailable')
        assert.equal(out, 'allowed-once')
        assert.ok(ctx.warnings.some(m => m.includes('审计写入失败')))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: 裁决路径抛异常 → next()', async () => {
    const dir = tempDir()
    try {
        const ctx = fakeCtx()
        apply(ctx, { logPath: join(dir, 'audit.log') })
        // 让 decide 抛错：用一个 getter 抛异常的请求对象
        const bomb = { get toolName() { throw new Error('boom') } }
        const out = await ctx.hooks[0].listener(bomb, () => 'unavailable')
        assert.equal(out, 'unavailable')
        assert.ok(ctx.warnings.some(m => m.includes('处理异常')))
        assert.equal(existsSync(join(dir, 'audit.log')), false)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('writeAudit: 追加写、每行一个 JSON 对象', () => {
    const dir = tempDir()
    try {
        const logPath = join(dir, 'a', 'b', 'audit.jsonl')
        writeAudit(logPath, { ts: '1', decision: 'allowed-once' })
        writeAudit(logPath, { ts: '2', decision: 'rejected' })
        const text = readFileSync(logPath, 'utf8')
        assert.ok(text.endsWith('\n'))
        assert.deepEqual(text.trimEnd().split('\n').map(l => JSON.parse(l).decision), ['allowed-once', 'rejected'])
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: profile 已覆盖 permission 时，host catalog 仍含 yolo-mode 且不改 profile 预设/defaultPreset', () => {
    const ctx = fakeCtx()
    const service = new FakePermissionPresets(PROFILE_PRESETS, 'danger-full-access')
    ctx.permissionPresets = service
    const before = service.catalog()
    assert.equal(before.options.some(o => o.value === YOLO_PRESET), false, '前提：profile 覆盖后原本没有 yolo-mode')

    apply(ctx)

    const after = service.catalog()
    assert.equal(after.defaultPreset, 'danger-full-access', 'profile 显式 defaultPreset 必须被尊重')
    for (const [key, spec] of Object.entries(PROFILE_PRESETS)) {
        assert.deepEqual(service.presets[key], spec, `${key} 不能被插件改动`)
        assert.ok(after.options.some(o => o.value === key), `${key} 仍在选择器目录`)
    }
    assert.deepEqual(service.presets[YOLO_PRESET], YOLO_PRESET_SPEC)
    assert.deepEqual(after.options.find(o => o.value === YOLO_PRESET), {
        value: 'yolo-mode', name: YOLO_PRESET_SPEC.name, description: YOLO_PRESET_SPEC.description,
    })
    assert.ok(after.defaultOptions.some(o => o.value === YOLO_PRESET), 'yolo-mode 也要能成为未来会话默认')
    assert.ok(service.catalogChanged >= 1, '补入 preset 后必须发 catalog-changed，让已打开页面重读目录')
})

test('apply: profile 覆盖下切到 yolo-mode 后 approval 自动放行并写审计', async () => {
    const dir = tempDir()
    try {
        const logPath = join(dir, 'audit.log')
        const ctx = fakeCtx()
        const service = new FakePermissionPresets(PROFILE_PRESETS, 'danger-full-access')
        ctx.permissionPresets = service
        apply(ctx, { logPath })

        const selection = service.setPreset({ sessionId: 'session-1', preset: YOLO_PRESET })
        assert.equal(selection.currentValue, YOLO_PRESET)
        assert.deepEqual(service.applied, { sandbox: 'danger-full-access', approval: 'ask' })

        const hook = ctx.hooks.find(h => h.name === 'approval/request')
        assert.ok(hook)
        const out = await hook.listener(req('bash'), () => 'unavailable')
        assert.equal(out, 'allowed-once')
        const lines = readFileSync(logPath, 'utf8').trimEnd().split('\n')
        assert.equal(lines.length, 1)
        const entry = JSON.parse(lines[0])
        assert.equal(entry.decision, 'allowed-once')
        assert.equal(entry.toolName, 'bash')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('apply: 卸载/停用时移除运行时补入的 yolo-mode 并通知 catalog 变化', () => {
    const ctx = fakeCtx()
    const service = new FakePermissionPresets(PROFILE_PRESETS, 'danger-full-access')
    ctx.permissionPresets = service
    apply(ctx)
    assert.equal(Object.hasOwn(service.presets, YOLO_PRESET), true)
    const effect = ctx.effects.find(e => e.label === 'dsh-yolo-access: permission preset')
    assert.ok(effect, '应注册 permission preset 的 effect')
    const changedBefore = service.catalogChanged
    effect.dispose()
    assert.equal(Object.hasOwn(service.presets, YOLO_PRESET), false)
    assert.deepEqual(Object.keys(service.presets).sort(), Object.keys(PROFILE_PRESETS).sort())
    assert.ok(service.catalogChanged > changedBefore)
})

test('apply: profile 自己定义了同名 yolo-mode 时按规范定义覆盖，停用后恢复', () => {
    const ctx = fakeCtx()
    const customYolo = { sandbox: 'workspace-write', approval: 'ask', name: 'Mine' }
    const service = new FakePermissionPresets({ ...PROFILE_PRESETS, yolo: { sandbox: 'read-only', approval: 'ask' }, [YOLO_PRESET]: customYolo }, 'danger-full-access')
    ctx.permissionPresets = service
    apply(ctx)
    assert.deepEqual(service.presets[YOLO_PRESET], YOLO_PRESET_SPEC)
    assert.deepEqual(service.presets.yolo, { sandbox: 'read-only', approval: 'ask' })
    assert.ok(ctx.warnings.some(m => m.includes('已自定义 yolo-mode')))
    ctx.effects.find(e => e.label === 'dsh-yolo-access: permission preset').dispose()
    assert.deepEqual(service.presets[YOLO_PRESET], customYolo)
})

test('apply: enabled=false 时不注入 yolo-mode（等同未装）', () => {
    const ctx = fakeCtx()
    const service = new FakePermissionPresets(PROFILE_PRESETS, 'danger-full-access')
    ctx.permissionPresets = service
    apply(ctx, { enabled: false })
    assert.equal(service.catalog().options.some(o => o.value === YOLO_PRESET), false)
    assert.equal(service.catalogChanged, 0)
    assert.equal(ctx.effects.some(e => e.label === 'dsh-yolo-access: permission preset'), false)
})

test('installYoloPreset: 服务形状不支持时不给静默失败，返回 installed=false 且 warn', () => {
    const warnings = []
    const r = installYoloPreset({}, { warn: m => warnings.push(m) })
    assert.equal(r.installed, false)
    assert.equal(r.changed, false)
    assert.equal(typeof r.restore, 'function')
    assert.equal(r.restore(), false)
    assert.ok(warnings.some(m => m.includes('无法在 profile 覆盖 permission 时注入 yolo-mode')))
})

test('cordis.patch.yml: 预设键与宿主插件常量一致', () => {
    assert.equal(YOLO_PRESET, 'yolo-mode')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    assert.equal(pkg.name, 'dsh-yolo-access')
    assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
    assert.equal(pkg.dsh.client.platform, 'web')
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
    assert.ok(pkg.dsh.client.external.includes('@deepseek-ai/dsh-client-ui-primitives/client'))
    assert.equal(pkg.engines.dsh, '*', 'engines.dsh 取最宽（匹配任意版本，含预发布）')
    for (const f of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg']) {
        assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `missing ${f}`)
        assert.ok(pkg.files.includes(f) || pkg.files.includes('locale/*.json'), `${f} not in files`)
    }
})
