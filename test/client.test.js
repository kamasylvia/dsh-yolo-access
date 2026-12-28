import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const CLIENT = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const ALL_KEYS = ['read-only', 'workspace-write', 'danger-full-access', 'auto', 'yolo-mode']
const t = (key, params) => (params ? key + JSON.stringify(params) : key)

/** 有状态的 hook 桩：每次渲染前 beginRender() 重置游标，状态跨渲染保留。 */
function statefulHooks() {
    const slots = []
    let cursor = 0
    return {
        beginRender() { cursor = 0 },
        useState(init) {
            const i = cursor++
            if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
            return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
        },
        useCallback: fn => fn,
        useEffect: () => {},
    }
}

/** 在 vm 里跑 client.js：捕获 __ModuleLoader__ 注册，注入假 React / 假 primitives。 */
function loadClient({ withPrimitives = true, hooks } = {}) {
    let registration
    const window = { __ModuleLoader__: { load(r) { registration = r } } }
    vm.runInNewContext(CLIENT, { window, console })
    assert.equal(registration.id, 'dsh-yolo-access')

    const React = {
        Fragment: Symbol('Fragment'),
        Component: class Component { constructor(props) { this.props = props } },
        // 像 React 一样：key 从 props 提出来；children 进 props.children（单个不包数组）
        createElement(type, props, ...children) {
            const { key, ...rest } = props ?? {}
            const flat = children.flat(Infinity)
            return { type, props: { ...rest, children: flat.length === 1 ? flat[0] : flat }, key, children: flat }
        },
        ...(hooks ?? { useCallback: fn => fn, useEffect: () => {}, useState: init => [typeof init === 'function' ? init() : init, () => {}] }),
    }
    const stubs = {}
    for (const name of [
        'IconChevronDownOutlineRegular', 'Menu', 'RiskConfirmation',
        'PermissionIconAutoReviewMedium', 'PermissionIconAutoReviewRegular',
        'PermissionIconFullAccessMedium', 'PermissionIconFullAccessRegular',
        'PermissionIconReadOnlyMedium', 'PermissionIconReadOnlyRegular',
        'PermissionIconWorkspaceWriteMedium', 'PermissionIconWorkspaceWriteRegular',
    ]) stubs[name] = Object.assign(() => null, { displayName: name })

    const requested = []
    const fakeRequire = (spec) => {
        requested.push(spec)
        if (spec === 'react') return React
        if (spec === '@deepseek-ai/dsh-client-ui-primitives/client') {
            if (!withPrimitives) throw new Error(`client-modules: require("${spec}") missed the module table`)
            return stubs
        }
        throw new Error(`unexpected require ${spec}`)
    }
    const plugin = registration.factory(fakeRequire)
    return { plugin, React, stubs, requested, window }
}

/**
 * 假 ctx：记录 locale.register / slots.inject / slots.register；remote.catalog 可编程。
 * resolveInject(key) → true 表示该关联键立即可用（默认两个键都可用，模拟 0.4 把 '.' 归一成 ':' 后同时命中）。
 * ctx.inject 返回的 record：fire() 新建子作用域再回调一次（模拟服务回来后 fiber 重启），dispose() 跑掉已登记的作用域效果。
 */
function fakeClientCtx(catalogResult, resolveInject = () => true) {
    const generation = { listeners: new Set(), value: { id: 7 } }
    generation.getSnapshot = () => generation.value
    generation.subscribe = fn => { generation.listeners.add(fn); return () => generation.listeners.delete(fn) }
    const remoteHandlers = new Map()
    const calls = { registered: null, injectResult: undefined, locale: [], commands: [], catalogCalls: 0, injects: [], slotRegisters: 0 }
    const ctx = {
        calls,
        effects: [],
        sessions: {
            binding: id => ({ session: { command: async line => { calls.commands.push([id, line]); return { ok: true, value: { matched: true } } } } }),
        },
        effect(factory, label) { const d = factory(); ctx.effects.push({ d, label }); return d },
        locale: { register(ns, dicts) { calls.locale.push([ns, dicts]); return () => {} } },
        remote: {
            $on(name, fn) { remoteHandlers.set(name, fn); return () => remoteHandlers.delete(name) },
            permissionPresets: { catalog: () => { calls.catalogCalls++; return catalogResult() } },
        },
        get(name) { return name === 'connection' ? { generation } : undefined },
        slots: {
            inject(name, fn) { calls.injected = name; calls.injectResult = fn() },
            register(options, component) { calls.slotRegisters++; calls.registered = { options, component }; return () => {} },
        },
        inject(deps, callback) {
            const record = { deps, scopes: [], resolved: false }
            const fire = () => {
                const scope = Object.create(ctx)
                scope.effects = []
                scope.effect = (factory, label) => { const d = factory(); scope.effects.push({ d, label }); return d }
                record.scopes.push(scope)
                callback(scope)
            }
            record.fire = fire
            record.dispose = () => { for (const scope of record.scopes) for (const e of scope.effects.splice(0)) e.d?.() }
            calls.injects.push(record)
            if (resolveInject(deps[0])) { record.resolved = true; fire() }
            return record
        },
    }
    return { ctx, generation, remoteHandlers, calls }
}

