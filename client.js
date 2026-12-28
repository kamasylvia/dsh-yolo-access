/**
 * dsh-yolo-access — 客户端半侧（浏览器；手写 JS + React.createElement，无构建链）。
 *
 * 以 priority -1 注册 conversation.input.permission（single 槽，内置选择器在 priority 0；
 * 规则 lowest renders，同优先级会抛错），接管 composer 的权限控件。
 * 语义照抄内置 @deepseek-ai/dsh-client-ui-permission-presets：进程级 catalog
 * （remote.permissionPresets + permission-presets/catalog-changed + connection.generation）、
 * session 的 permissions projection 读当前值、选择走 session.command('/permission <preset>')、
 * auto 行的 badge/description、危险预设切前弹 RiskConfirmation。
 * 差异只有三处：图标 Map 覆盖全部五个键（yolo-mode 用自绘闪电，其余复用 primitives 的
 * PermissionIcon*，shadow 之后内置图标不会自动带过来）；组件带错误边界，任何渲染错误
 * 降级为无图标纯文本控件，权限控件绝不从 composer 消失；关联服务键用 '.' / ':' 双键注入，
 * 同时兼容 cordis 4.2（0.3）与 4.3（0.4 起，'.' 只是临时静默归一化）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-yolo-access',
  factory(require) {
    const React = require('react')
    const { Component, useCallback, useEffect, useState } = React
    const h = React.createElement
    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    } catch {
      // DSH 升级后模块表可能不再提供该行：组件内部会抛错并由错误边界降级为纯文本控件。
    }
    const {
      IconChevronDownOutlineRegular, Menu, RiskConfirmation,
      PermissionIconAutoReviewMedium, PermissionIconAutoReviewRegular,
      PermissionIconFullAccessMedium, PermissionIconFullAccessRegular,
      PermissionIconReadOnlyMedium, PermissionIconReadOnlyRegular,
      PermissionIconWorkspaceWriteMedium, PermissionIconWorkspaceWriteRegular,
    } = primitives ?? {}

    const NS = 'yolo-access.permission'
    const SLOT = 'conversation.input.permission'
    const FULL_ACCESS = 'danger-full-access'
    const AUTO_REVIEW = 'auto'
    const YOLO = 'yolo-mode'
    /** 切换到这些预设前要过一次风险确认（与内置 full access 同级语义，仅切预设时一次）。 */
    const RISKY_PRESETS = new Set([FULL_ACCESS, AUTO_REVIEW, YOLO])

    /* ---------- 文案（Client locale；预设名与 description 来自宿主配置，不翻） ---------- */

    const zh = {
      'mode': '访问模式，当前：{name}',
      'close': '关闭',
      'preset.readOnly': '仅可查看',
      'preset.workspaceWrite': '工作区内修改',
      'preset.fullAccess': '完全权限',
      'confirm.title': '确认启用完全权限？',
      'confirm.description': '启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
      'confirm.acknowledge': '我已了解风险，并愿意继续',
      'confirm.cancel': '取消',
      'confirm.enable': '启用完全权限',
      'auto.label': '自动审查',
      'auto.badge': 'EXP',
      'auto.description': '无沙箱运行；每次原生工具调用和 PTC 内层调用前由同一模型进行实验性审查。',
      'auto.confirm.title': '确认启用自动审查（实验）？',
      'auto.confirm.description': '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
      'auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
      'auto.confirm.enable': '启用自动审查',
      'yolo.confirm.title': '确认启用 Yolo Mode？',
      'yolo.confirm.description': 'Yolo Mode 使用全权限沙箱，并由 dsh-yolo-access 插件自动放行所有到达审批的请求（仅 denyAlways 黑名单除外），每次放行都写入审计日志。启用后智能体可以在不再询问你的情况下执行敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
      'yolo.confirm.acknowledge': '我已了解风险，并愿意继续',
      'yolo.confirm.enable': '启用 Yolo Mode',
      'retry': '权限目录读取失败，点击重试',
      'unavailable': '权限预设目录读取失败',
      'fallback.label': '权限',
    }

    const en = {
      'mode': 'Access mode, current: {name}',
      'close': 'Close',
      'preset.readOnly': 'Read Only',
      'preset.workspaceWrite': 'Workspace Write',
      'preset.fullAccess': 'Full access',
      'confirm.title': 'Enable Full access?',
      'confirm.description': 'Full access reduces confirmation steps and lets the agent perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust the current task.',
      'confirm.acknowledge': 'I understand the risks and want to continue',
      'confirm.cancel': 'Cancel',
      'confirm.enable': 'Enable Full access',
      'auto.label': 'Auto review',
      'auto.badge': 'EXP',
      'auto.description': 'Run without a sandbox after an experimental same-model review of every native tool call and PTC inner call.',
      'auto.confirm.title': 'Enable Auto review (experimental)?',
      'auto.confirm.description': 'Auto review runs without a sandbox. Before every native tool call and PTC inner call, the same model as the current agent reviews whether to allow it; you approve or reject each call it denies. This feature is experimental, can falsely allow or deny actions, and uses additional tokens.',
      'auto.confirm.acknowledge': 'I understand these risks and want to continue',
      'auto.confirm.enable': 'Enable Auto review',
      'yolo.confirm.title': 'Enable Yolo Mode?',
      'yolo.confirm.description': 'Yolo Mode runs with the full-access sandbox, and the dsh-yolo-access plugin auto-allows every request that reaches approval (except the denyAlways list), logging each decision to its audit log. The agent can perform sensitive operations, file changes, or external commands without asking you. Only use it when you trust the current task.',
      'yolo.confirm.acknowledge': 'I understand the risks and want to continue',
      'yolo.confirm.enable': 'Enable Yolo Mode',
      'retry': 'Permission catalog unavailable — retry',
      'unavailable': 'The permission preset catalog could not be read',
      'fallback.label': 'Permissions',
    }

    /* ---------- 纯函数（presentation，照抄内置 presentation.ts） ---------- */

    const PRESET_LABEL_KEYS = new Map([
      ['read-only', 'preset.readOnly'],
      ['workspace-write', 'preset.workspaceWrite'],
      [FULL_ACCESS, 'preset.fullAccess'],
    ])

    /** 常规 kebab-case 键转 Title Case；'Yolo Mode' 这类非 kebab 名原样返回。 */
    function displayPresetName(name) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
      return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
    }

    /** 内置键且宿主未改名（仍等于英文默认标签）→ 走 locale 标签；否则用宿主名的常规显示形式。 */
    function displayPermissionPreset(value, name, t) {
      const key = PRESET_LABEL_KEYS.get(value)
      if (key !== undefined && (name === value || name === en[key])) return t(key)
      return displayPresetName(name)
    }

    function permissionLabel(value, name, t) {
      if (value === AUTO_REVIEW) return t('auto.label')
      return displayPermissionPreset(value, name, key => t(key))
    }

    function optionBadge(value, t) {
      return value === AUTO_REVIEW ? t('auto.badge') : undefined
    }

    function optionDescription(option, t) {
      return option.value === AUTO_REVIEW ? t('auto.description') : option.description
    }

    /* ---------- 图标（五键全覆盖） ---------- */

    // 自绘闪电：currentColor 跟随文字色，outline 风格与产品图标一致。
    function BoltGlyph({ strokeWidth = 1 }) {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true', strokeWidth,
      }, h('path', {
        vectorEffect: 'non-scaling-stroke',
        d: 'M9.5 1.5L3.5 9H7.5L6.5 14.5L12.5 7H8.5L9.5 1.5Z',
        stroke: 'currentColor', strokeLinejoin: 'round',
      }))
    }

    const icon = Comp => (typeof Comp === 'function' ? h(Comp) : undefined)
    const pair = (menu, trigger) => {
      const m = icon(menu)
      const t = icon(trigger)
      return m === undefined && t === undefined ? undefined : { menu: m, trigger: t }
    }

    /** value → { menu, trigger }；内置四键来自 primitives，yolo-mode 自绘。缺组件时该键不入表（行退化为纯文本）。 */
    function buildGlyphs(P) {
      const map = new Map()
      const put = (key, entry) => { if (entry !== undefined) map.set(key, entry) }
      put('read-only', pair(P.PermissionIconReadOnlyRegular, P.PermissionIconReadOnlyMedium))
      put('workspace-write', pair(P.PermissionIconWorkspaceWriteRegular, P.PermissionIconWorkspaceWriteMedium))
      put(FULL_ACCESS, pair(P.PermissionIconFullAccessRegular, P.PermissionIconFullAccessMedium))
      put(AUTO_REVIEW, pair(P.PermissionIconAutoReviewRegular, P.PermissionIconAutoReviewMedium))
      put(YOLO, { menu: h(BoltGlyph, { strokeWidth: 1 }), trigger: h(BoltGlyph, { strokeWidth: 1.3 }) })
      return map
    }

    const glyphs = buildGlyphs(primitives ?? {})
    const glyphOf = (value, surface) => glyphs.get(value)?.[surface]

    /* ---------- 进程级 catalog（照抄内置 catalog.ts，外加失败态） ---------- */

    function createSnapshotStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        getSnapshot: () => state,
        subscribe(fn) {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        },
        set(next) {
          state = next
          for (const fn of Array.from(listeners)) fn()
        },
      }
    }

    class PermissionCatalogDirectory {
      constructor(ctx) {
        this.store = createSnapshotStore({ value: null, error: null, version: 0 })
        this.connection = ctx.get('connection')
        this.remote = ctx.remote.permissionPresets
        this.disposed = false
        this.initialized = false
        this.epoch = 0
        this.pending = undefined
        this.generationId = undefined
        this.failure = new Error('permission catalog has no complete value')
        this.stopCatalog = ctx.remote.$on('permission-presets/catalog-changed', () => { this.refresh() })
        this.stopGeneration = this.connection.generation.subscribe(() => { this.syncGeneration() })
        this.syncGeneration()
      }

      refresh() {
        if (this.disposed) return
        const generationId = this.connection.generation.getSnapshot()?.id
        if (generationId === undefined) return
        if (generationId !== this.generationId) {
          this.syncGeneration()
          return
        }
        this.startRead(generationId)
      }

      /** 命令式读取（等活跃刷新落定后返回完整 catalog）。 */
      async load() {
        if (this.pending === undefined && this.store.getSnapshot().value === null) this.refresh()
        while (!this.disposed) {
          const generationId = this.connection.generation.getSnapshot()?.id
          if (generationId === undefined) throw new Error('permission catalog has no active Host connection')
          if (generationId !== this.generationId) this.syncGeneration()
          const pending = this.pending
          if (pending !== undefined) {
            await pending
            continue
          }
          const state = this.store.getSnapshot()
          if (state.value !== null) return state.value
          throw this.failure
        }
        throw new Error('permission catalog directory is disposed')
      }

      dispose() {
        if (this.disposed) return
        this.disposed = true
        ++this.epoch
        this.pending = undefined
        this.stopGeneration()
        this.stopCatalog()
      }

      syncGeneration() {
        if (this.disposed) return
        const generationId = this.connection.generation.getSnapshot()?.id
        if (this.initialized && generationId === this.generationId) return
        this.initialized = true
        this.generationId = generationId
        ++this.epoch
        this.pending = undefined
        this.failure = new Error('permission catalog has no complete value')
        this.store.set({ value: null, error: null, version: this.store.getSnapshot().version })
        if (generationId !== undefined) this.startRead(generationId)
      }

      startRead(generationId) {
        const epoch = ++this.epoch
        this.failure = new Error('permission catalog has no complete value')
        // 重试期间撤下「重试」入口（回到加载态）；已有旧值时保留旧值直到新值到达。
        const before = this.store.getSnapshot()
        if (before.value === null && before.error !== null) this.store.set({ ...before, error: null })
        const operation = this.remote.catalog()
          .then((result) => {
            if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
            if (!this.accepts(epoch, generationId)) return
            this.store.set({ value: result.value, error: null, version: this.store.getSnapshot().version + 1 })
          })
          .catch((error) => {
            if (!this.accepts(epoch, generationId)) return
            this.failure = error instanceof Error ? error : new Error(String(error))
            this.store.set({ value: null, error: this.failure, version: this.store.getSnapshot().version })
          })
          .finally(() => {
            if (this.pending === operation) this.pending = undefined
          })
        this.pending = operation
      }

      accepts(epoch, generationId) {
        return !this.disposed
          && epoch === this.epoch
          && generationId === this.generationId
          && this.connection.generation.getSnapshot()?.id === generationId
      }
    }

    /* ---------- 样式（类名 dya- 前缀，只引用 --dsw-* token） ---------- */

    const CSS = `
.dya-trigger{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:220px;height:28px;padding:0 4px 0 12px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;cursor:pointer}
@media (hover:hover){.dya-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dya-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.dya-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.dya-triggerIcon{display:inline-flex;flex:0 0 auto}
.dya-triggerIcon svg{width:16px;height:16px}
.dya-triggerLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dya-optionLabel{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%}
.dya-optionLabelText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dya-badge{flex:none;color:var(--dsw-alias-label-tertiary);font-size:8px;line-height:10px;font-weight:500;letter-spacing:.2px}
.dya-chevron{display:inline-flex;flex:0 0 auto;color:var(--dsw-alias-label-caption);transition:transform 120ms ease}
.dya-chevronOpen{transform:rotate(180deg)}
.dya-fallback{display:inline-flex;align-items:center;gap:4px;height:28px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dya-fallbackSelect{max-width:160px;height:24px;padding:0 4px;border:1px solid var(--dsw-alias-border-primary,transparent);border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit}
@container (max-width:460px){.dya-triggerIcon~.dya-triggerLabel{display:none}}
`

    /* ---------- 组件 ---------- */

    const safeT = (t) => (key, params) => {
      try { return t(key, params) } catch { return key }
    }

    // 内层：真正的选择器（内置 PermissionSelect 的逐行移植）。
    function PermissionSelectInner({ locked, select, t, selection, catalog, error, retry }) {
      const [pick, setPick] = useState(null)
      const [open, setOpen] = useState(false)
      const [confirmation, setConfirmation] = useState(null)
      const [acknowledged, setAcknowledged] = useState(false)

      useEffect(() => {
        if (!locked && selection !== undefined && catalog !== null
          && (confirmation === null || catalog.options.some(option => option.value === confirmation))) return
        setOpen(false)
        setAcknowledged(false)
        setConfirmation(null)
      }, [catalog, confirmation, locked, selection])

      const submit = useCallback((id) => {
        setPick(id)
        void select(id)
          .catch(() => false)
          .then(() => { setPick(null) })
      }, [select])

      const closeConfirmation = useCallback(() => {
        setAcknowledged(false)
        setConfirmation(null)
      }, [])

      const confirmSelection = useCallback(() => {
        closeConfirmation()
        submit(confirmation)
      }, [closeConfirmation, confirmation, submit])

      const closeMenu = useCallback(() => { setOpen(false) }, [])

      const choose = useCallback((id) => {
        if (selection === undefined) return
        setOpen(false)
        if (id === selection.currentValue) return
        if (RISKY_PRESETS.has(id)) {
          setAcknowledged(false)
          setConfirmation(id)
          return
        }
        submit(id)
      }, [selection, submit])

      if (selection === undefined) return null
      if (catalog === null) {
        // 读失败时给重试入口，不把控件藏掉；首次加载中先不渲染。
        if (error === null) return null
        return h('button', {
          type: 'button',
          className: 'dya-trigger',
          title: t('unavailable'),
          'aria-label': t('unavailable'),
          disabled: locked,
          onClick: retry,
        }, h('span', { className: 'dya-triggerLabel' }, t('retry')))
      }

      const currentValue = pick !== null && catalog.options.some(option => option.value === pick)
        ? pick : selection.currentValue
      const current = catalog.options.find(option => option.value === currentValue)
      const currentLabel = current === undefined
        ? permissionLabel(currentValue, currentValue, t)
        : permissionLabel(current.value, current.name, t)
      const busy = pick !== null || confirmation !== null

      const items = catalog.options.map((option) => {
        const icon = glyphOf(option.value, 'menu')
        const label = permissionLabel(option.value, option.name, t)
        const badge = optionBadge(option.value, t)
        return {
          id: option.value,
          label: badge === undefined
            ? label
            : h('span', { className: 'dya-optionLabel', 'aria-label': `${label} ${badge}` },
              h('span', { className: 'dya-optionLabelText' }, label),
              h('span', { className: 'dya-badge' }, badge)),
          ...(icon === undefined ? {} : { icon }),
        }
      })

      const scope = confirmation === YOLO ? 'yolo.confirm' : confirmation === AUTO_REVIEW ? 'auto.confirm' : 'confirm'
      const triggerIcon = glyphOf(currentValue, 'trigger')

      return h(React.Fragment, null,
        h(Menu, {
          open,
          items,
          selectedId: currentValue,
          onSelect: choose,
          onClose: closeMenu,
          side: 'top',
          portal: true,
          anchor: h('button', {
            type: 'button',
            className: 'dya-trigger',
            'aria-label': t('mode', { name: currentLabel }),
            title: current === undefined ? undefined : optionDescription(current, t),
            disabled: locked || busy,
            onClick: () => { setOpen(!open) },
          },
          triggerIcon !== undefined && h('span', { className: 'dya-triggerIcon', 'aria-hidden': true }, triggerIcon),
          h('span', { className: 'dya-triggerLabel' }, currentLabel),
          h('span', { className: 'dya-chevron' + (open ? ' dya-chevronOpen' : ''), 'aria-hidden': true },
            h(IconChevronDownOutlineRegular))),
        }),
        confirmation !== null && h(RiskConfirmation, {
          open: true,
          title: t(`${scope}.title`),
          description: t(`${scope}.description`),
          acknowledgeLabel: t(`${scope}.acknowledge`),
          cancelLabel: t('confirm.cancel'),
          closeLabel: t('close'),
          confirmLabel: t(`${scope}.enable`),
          acknowledged,
          disabled: locked,
          onAcknowledgedChange: setAcknowledged,
          onCancel: closeConfirmation,
          onConfirm: confirmSelection,
        }))
    }

    // 降级控件：无图标纯文本 + 原生 select；危险预设用 confirm 过一次风险确认。
    function PermissionTextFallback({ locked, select, t, selection, catalog }) {
      const tt = safeT(t)
      const options = catalog === null ? [] : catalog.options
      const current = selection.currentValue
      const onChange = (event) => {
        const id = event.target.value
        if (id === current) return
        if (RISKY_PRESETS.has(id) && !window.confirm(tt('confirm.description'))) return
        void select(id).catch(() => {})
      }
      return h('label', { className: 'dya-fallback', title: tt('fallback.label') },
        h('span', { className: 'dya-triggerLabel' }, tt('fallback.label')),
        h('select', {
          className: 'dya-fallbackSelect',
          value: current,
          disabled: locked || options.length === 0,
          'aria-label': tt('mode', { name: current }),
          onChange,
        }, options.length === 0
          ? h('option', { value: current }, current)
          : options.map(option => h('option', { key: option.value, value: option.value },
            permissionLabel(option.value, option.name, tt)))))
    }
    class PermissionSelectBoundary extends Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error) {
        console.error('[dsh-yolo-access] permission selector crashed; falling back to text control', error)
      }

      render() {
        return this.state.failed ? this.props.fallback : this.props.children
      }
    }

    // 外层：只跑框架自带的 hook（projection / catalog），把易错的渲染全部隔离进边界。
    function PermissionSelectYolo({ locked, select, retry, t, usePermissionCatalog, useProjection }) {
      const selection = useProjection('permissions')
      const catalogState = usePermissionCatalog(state => state)
      const catalog = catalogState.value
      const shared = { locked, select, t, selection, catalog }
      return h(React.Fragment, null,
        h('style', { 'data-dya': 'permission' }, CSS),
        selection === undefined ? null : h(PermissionSelectBoundary, {
          // catalog 换新（重试成功 / 目录变更）时重挂边界，重新尝试完整控件。
          key: catalogState.version,
          fallback: h(PermissionTextFallback, shared),
        }, h(PermissionSelectInner, {
          ...shared,
          error: catalogState.error,
          retry: () => retry(),
        })))
    }

    /* ---------- 插件体 ---------- */

    /**
     * 关联服务键的两种拼法：0.4 起 cordis 用 ':'（upgrade-guide cordis-associate-colon），
     * 0.3 的 cordis 4.2 只认 '.'。两键各注入一次，谁先解析谁启动；0.4 会把 '.' 静默归一成 ':'，
     * 两个作用域同时命中，靠 active 保证只装一份。
     */
    const REMOTE_KEYS = ['remote.permissionPresets', 'remote:permissionPresets']

    function setup(ctx) {
      const sessions = ctx.sessions
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-yolo-access: dictionaries')

      const catalog = new PermissionCatalogDirectory(ctx)
      ctx.effect(() => () => { catalog.dispose() }, 'dsh-yolo-access: catalog directory')

      const submit = async (sessionId, preset) => {
        const live = sessions.binding(sessionId)?.session
        if (live === undefined) throw new Error('this session is not materialized yet')
        const result = await live.command(`/permission ${preset}`)
        if (!result.ok) {
          throw new Error(`permission switch failed: ${result.error.code}: ${result.error.message}`)
        }
        if (!result.value.matched) throw new Error('the host offers no /permission command')
        return true
      }

      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        priority: -1,
        locale: NS,
        inject: (sessionId) => ({
          hooks: { permissionCatalog: catalog.store },
          select: preset => submit(sessionId, preset),
          retry: () => { catalog.refresh() },
        }),
      }, PermissionSelectYolo))
    }

    return {
      inject: ['slots', 'sessions', 'locale', 'connection', 'remote'],
      apply(ctx) {
        // 作用域销毁（远端命名空间下线）时复位 active，服务回来后任一键再次命中即重装。
        let active = false
        const start = (scoped) => {
          if (active) return
          active = true
          scoped.effect(() => () => { active = false }, 'dsh-yolo-access: remote scope')
          setup(scoped)
        }
        for (const key of REMOTE_KEYS) ctx.inject([key], start)
      },
      // 供单测读取的纯函数与常量；运行时不参与插件激活。
      internals: {
        NS, SLOT, FULL_ACCESS, AUTO_REVIEW, YOLO, RISKY_PRESETS, glyphs, REMOTE_KEYS,
        zh, en, displayPresetName, displayPermissionPreset, permissionLabel,
        PermissionSelectYolo, PermissionSelectInner, PermissionTextFallback, PermissionSelectBoundary,
        PermissionCatalogDirectory,
      },
    }
  },
})
