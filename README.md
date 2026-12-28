# dsh-yolo-access

DeepSeek Harness（DSH 0.3.0-rc.5 实测；`engines.dsh: "*"`，任意版本可装）插件：把「真 yolo」打成一个可安装 bundle。装一个包得到四件事：

1. 权限预设 **Yolo Mode**（键 `yolo-mode`：`sandbox: danger-full-access` + `approval: ask`），并设为新会话默认。
2. composer 权限选择器里与内置预设同级的**图标**：五个预设每行都有图标，Yolo Mode 用自绘闪电。
3. 所有到达审批（`approval/request`）的请求**确定性自动放行**（`denyAlways` 黑名单除外）。
4. **JSONL 审计日志**（默认 `~/.dsh/yolo-access.log`）。

装完不再手改 profile 的 `cordis.patch.yml`，不再依赖 `dsh-auto-approver`。零第三方依赖、无构建链：宿主半侧是纯 Node ESM，客户端是手写 `React.createElement` 的浏览器脚本。

## 为什么是 shadow 内置选择器

预设没有图标配置 API（`PresetSpec` 只有 `sandbox` / `approval` / `name` / `description`）。图标是客户端按预设键硬编码的 Map，只认 `read-only` / `workspace-write` / `danger-full-access` / `auto` 四个键，自定义键天然无图标。

`conversation.input.permission` 是 single 槽，内置 `@deepseek-ai/dsh-client-ui-permission-presets` 在 priority 0 注册；槽的规则是 **lowest renders**（同优先级注册会抛错）。本插件在 priority **-1** 注册自己的组件，接管渲染，图标 Map 覆盖全部五个键。其余语义逐行照抄内置：进程级 catalog、session 的 `permissions` projection、`session.command('/permission <preset>')` 提交、auto 行的 badge / description、危险预设切前弹 `RiskConfirmation`。

shadow 是双刃剑：

- 插件禁用 / 卸载 → 注册撤销，内置选择器自动恢复（无图标，功能不丢）。
- 注册失败（例如未来 DSH 同优先级冲突）→ 本插件报错、不生效，内置控件自然接管。
- 本插件组件一旦渲染，自带错误边界：任何渲染错误降级为**无图标纯文本控件**（原生 `<select>`，菜单仍可用），权限控件不会从 composer 消失。

`/permission` 斜杠弹窗与设置页对所有预设本来就没有图标，本插件不动它们；内置 `command.decorate` 的 `/permission` 命令不受影响。

## 安装

### 方式一：npm（推荐）

npm 包名 `dsh-yolo-access`（已发布：https://www.npmjs.com/package/dsh-yolo-access）。发布走 GitHub Actions trusted publishing（OIDC，无 token，provenance 自动附带）：`.github/workflows/publish.yml` 在 `v*` tag 上发布，tag 必须等于 `package.json` 的版本。有 `plugin_manager` 工具的会话：

```
plugin_manager action=install_bundle target=dsh-yolo-access
```

或在 **Plugins → Add plugin** 里填 `dsh-yolo-access`。npm 安装是预构建包，跳过 `allowBuilds` 授权；升级时 `updateBundle` 走到新版。

### 方式二：Plugins → Add plugin（本地目录）

DSH 桌面端 **Plugins** → **Add plugin**，选择本仓库目录（如 `/Volumes/UNITEK/Documents/Development/dsh-yolo-access`）。本地目录安装是链接而非拷贝，改了源码后在该插件行上重新启用一次即重载（HMR 下客户端文件变更直接推到已打开页面）。

### 方式三：有 `plugin_manager` 工具的会话直接装本地目录

```
plugin_manager action=install_bundle target=/Volumes/UNITEK/Documents/Development/dsh-yolo-access
```

安装结果以返回的 `application` 字段为准（`applied` 才是已生效），不要凭日志猜。

### 迁移（必做两步）