test('client.js: 注册 id 等于包名，factory 返回 inject + apply', () => {
    const { plugin, requested } = loadClient()
    assert.equal(typeof plugin.apply, 'function')
    assert.deepEqual(requested, ['react', '@deepseek-ai/dsh-client-ui-primitives/client'])
    for (const s of ['slots', 'sessions', 'locale', 'connection', 'remote']) assert.ok(plugin.inject.includes(s), s)
    // 关联键不进静态 inject（0.3 只认 '.'、0.4 用 ':'），改由 apply 里的双键 ctx.inject 等待
    assert.equal(plugin.inject.includes('remote.permissionPresets'), false)
    assert.deepEqual([...plugin.internals.REMOTE_KEYS], ['remote.permissionPresets', 'remote:permissionPresets'])
})

test('glyph Map: 五个预设键都有 menu 与 trigger 图标；yolo-mode 为自绘闪电（两档描边）', () => {
    const { plugin, stubs } = loadClient()
    const { glyphs, YOLO, FULL_ACCESS, AUTO_REVIEW } = plugin.internals
    assert.deepEqual([...glyphs.keys()].sort(), [...ALL_KEYS].sort())
    for (const key of ALL_KEYS) {
        const entry = glyphs.get(key)
        assert.equal(typeof entry.menu.type, 'function', `${key} menu`)
        assert.equal(typeof entry.trigger.type, 'function', `${key} trigger`)
    }
    assert.equal(glyphs.get('read-only').menu.type, stubs.PermissionIconReadOnlyRegular)
    assert.equal(glyphs.get('read-only').trigger.type, stubs.PermissionIconReadOnlyMedium)
    assert.equal(glyphs.get('workspace-write').menu.type, stubs.PermissionIconWorkspaceWriteRegular)
    assert.equal(glyphs.get(FULL_ACCESS).trigger.type, stubs.PermissionIconFullAccessMedium)
    assert.equal(glyphs.get(AUTO_REVIEW).menu.type, stubs.PermissionIconAutoReviewRegular)
    const bolt = glyphs.get(YOLO)
    assert.equal(bolt.menu.type.name, 'BoltGlyph')
    assert.equal(bolt.trigger.type.name, 'BoltGlyph')
    assert.equal(bolt.menu.props.strokeWidth, 1)
    assert.equal(bolt.trigger.props.strokeWidth, 1.3)
})

test('glyph Map: primitives 缺位时不炸，仅剩 yolo-mode 自绘图标（其余行退化为纯文本）', () => {
    const { plugin } = loadClient({ withPrimitives: false })
    assert.deepEqual([...plugin.internals.glyphs.keys()], ['yolo-mode'])
})

test('label 解析: "Yolo Mode" 非 kebab-case 原样显示；内置键走 locale 标签；改名预设用宿主名', () => {
    const { plugin } = loadClient()
    const { displayPresetName, displayPermissionPreset, permissionLabel } = plugin.internals
    assert.equal(displayPresetName('yolo-mode'), 'Yolo Mode')
    assert.equal(displayPresetName('Yolo Mode'), 'Yolo Mode')
    assert.equal(displayPermissionPreset('yolo-mode', 'Yolo Mode', t), 'Yolo Mode')
    assert.equal(displayPermissionPreset('read-only', 'read-only', t), 'preset.readOnly')
    assert.equal(displayPermissionPreset('read-only', 'Read Only', t), 'preset.readOnly')
    assert.equal(displayPermissionPreset('read-only', 'Custom', t), 'Custom')
    assert.equal(permissionLabel('auto', 'Auto review', t), 'auto.label')
    assert.equal(permissionLabel('yolo-mode', 'Yolo Mode', t), 'Yolo Mode')
})

