# dsh-yolo-access

DeepSeek Harness（DSH 0.3.0-rc.5 实测；`engines.dsh: "*"`，任意版本可装）插件：把「真 yolo」打成一个可安装 bundle。装一个包得到四件事：

1. 权限预设 **Yolo Mode**（键 `yolo-mode`：`sandbox: danger-full-access` + `approval: ask`）。profile 没有自己的 `permission` 段时，插件的 bundle patch 还会把它设为新会话默认；profile 手写了 `permission` 段时仍保证 Yolo Mode 出现在选择器里（规则见下文「profile 覆盖 permission 时」）。
2. composer 权限选择器里与内置预设同级的**图标**：五个预设每行都有图标，Yolo Mode 用自绘闪电。
3. 所有到达审批（`approval/request`）的请求**确定性自动放行**（`denyAlways` 黑名单除外）。
4. **JSONL 审计日志**（默认 `~/.dsh/yolo-access.log`）。

## 安装

### 方式一：dshmarket（推荐）

在 DSH **Plugins → Market** 搜索 `dsh-yolo-access`，点安装。也可在 **Plugins → Add plugin** 里填包名 `dsh-yolo-access`。

npm 包名同为 `dsh-yolo-access`（https://www.npmjs.com/package/dsh-yolo-access）。发布走 GitHub Actions trusted publishing（OIDC，无 token，provenance 自动附带）：`.github/workflows/publish.yml` 在 `v*` tag 上发布。

### 方式二：plugin_manager 安装

在 DSH 会话里调用：

```
plugin_manager action=install_bundle target=dsh-yolo-access
```

安装结果以返回的 `application` 字段为准（`applied` 才是已生效），不要凭日志猜。npm 安装是预构建包，跳过 `allowBuilds` 授权；升级走 `updateBundle`。

### 方式三：本地目录（开发调试）

DSH 桌面端 **Plugins → Add plugin**，选择本仓库目录（如 `<path-to>/dsh-yolo-access`）。本地目录安装是链接而非拷贝，改了源码后在该插件行上重新启用一次即重载（HMR 下客户端文件变更直接推到已打开页面）。

也可在会话里调用：

```
plugin_manager action=install_bundle target=<path-to>/dsh-yolo-access
```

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

## profile 覆盖 permission 时

DSH 的 patch 合成顺序是 `bundle patches → profile cordis.patch.yml → --patch`；带 `id` 的 patch **整段替换**目标行的 `config`，不深合并。因此只要 profile 的 `cordis.patch.yml` 里手写了 `- id: permission`，它就会把插件 bundle patch 里的 `permission` 配置整段盖掉（包括 `yolo-mode` 与 `defaultPreset`）。不需要为了装本插件删掉或改写 profile 的 `permission` 段：

- 宿主插件在 `permissionPresets` 服务可用后，把 `yolo-mode`（`danger-full-access` + `ask`，名称 `Yolo Mode`）补进运行中的预设表；profile 自己的其它 preset（包括自定义项）和 `defaultPreset` 不动。
- 选中 `yolo-mode` 仍走 DSH 的原生切换路径（`/permission yolo-mode` 或选择器），写入 `danger-full-access` + `ask`；随后到达 `approval/request` 的请求由本插件自动放行并写审计。
- 若 profile 自己也定义了名为 `yolo-mode` 的 preset（键冲突），插件启用期间按上方的规范定义覆盖并打 warn；停用/卸载时恢复 profile 的原定义。其它键名的自定义 preset 永不改写。
- `enabled: false`（或配置非法被停用）时不补入 `yolo-mode`；此时等同未装，profile 的权限配置原样生效。
- `permissionPresets` 服务若没有可直接改写的 `presets` 表（未来 DSH 改了内部形状），插件不会让审批失去 fail-safe：它保留 `approval/request` 拦截逻辑、打一条明确 warn「无法在 profile 覆盖 permission 时注入 yolo-mode」，此时需要删掉 profile 的 `permission` 段或等插件适配。

**defaultPreset 规则**：

| profile 是否有自己的 `- id: permission` | 新会话默认 |
|---|---|
| 没有 | 插件的 bundle patch 生效，`defaultPreset: yolo-mode`（即默认 Yolo Mode） |
| 有，且显式写了 `defaultPreset`（如 `danger-full-access` 或自定义预设） | **尊重 profile 的值**，插件不改写、不接管；Yolo Mode 只是额外可选，用户手动选中后生效 |
| 有，但没写 `defaultPreset` | 由 DSH 按默认 sandbox/approval 推导（与未装本插件时一致）；插件不改写 |

