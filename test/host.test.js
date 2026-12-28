import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    apply, auditEntry, decide, defaultConfig, resolveConfig, writeAudit, YOLO_PRESET,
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
    }
    return ctx
}

const req = (toolName, extra = {}) => ({
    toolName,
    reason: `${toolName} wants to run`,
    agent: { session: { id: 'session-1' } },
    ...extra,
})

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