test('风险确认集合 = danger-full-access / auto / yolo-mode；zh 与 en 键集一致且含 yolo 文案', () => {
    const { plugin } = loadClient()
    const { RISKY_PRESETS, zh, en } = plugin.internals
    assert.deepEqual([...RISKY_PRESETS].sort(), ['auto', 'danger-full-access', 'yolo-mode'])
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    for (const k of ['yolo.confirm.title', 'yolo.confirm.description', 'yolo.confirm.acknowledge', 'yolo.confirm.enable',
        'auto.badge', 'auto.description', 'auto.confirm.title', 'confirm.title', 'retry', 'fallback.label', 'mode']) {
        assert.ok(k in zh, k)
        assert.ok(zh[k].length > 0 && en[k].length > 0, k)
    }
})

test('错误边界: 渲染抛错后切换到 failed 态并渲染 fallback', () => {
    const { plugin, React } = loadClient()
    const B = plugin.internals.PermissionSelectBoundary
    assert.equal(Object.getPrototypeOf(B.prototype), React.Component.prototype)
    assert.equal(JSON.stringify(B.getDerivedStateFromError(new Error('x'))), '{"failed":true}')
    const fallback = { type: 'fallback' }
    const children = { type: 'inner' }
    const b = new B({ fallback, children })
    assert.equal(b.render(), children)
    b.state = { failed: true }
    assert.equal(b.render(), fallback)
})

test('apply: 注册 locale 词典；以 priority -1 注册到 conversation.input.permission；inject 面带 catalog store / select / retry', async () => {
    const { plugin } = loadClient()
    const { NS, SLOT, PermissionSelectYolo } = plugin.internals
    const { ctx, calls } = fakeClientCtx(() => Promise.resolve({ ok: true, value: { options: [] } }))
    plugin.apply(ctx)
    // 两键各注入一次；默认都命中（0.4 归一化语义）但只装一份
    assert.deepEqual(calls.injects.map(r => Array.from(r.deps).join(',')), ['remote.permissionPresets', 'remote:permissionPresets'])
    assert.deepEqual(calls.injects.map(r => r.resolved), [true, true])
    assert.equal(calls.locale.length, 1)
    assert.equal(calls.locale[0][0], NS)
    assert.deepEqual(Object.keys(calls.locale[0][1]).sort(), ['en', 'zh'])
    assert.equal(calls.injected, SLOT)
    assert.equal(calls.slotRegisters, 1)
    const { options, component } = calls.registered
    assert.equal(options.name, SLOT)
    assert.equal(options.priority, -1)
    assert.equal(options.locale, NS)
    assert.equal(component, PermissionSelectYolo)
    const face = options.inject('session-1')
    const store = face.hooks.permissionCatalog
    assert.equal(typeof store.getSnapshot, 'function')
    assert.equal(typeof store.subscribe, 'function')
    assert.equal(store.getSnapshot().value, null)
    assert.equal(typeof face.select, 'function')
    assert.equal(typeof face.retry, 'function')
    assert.equal(await face.select('yolo-mode'), true)
    assert.deepEqual(calls.commands, [['session-1', '/permission yolo-mode']])
    assert.equal(typeof calls.injectResult, 'function')
    // 效果全挂在命中的那个子作用域上（active 复位 + 词典 + catalog 释放），根 ctx 不挂；第二个作用域空转
    assert.equal(ctx.effects.length, 0)
    assert.deepEqual(calls.injects[0].scopes[0].effects.map(e => e.label),
        ['dsh-yolo-access: remote scope', 'dsh-yolo-access: dictionaries', 'dsh-yolo-access: catalog directory'])
    assert.equal(calls.injects[1].scopes[0].effects.length, 0)
})