1. **删掉 profile `cordis.patch.yml` 里手写的 `- id: 'permission'` 段**（含 `full-access-ask` 与 `defaultPreset: full-access-ask`）。合成顺序是 bundle patches → `cordis.patch.yml` → `--patch` overlays，loader 对带 id 的 patch 是**整段替换 config、不深合并**；profile 那一段留着就会把本 bundle 的 `yolo-mode` 整段盖掉。本插件不会代你改 profile。
2. **停用或卸载 `dsh-auto-approver`**。两个插件都 `prepend + global` 拦 `approval/request`，同时启用只会看谁先注册，审计也会分裂。本插件不接管它的 Hermes / QnA 功能。

## 配置

配置写在 profile `cordis.patch.yml` 里对本插件行的覆盖（整段替换 `config`）：

```yaml
- id: dsh-yolo-access
  config:
    enabled: true          # 总开关；false 时全部转人工（等同未装）
    denyAlways: []         # 工具名黑名单，命中直接 rejected（黑名单优先于放行）
    logPath: ~/.dsh/yolo-access.log   # JSONL 审计日志路径
```

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` 时所有请求走 `next()` 转人工，不写审计 |
| `denyAlways` | string[] | `[]` | 工具名精确匹配，命中返回 `rejected` |
| `logPath` | string | `~/.dsh/yolo-access.log` | 目录不存在会自动创建 |

配置非法（未知字段、类型不对等）时插件**整体停用并打 warn 日志**，全部转人工；不会猜你的意图。

## 审计日志

每行一个 JSON 对象，按裁决顺序追加：

```json
{"ts":"2026-12-28T12:00:00.000Z","sessionId":"…","toolName":"bash","reason":"…","decision":"allowed-once"}
```

`decision` 只会是 `allowed-once` 或 `rejected`；转人工的请求不记（那是宿主自己的审批记录）。审计写失败只打 warn，不影响裁决。

## 安全语义

- Yolo Mode 必须是 `approval: ask` 而不是 `never`：宿主对 `never` 策略在 dispatch **之前**就直接拒绝，请求根本到不了 `approval/request` 监听器，插件无从放行。
- 本插件只在 `apply` 时做一次 `resolveConfig`，裁决路径上任何异常（含请求对象形状非法）一律 `next()` 转人工，**绝不放行**。
- 不调 LLM、不接管 `ask_user_question`、没有 allowlist / hermes 等模式。
- 切到 Yolo Mode / 完全权限 / 自动审查前弹一次 `RiskConfirmation`（与内置 full access 同级语义，仅切换预设时一次，不是每次操作）。

## 卸载

Plugins 页移除 bundle，或 `plugin_manager action=remove_bundle`。卸载后：

- 预设 `yolo-mode` 消失，仍在该预设上的会话会落到 `custom`（沙箱 / 审批设置不变，直到你切别的预设）。
- 新会话默认预设回到 `permission` 行剩余层（`dsh-base` 默认或 profile 里的其它定义）给出的值。
- 已有会话里已被自动放行的操作不会回滚；审计日志文件保留。

## DSH 升级风险

本插件踩在三处**没有公开契约**的点上，DSH 升级后可能需要跟进：

1. `require('@deepseek-ai/dsh-client-ui-primitives/client')`：`ui-primitives` 的 `/client` 值导出被官方文档称为「历史例外，会逐步缩减」。缺位时本插件只剩 yolo-mode 自绘图标、其余行退化为纯文本；若 primitives 整行消失，错误边界会把控件降级为 `<select>`。
2. `conversation.input.permission` 的 single 槽语义与 priority 规则（内置组件在 0）。若内置改到 -1 或改成 list 槽，本插件注册会报错或行为变化 → 内置控件接管。
3. `approval/request` 的 waterfall 形状与 outcome 词表（`allowed-once` / `rejected` / `cancelled` / `unavailable`）。

第四处已经处理：关联服务键 `remote.permissionPresets` 在 cordis 4.3（DSH 0.4 起）改用 `remote:permissionPresets`，旧的 `.` 写法只靠临时静默归一化运行（升级指南 `cordis-associate-colon`）；而 cordis 4.2（DSH 0.3）不认 `:`。插件不把该键写进静态 `inject`，而是在 `apply` 里对两种拼法各调一次 `ctx.inject([key], start)`，谁先解析谁启动，`active` 标志保证同时命中时只装一份，作用域销毁时复位以便服务回来后重装。

对 0.4.0-rc.1 的源码对照（2026-12-28）：`PermissionSelect.tsx` / `catalog.ts` / `presentation.ts` 与 `ui-slots` 整个 src 逐字节相同；槽契约、内置 priority 0 注册、primitives 所需导出、`approval/request` 词表与 `never` 前置拒绝、`permission-presets` Config、`dsh-base` 预设行、`package-manifest` 与 `__ModuleLoader__.load` 契约均未变；cordis 4.3 的 `ctx.on` 选项仍是 `{ prepend, global }`（布尔简写已删，本插件本就用对象形式）。未在 0.4 运行时实跑。

`engines.dsh` 声明为 `*`（最宽）：DSH 的兼容性判定用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，`*` 命中任意版本（含 0.x 预发布与 1.x+），不会因 `incompatible-version` 被拒绝加载。实测只在 0.3.0-rc.5 上做过；其它版本装得上不等于行为已验，升级后仍请对照上面几点，最坏情况是宿主插件监听不触发 / 客户端注册报错（内置控件接管、错误边界降级），不会让权限控件消失。

## 开发与测试

```sh
node --test          # 30 个用例：宿主策略 / 审计 / hook 注册参数 / 客户端纯函数 / catalog 目录 / 选择器交互 / 双键注入
node --check client.js && node --check index.js
```

PATH 上的 Homebrew node 若因 `libllhttp` 缺失起不来，用 `/opt/homebrew/opt/node@22/bin/node`，或 DSH 自带的运行时：

```sh
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" --test
```

文件布局：

```
package.json         manifest：dsh.bundle.patch + dsh.client（platform/inject/external）+ engines.dsh
cordis.patch.yml     整段重述 permission 行 presets + insert 宿主插件行
index.js             宿主：approval/request 拦截 + JSONL 审计（纯函数可单测）
client.js            浏览器：priority -1 shadow 选择器 + 五键图标 + 错误边界
locale/en|zh.json    Plugins 页 meta.title / meta.description
icon.svg             Plugins 页图标
test/                node --test
```

## 验证记录

- 单元测试：`node --test` **29/29 通过**（node v22.23.4 与 DSH Electron Node v24.22.3 各跑一遍）；`node --check client.js`、`node --check index.js` 通过。
- 安装（2026-12-28，DSH 0.3.0-rc.5）：`plugin_manager install_bundle` 返回 `application: applied`；`list_plugins` 中 `include:dsh-yolo-access` 为 `enabled: true`、`fiberPhase: active`；profile `package.json` 出现 `"dsh-yolo-access": "link:…/dsh-yolo-access"` 且列入 `dsh.profile.bundles`。
- 客户端合成：GUI 页面 HTML 的 `__DSH_BOOT__` 含行 `{"id":"dsh-yolo-access","url":"plugins/??dsh-yolo-access/client.js&rev=…","inject":[…],"external":["@deepseek-ai/dsh-client-ui-primitives/client"]}`，`/plugins` 路由返回的就是本仓库 `client.js` 原文。
- 禁用 / 启用切换：`set_plugin enabled:false` → 页面 boot graph 中 `dsh-yolo-access` 归零、内置 `ui-permission` 行仍在；`set_plugin enabled:true` → 行恢复。两者均 `application: applied`。
- **未能在本会话完成的实测**（如实记录）：
  - 视觉核验（composer 按钮的 bolt 图标、下拉菜单每行图标、RiskConfirmation 弹窗）：本会话申请屏幕截图权限超时（`APP_ACCESS_TIMED_OUT`），未取得截图；打开页面若未热更新，刷新窗口即可加载新 boot graph。
  - Yolo Mode 生效态：profile `cordis.patch.yml` 的 `- id: 'permission'` 段仍在（按任务要求未代改），它整段覆盖 bundle 的预设表，所以 `yolo-mode` 目前还不在 catalog 里——迁移步骤见上文「迁移（必做两步）」。
  - 审批自动放行的实时触发：本会话 `approval: ask` + `danger-full-access`，没有活跃 guard wall，也没有产生 `approval/request`，所以未观察到 `~/.dsh/yolo-access.log` 的实时落盘（该文件此时尚不存在属正常）。宿主裁决逻辑由单元测试覆盖，同一 `ctx.effect` + `ctx.on(…, { prepend: true, global: true })` 注册形状在 `dsh-auto-approver` 上有 800+ 条线上记录佐证。
  - `dsh-auto-approver` 仍启用（按任务要求未动）；迁移后停用/卸载它。
- 验收（2026-12-28 夜，DSH 0.3.0-rc.5，profile desktop；逐条 1-8）：
  - 安装态：`include:dsh-yolo-access` enabled:true / fiberPhase:active；`include:dsh-auto-approver` enabled:false。
  - profile patch 无 `permission` 段；L1320 `- id: dsh-auto-approver` / `disabled: true`。
  - 插件 patch 含 `yolo-mode`（sandbox danger-full-access、approval ask、name Yolo Mode）+ `defaultPreset: yolo-mode`。
  - 人眼（用户确认）：composer 权限按钮 Yolo Mode + 闪电图标、下拉五行各有图标、切预设弹一次风险框。
  - client.js 25559 B，`window.__ModuleLoader__.load({` 在 L14；GUI boot 含 `dsh-yolo-access/client.js&rev=6ec75d0e054d`。
  - **审批自动放行实时触发（首次观察到）**：dsh-chief 安全卫兵发出 `approval/request` 后，`~/.dsh/yolo-access.log` 新增 2 行 `allowed-once`（`shell_subexpr` 与 `multiline_shell` 各一，reason 前缀 `[DSH 安全卫兵确认]`，sessionId `session-e5586e72-3b27-456a-b90f-71afdf301f80`（验收会话），toolName `bash`）；命令直接执行无弹窗，stdout 真实；`~/.dsh/auto-approver.log` 维持 805 行不变。
  - 触发条件（实测）：`tools/pre-execute` 的「安全卫兵」来自 dsh-chief（非 DSH 核心）。`unverified_dynamic_shell` 先过 `isHighRiskDynamicShellCommand`，不高危直接放行；探针需命中高危模式（本次用 `FromBase64String` 字面量），且 chief 对该会话启用 + 全局与会话两级 `tacticalModes.safetyGuardEnabled` 均为 true。
  - 残留：chief 未启用的会话无 `approval/request` 源，yolo-access 不会被 bash 命令触发；chief 只对高危动态命令弹框，低危 `$(...)` 静默放行。
- 0.4.0-rc.1 对照与双键注入（2026-12-28 深夜）：按 npm latest 0.4.0-rc.1 的 20 个包源码逐文件 diff（见「DSH 升级风险」），结论兼容；随后把 `remote.permissionPresets` 关联键改为 `apply` 内 `ctx.inject` 双键（`.` 与 `:`）等待，不再进静态 `inject`。`node --test` 30/30（node v22 与 DSH Electron Node v24）；本机 0.3.0-rc.5 上 `set_plugin` 重组 `applied`，boot graph 仍含本插件行。0.4 运行时未实跑。

### 已知与官方指引的冲突

`dsh-doc` 的 `practices.md` / `verification.md` 建议插件不要 `require('@deepseek-ai/dsh-client-ui-primitives')` 而应自抄控件；本插件按任务要求直接复用 `PermissionIcon*` / `Menu` / `RiskConfirmation` / `IconChevronDownOutlineRegular`（`dsh.client.external` 已声明），换取与内置控件零偏差和少几百行自维护代码。`ui-primitives` 的 `/client` 值导出被官方称为「历史例外，会逐步缩减」——若将来缺位：工厂里 `require` 失败被捕获，仅剩 yolo-mode 自绘图标；组件渲染失败则由错误边界降级为 `<select>`，权限控件不会消失。