**页面刷新/热更新**：补入或移除 preset 后，宿主会发出 `permission-presets/catalog-changed`；本插件自己的客户端与 DSH 内置权限选择器都订阅了该事件，会重新拉取进程级 catalog（已打开的页面通常无需手动刷新）。DSH 自身在热重载 `permission` 配置时不会发这个事件，若页面停在旧 catalog，整页刷新一次即可；本插件在服务重建后会重新补入 `yolo-mode` 并再发一次该事件。事件转发不可用或页面断线期间错过后，同样以整页刷新兜底。

**为什么不直接用公开 API**：DSH 0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-rc.2 的 `PermissionPresetService` 没有公开的「运行期新增配置预设」扩展点，官方 README 写明配置预设表在插件生命周期内固定；唯一的实时贡献是固定名 `auto` 的 `registerAuto()`，它只能加 `auto`、只限当前会话、不能成为默认值，也不显示为 `Yolo Mode`。要让插件完全不依赖服务内部形状，需要 DSH 增加例如 `permissionPresets.registerPreset()` 之类的公开 contribution API，或让 loader 对 `permission` 的 `presets` 提供「按 key 合并/插件层可追加」语义。本插件当前用「服务可用后写 `presets` 表 + 发 `catalog-changed`」实现最小可行方案。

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

- 插件运行时补入的 `yolo-mode` 会被移除（若 profile 原本自定义了同名 preset，则恢复其原定义）；仍在该预设上的会话会落到 `custom`（沙箱 / 审批设置不变，直到你切别的预设）。
- 新会话默认预设回到 `permission` 行剩余层（`dsh-base` 默认或 profile 里的其它定义）给出的值。
- 已有会话里已被自动放行的操作不会回滚；审计日志文件保留。

## DSH 升级风险

本插件踩在四处**没有公开契约**的点上，DSH 升级后可能需要跟进：

1. `require('@deepseek-ai/dsh-client-ui-primitives/client')`：`ui-primitives` 的 `/client` 值导出被官方文档称为「历史例外，会逐步缩减」。缺位时本插件只剩 yolo-mode 自绘图标、其余行退化为纯文本（`<select>`，仍能切预设）。
2. `conversation.input.permission` 的 single 槽语义与 priority 规则（内置组件在 0）。若内置改到 -1 或改成 list 槽，本插件注册会报错或行为变化 → 内置控件接管。
3. `approval/request` 的 waterfall 形状与 outcome 词表（`allowed-once` / `rejected` / `cancelled` / `unavailable`）。
4. `PermissionPresetService` 的实例字段 `presets` 与私有方法 `emitCatalogChanged()`（以及 `permission-presets/catalog-changed` 事件转发）：运行期补入 `yolo-mode` 依赖它。0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-rc.2 的源码里 `presets` 是构造时赋值的普通对象、`catalog()` 每次从 `Object.keys(this.presets)` 推导，所以能补入；若未来 DSH 把它改成真正私有/冻结或改走公开 contribution API，这里会打 warn 并在服务不可写时退回静态配置，需要随之改接公开 API。

客户端关联服务键也已处理：关联服务键 `remote.permissionPresets` 在 cordis 4.3（DSH 0.4 起）改用 `remote:permissionPresets`，旧的 `.` 写法只靠临时静默归一化运行（升级指南 `cordis-associate-colon`）；而 cordis 4.2.6（0.3.0-rc.5 实际运行版）又不认 `:` 分隔。客户端现在在 `apply` 内用 try/catch **双键同时注入**，DSH 0.4 前后都能拿到 `presets.catalog`；一旦确认 rc.5 全面退场，可删掉 colon 分支。

对 0.4.0-rc.1 的源码对照（2026-12-28）：`PermissionSelect.tsx` / `catalog.ts` / `presentation.ts` 与 `ui-slots` 整个 src 逐字节相同；槽契约、内置 priority 0 注册、primitives 所需导出、`approval/request` 词表与 dispatch 时序均未变。兼容性依赖保持 `*`，等未来版本再实测再收紧。

`engines.dsh` 声明为 `*`（最宽）：DSH 的兼容性判定用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，`*` 命中任意版本（含 0.x 预发布与 1.x+），不会因 `incompatible-version` 被拒绝安装；真正的代价是 DSH 日后改契约时本插件不会被自动拦下（上面的错误边界 / try-catch 是运行时兜底）。

## 开发与测试

```sh
node --test          # 36 个用例：宿主策略 / 审计 / hook 注册参数 / profile 覆盖 permission 时补入 yolo-mode 与切换放行 / 客户端纯函数 / catalog 目录 / 选择器交互 / 双键注入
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
index.js             宿主：approval/request 拦截 + JSONL 审计 + 运行期补入 yolo-mode（纯函数可单测）
client.js            浏览器：priority -1 shadow 选择器 + 五键图标 + 错误边界
locale/en|zh.json    Plugins 页 meta.title / meta.description
icon.svg             Plugins 页图标
test/                node --test
```