test('apply: 双键注入 — 都不解析则不装；先命中的装一份；作用域销毁后另一键再命中即重装', () => {
    const { plugin } = loadClient()
    const { SLOT } = plugin.internals
    const { ctx, calls } = fakeClientCtx(() => Promise.resolve({ ok: true, value: { options: [] } }), () => false)
    plugin.apply(ctx)
    // 1) 两个键都还没解析（0.3 上冒号键永远不解析；点号键等宿主命名空间上线）：什么都不注册
    assert.deepEqual(calls.injects.map(r => Array.from(r.deps).join(',')), ['remote.permissionPresets', 'remote:permissionPresets'])
    assert.equal(calls.locale.length, 0)
    assert.equal(calls.slotRegisters, 0)
    assert.equal(calls.registered, null)
    // 2) 冒号键先命中（0.4 语义）→ 装一份
    const colon = calls.injects[1]
    colon.fire()
    assert.equal(calls.locale.length, 1)
    assert.equal(calls.slotRegisters, 1)
    assert.equal(calls.injected, SLOT)
    // 3) 点号键随后也命中（0.4 把 '.' 归一成同一服务）→ active 守住，不重复装（重复会触发槽同优先级冲突）
    const dot = calls.injects[0]
    dot.fire()
    assert.equal(calls.locale.length, 1)
    assert.equal(calls.slotRegisters, 1)
    assert.equal(dot.scopes[0].effects.length, 0)
    // 4) 承载 setup 的作用域销毁（远端命名空间下线）→ active 复位、catalog 释放；点号键再命中 → 重装
    colon.dispose()
    assert.equal(colon.scopes[0].effects.length, 0)
    dot.fire()
    assert.equal(calls.locale.length, 2)
    assert.equal(calls.slotRegisters, 2)
    assert.deepEqual(dot.scopes[1].effects.map(e => e.label), ['dsh-yolo-access: remote scope', 'dsh-yolo-access: dictionaries', 'dsh-yolo-access: catalog directory'])
    // 5) 重装后重复命中仍只保留一份
    colon.fire()
    assert.equal(calls.locale.length, 2)
    assert.equal(calls.slotRegisters, 2)
})

test('PermissionCatalogDirectory: 首次读取落 store；失败落 error；重试清 error 后再落值；换代重读；dispose 停订阅', async () => {
    const { plugin } = loadClient()
    const { PermissionCatalogDirectory } = plugin.internals
    let result = { ok: true, value: { options: [{ value: 'yolo-mode', name: 'Yolo Mode' }] } }
    const { ctx, generation, remoteHandlers, calls } = fakeClientCtx(() => Promise.resolve(result))
    const dir = new PermissionCatalogDirectory(ctx)
    assert.ok(remoteHandlers.has('permission-presets/catalog-changed'))
    assert.equal(dir.store.getSnapshot().version, 0)
    await dir.load()
    assert.equal(JSON.stringify(dir.store.getSnapshot()), JSON.stringify({ value: result.value, error: null, version: 1 }))

    result = { ok: false, error: { code: 'gateway/x', message: 'boom' } }
    dir.refresh()
    await dir.pending
    await new Promise(r => setTimeout(r, 0))
    assert.equal(dir.store.getSnapshot().value, null)
    assert.match(dir.store.getSnapshot().error.message, /gateway\/x: boom/)

    result = { ok: true, value: { options: [] } }
    dir.refresh()
    assert.equal(dir.store.getSnapshot().error, null, '重试进入加载态时撤下错误')
    await new Promise(r => setTimeout(r, 0))
    assert.equal(dir.store.getSnapshot().value.options.length, 0)
    assert.equal(dir.store.getSnapshot().version, 2)

    calls.catalogCalls = 0
    generation.value = { id: 8 }
    for (const fn of generation.listeners) fn()
    assert.equal(dir.store.getSnapshot().value, null)
    await new Promise(r => setTimeout(r, 0))
    assert.equal(calls.catalogCalls, 1)
    assert.equal(dir.store.getSnapshot().value.options.length, 0)

    // catalog-changed 转发事件 → 重读
    calls.catalogCalls = 0
    remoteHandlers.get('permission-presets/catalog-changed')()
    await new Promise(r => setTimeout(r, 0))
    assert.equal(calls.catalogCalls, 1)

    dir.dispose()
    assert.equal(remoteHandlers.has('permission-presets/catalog-changed'), false)
    assert.equal(generation.listeners.size, 0)
    await assert.rejects(dir.load(), /disposed/)
})

test('submit: 命令失败或宿主无 /permission 命令时抛错（组件 catch 后不改 pick）', async () => {
    const { plugin } = loadClient()
    const { ctx, calls } = fakeClientCtx(() => Promise.resolve({ ok: true, value: { options: [] } }))
    plugin.apply(ctx)
    const face = calls.registered.options.inject('s')
    ctx.sessions.binding = () => ({ session: { command: async () => ({ ok: false, error: { code: 'c', message: 'm' } }) } })
    await assert.rejects(face.select('read-only'), /permission switch failed: c: m/)
    ctx.sessions.binding = () => ({ session: { command: async () => ({ ok: true, value: { matched: false } }) } })
    await assert.rejects(face.select('read-only'), /no \/permission command/)
    ctx.sessions.binding = () => undefined
    await assert.rejects(face.select('read-only'), /not materialized/)
})

test('PermissionSelectYolo: selection 缺席时不渲染控件；有值时渲染边界（key=version，fallback 为纯文本控件）', () => {
    const { plugin } = loadClient()
    const { PermissionSelectYolo: P, PermissionSelectInner, PermissionTextFallback, PermissionSelectBoundary } = plugin.internals
    const state = { value: { options: [] }, error: null, version: 3 }
    const base = { locked: false, select: async () => true, retry: () => {}, t, usePermissionCatalog: sel => sel(state) }
    const none = P({ ...base, useProjection: () => undefined })
    assert.equal(none.children[0].type, 'style')
    assert.equal(none.children[1], null)
    const selection = { currentValue: 'yolo-mode' }
    const tree = P({ ...base, useProjection: () => selection })
    const boundary = tree.children[1]
    assert.equal(boundary.type, PermissionSelectBoundary)
    assert.equal(boundary.key, 3)
    assert.equal(boundary.props.fallback.type, PermissionTextFallback)
    assert.equal(boundary.props.fallback.props.selection, selection)
    assert.equal(boundary.props.children.type, PermissionSelectInner)
    assert.equal(boundary.props.children.props.retry.length, 0)
})

test('PermissionSelectInner: catalog 读失败 → 重试按钮；加载中 → null；selection 缺席 → null', () => {
    const { plugin } = loadClient()
    const { PermissionSelectInner: Inner } = plugin.internals
    const base = { locked: false, select: async () => true, t }
    assert.equal(Inner({ ...base, selection: undefined, catalog: null, error: null, retry: () => {} }), null)
    assert.equal(Inner({ ...base, selection: { currentValue: 'x' }, catalog: null, error: null, retry: () => {} }), null)
    let clicked = 0
    const btn = Inner({ ...base, selection: { currentValue: 'x' }, catalog: null, error: new Error('e'), retry: () => { clicked++ } })
    assert.equal(btn.type, 'button')
    assert.equal(btn.props.className, 'dya-trigger')
    assert.deepEqual(btn.children[0].children, ['retry'])
    btn.props.onClick()
    assert.equal(clicked, 1)
})

const CATALOG = {
    options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
        { value: 'auto', name: 'Auto review', description: 'host copy' },
        { value: 'yolo-mode', name: 'Yolo Mode', description: '全权限沙箱' },
    ],
}

test('PermissionSelectInner: 五行菜单项都带 icon，auto 行带 badge 且文案走 locale，trigger 用 yolo-mode 闪电', () => {
    const { plugin } = loadClient()
    const { PermissionSelectInner: Inner } = plugin.internals
    const tree = Inner({ locked: false, select: async () => true, t, selection: { currentValue: 'yolo-mode' }, catalog: CATALOG, error: null, retry: () => {} })
    const [menu] = tree.children
    assert.equal(menu.type.displayName, 'Menu')
    assert.equal(menu.props.side, 'top')
    assert.equal(menu.props.portal, true)
    assert.equal(menu.props.selectedId, 'yolo-mode')
    assert.deepEqual(menu.props.items.map(i => i.id), ALL_KEYS)
    for (const item of menu.props.items) assert.ok(item.icon && typeof item.icon.type === 'function', `${item.id} icon`)
    assert.deepEqual(menu.props.items.map(i => typeof i.label === 'string' ? i.label : i.label.children[0].children[0]),
        ['preset.readOnly', 'preset.workspaceWrite', 'preset.fullAccess', 'auto.label', 'Yolo Mode'])
    assert.equal(menu.props.items[3].label.type, 'span')
    assert.deepEqual(menu.props.items[3].label.children[1].children, ['auto.badge'])
    assert.equal(menu.props.items[4].label, 'Yolo Mode')
    const trigger = menu.props.anchor
    assert.equal(trigger.type, 'button')
    assert.equal(trigger.props.title, '全权限沙箱')
    assert.equal(trigger.props['aria-label'], 'mode{"name":"Yolo Mode"}')
    assert.equal(trigger.children[0].props.children.type.name, 'BoltGlyph')
    assert.equal(trigger.children[0].props.children.props.strokeWidth, 1.3)
    assert.deepEqual(trigger.children[1].children, ['Yolo Mode'])
    assert.equal(tree.children[1], false)
})

test('choose: 当前值不动；危险预设（full/auto/yolo）先弹确认，确认后才提交；其余直接提交', () => {
    const hooks = statefulHooks()
    const { plugin } = loadClient({ hooks })
    const { PermissionSelectInner: Inner } = plugin.internals
    const submitted = []
    const props = {
        locked: false,
        select: async id => { submitted.push(id); return true },
        t,
        selection: { currentValue: 'read-only' },
        catalog: CATALOG,
        error: null,
        retry: () => {},
    }
    hooks.beginRender()
    const { onSelect: choose } = Inner(props).children[0].props
    choose('read-only')
    choose('workspace-write')
    assert.deepEqual(submitted, ['workspace-write'])
    for (const risky of ['danger-full-access', 'auto', 'yolo-mode']) {
        hooks.beginRender()
        Inner(props).children[0].props.onSelect(risky)
        hooks.beginRender()
        const dialog = Inner(props).children[1]
        assert.equal(dialog.type.displayName, 'RiskConfirmation', risky)
        const expected = risky === 'yolo-mode' ? 'yolo.confirm' : risky === 'auto' ? 'auto.confirm' : 'confirm'
        assert.equal(dialog.props.title, `${expected}.title`)
        assert.equal(dialog.props.confirmLabel, `${expected}.enable`)
        assert.equal(dialog.props.acknowledgeLabel, `${expected}.acknowledge`)
        assert.equal(dialog.props.cancelLabel, 'confirm.cancel')
        assert.equal(dialog.props.open, true)
        dialog.props.onCancel()
    }
    assert.deepEqual(submitted, ['workspace-write'], '取消不提交')
    hooks.beginRender()
    Inner(props).children[0].props.onSelect('yolo-mode')
    hooks.beginRender()
    Inner(props).children[1].props.onConfirm()
    hooks.beginRender()
    assert.equal(Inner(props).children[1], false)
    assert.deepEqual(submitted, ['workspace-write', 'yolo-mode'])
})

test('PermissionTextFallback: 原生 select 列出全部预设，危险预设经 window.confirm 后才提交', () => {
    const { plugin, window } = loadClient()
    const { PermissionTextFallback: F } = plugin.internals
    const confirms = []
    window.confirm = msg => { confirms.push(msg); return confirms.length !== 1 }
    {
        const submitted = []
        const tree = F({ locked: false, select: async id => { submitted.push(id); return true }, t, selection: { currentValue: 'read-only' }, catalog: CATALOG })
        const select = tree.children[1]
        assert.equal(select.type, 'select')
        assert.equal(select.props.value, 'read-only')
        assert.deepEqual(select.children.map(o => o.props.value), ALL_KEYS)
        select.props.onChange({ target: { value: 'yolo-mode' } })
        assert.deepEqual(submitted, [], 'confirm 返回 false 时不提交')
        select.props.onChange({ target: { value: 'yolo-mode' } })
        assert.deepEqual(submitted, ['yolo-mode'])
        assert.deepEqual(confirms, ['confirm.description', 'confirm.description'])
        select.props.onChange({ target: { value: 'workspace-write' } })
        assert.deepEqual(submitted, ['yolo-mode', 'workspace-write'], '非危险预设不弹 confirm')
        assert.equal(confirms.length, 2)
        assert.deepEqual(tree.children[0].children, ['fallback.label'])
    }
})
