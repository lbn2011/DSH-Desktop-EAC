# DSH Qt/C++ 内部 Profile 实现计划

## 执行摘要

**目标**: 在 DSH 内部创建一个 Qt/C++ profile (`dsh-qt-app`),替代 Tauri/Rust 的 WebUI 壳,保持完整的插件兼容性。

**架构**: 路线 A (完全独立) —— Qt 窗口 + Node.js 引擎在同一进程,通过 N-API 桥接和 10ms libuv 计时器整合事件循环。

**交付物**:
- `dsh-qt-app` Cordis 插件 (包含 QML UI + 插件适配层)
- `dsh-qt-napi` 独立仓库 (Markdown 渲染器 + 代码高亮器)
- `dsh-qt-sdk` 新包 (Qt 插件作者工具包)
- 完整的 TypeScript 类型定义和集成文档

---

## 1. WebUI 功能分解 (基于官方包分析)

### 1.1 核心功能模块 (必须实现)

| 功能模块 | 官方包 | 复杂度 | 文件数 | 关键特性 |
|---------|------|------|------|--------|
| **聊天界面** | ui-chat, ui-conversation | 🔴 Complex | ~25 | 消息流渲染、输入框、工具调用卡片、Markdown + 代码块高亮 |
| **会话管理** | ui-session, ui-session-status | 🟡 Medium | ~15 | CRU 操作、会话切换、导出 |
| **设置面板** | ui-settings-* (8 包) | 🟡 Medium | ~40 | LLM 选择、系统 prompt、账户、模型参数、Shell、Web 搜索 |
| **侧边栏系统** | ui-sidebar, ui-sidebar-* (6 包) | 🔴 Complex | ~35 | 文件浏览、终端、文档预览、插件面板、动态切换 |
| **布局引擎** | ui-layout, ui-dockkit | 🔴 Complex | ~20 | Dock 式标签页、可拖拽、分割线、持久化 |
| **主题系统** | ui-theme | 🟢 Simple | ~8 | 深色/浅色、字体大小、颜色方案 |
| **插件管理** | ui-plugin-manager, ui-plugin-market | 🟡 Medium | ~20 | 浏览、安装、启用/禁用、更新检查 |
| **命令面板** | ui-commands | 🟡 Medium | ~10 | 快捷键、搜索、执行 |

**优先级排序**:
1. 聊天界面 + 会话管理 (MVP 必须)
2. 设置面板 + 主题系统 (阶段 2)
3. 侧边栏 + 插件管理 (阶段 3)
4. 命令面板 + 高级特性 (阶段 4)

### 1.2 插件集成点（从官方源码 `packages/client/ui-*` 提取的真实 slot 名）

```
root, main
conversation.chat.flow / .view / .tool / .turnTail / .context / .commandview / .message.image
conversation.input.composer / .overlay / .trigger / .trigger.source / .input.*
conversation.session.header
sidebar.left.panel, sidebar.panel.icon, sidebar.panel.trailing, sidebar.right.pane.tab
settings.general / .general.item / .models / .models.item / .account / .plugins
session.panel.section, contextMenu.*, plan.*, workspace.picker
deliverables.file.actions, deliverables.review.file.actions
```

**关键：插件适配策略（方案 D + B）**

官方 WebUI 的插件分两类：

| 类型 | 返回值 | Qt 适配方案 |
|------|--------|----------|
| **Host plugins** | 工具函数 (Tool 定义) | ✅ 100% 兼容，直接加载 |
| **Browser plugins** (简单) | React 组件 (< 50 行) | 🔄 自动转换 React → QML (方案 B) |
| **Browser plugins** (复杂) | React 组件 + hooks + state | 🌐 嵌入 QWebEngineView (方案 D) |

**自动转换逻辑** (React → QML):
- 扫描 JSX: `<Button>`, `<Input>`, `<Select>`, `<Dialog>` 等基础组件
- 转换到对应 QML: `Button`, `TextField`, `ComboBox`, `Dialog`
- 检测复杂性：hooks 数量、外部依赖、CSS-in-JS → 若 ≥ 阈值，标记为"复杂"
- 复杂插件自动启用 QWebEngineView 嵌入

**兼容性注意**：
- Host plugins: 完全兼容，任何第三方 tool 插件都能工作
- 简单 React 插件: ~60% 覆盖率 (button, form, text, list, dialog)
- 复杂 React 插件: 100% 覆盖率 (通过 WebView)，但内存成本

### 1.3 官方包清单 (50+ 包的分类)

**UI 基础** (5): ui-primitives, ui-theme, ui-layout, ui-dockkit, ui-slots, ui-renderer

**对话与消息** (8): ui-conversation, ui-chat, ui-message-feedback, ui-action-cards, ui-attachment, ui-approval, ui-deliverables, ui-trajectory

**工作区** (10): ui-workspace, ui-sidebar, ui-sidebar-files, ui-sidebar-terminal, ui-sidebar-documentpreview, ui-sidebar-browser, ui-sidebar-right, ui-session, ui-session-panel, ui-session-status

**设置** (12): ui-settings, ui-settings-general, ui-settings-account, ui-settings-models, ui-settings-agent-loop, ui-settings-subagent, ui-settings-web-search, ui-settings-shell, ui-entry-customization, ui-shortcuts, ui-skill, ui-reference

**插件与扩展** (8): ui-plugin-manager, ui-plugin-market, ui-plugin-recommendations, ui-subagent, ui-agent-preset, ui-agent-team, ui-commands, ui-context-menu

**其他** (10): ui-brand-official, ui-account-notifications, ui-creation-recommendations, ui-directory-picker-native, ui-directory-picker-browse, ui-file-actions, ui-file-drag, ui-goal, ui-jobs, ui-workflow-run, ui-open-in-app, ui-input-trigger, ui-permission-presets, ui-model-selection, ui-connector-account, ui-secret-mask, ui-plan, ui-user-questions

---

## 2. Cordis 接口设计 (dsh-qt-app)

### 2.1 新增 Context 服务

```typescript
// cordis.d.ts 扩展
declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Qt 渲染器服务 (Qt profile 专用)
     * - Markdown 渲染 (cmark N-API)
     * - 代码高亮 (Shiki 或 N-API)
     * - 对话框生命周期
     */
    qtRenderer: {
      renderMarkdown(text: string, options?: MarkdownOptions): Promise<string>
      highlightCode(code: string, language: string): Promise<string>
      showDialog(id: string, options: DialogOptions): Promise<DialogResult>
      registerView(id: string, qmlPath: string): void
    }
    
    // 现有 WebUI 兼容接口
    slots: SlotRegistry  // 100% 兼容
    uiRenderer?: UiRendererService  // 兼容层 (返回 null)
  }
}

interface MarkdownOptions {
  enableTables?: boolean
  enableMermaid?: boolean
  enableLatex?: boolean
  codeHighlight?: 'cmark' | 'shiki'
}

interface DialogOptions {
  title: string
  message?: string
  buttons: Array<{ label: string; id: string; default?: boolean }>
  icon?: 'info' | 'warning' | 'error' | 'question'
}

type DialogResult = { button: string; value?: unknown }
```

### 2.2 dsh-qt-app 目录结构

```
packages/dsh-qt-app/
├── src/
│   ├── index.ts                              # Cordis apply 入口
│   ├── constants.ts                          # 常量定义
│   ├── types.ts                              # TypeScript 类型扩展
│   │
│   ├── renderer/                             # 渲染引擎
│   │   ├── markdown.ts                       # Markdown 渲染 (N-API 调用)
│   │   ├── highlighter.ts                    # 代码高亮 (N-API 调用)
│   │   ├── dialog-manager.ts                 # 对话框生命周期
│   │   └── slot-adapter.ts                   # SlotRegistry 适配层 (DOM 检测)
│   │
│   ├── qt-bridge/                            # N-API 桥接
│   │   ├── napi-loader.ts                    # 加载 qt-bridge.node
│   │   ├── napi-calls.ts                     # N-API 调用包装 (try-catch)
│   │   └── errors.ts                         # 错误处理
│   │
│   ├── event-loop/                           # 事件循环整合
│   │   ├── libuv-timer.ts                    # 10ms 计时器
│   │   ├── message-queue.ts                  # 消息队列 (QML → Node)
│   │   └── sync.ts                           # 同步工具
│   │
│   ├── ui-integration/                       # UI 集成
│   │   ├── chat-proxy.ts                     # 聊天视图代理
│   │   ├── session-proxy.ts                  # 会话代理
│   │   ├── plugin-detector.ts                # DOM-dependent 检测
│   │   └── webview-fallback.ts               # QWebEngineView 回退
│   │
│   ├── qml/                                  # QML 源文件
│   │   ├── MainWindow.qml                    # 主窗口
│   │   ├── ChatView.qml                      # 聊天视图
│   │   ├── MessageList.qml                   # 虚拟化消息列表
│   │   ├── MessageItem.qml                   # 单条消息
│   │   ├── SessionPanel.qml                  # 会话面板
│   │   ├── SettingsPanel.qml                 # 设置面板
│   │   ├── PluginSidebar.qml                 # 插件侧边栏
│   │   ├── MainLayout.qml                    # 主布局 (Dock)
│   │   ├── DialogStack.qml                   # 对话框栈
│   │   └── Theme.qml                         # 主题定义
│   │
│   └── plugin-kit/                           # 插件工具包
│       ├── components.ts                     # Qt 组件构造函数
│       ├── dialog-builder.ts                 # 对话框 DSL
│       ├── slot-contribution.ts              # 插件槽定义
│       └── compatibility.ts                  # 兼容性工具

├── cordis.patch.yml                          # DSH 加载补丁
├── package.json
├── tsconfig.json
├── CMakeLists.txt (或 binding.gyp 参考)
└── README.md
```

### 2.3 Cordis apply 伪代码

```typescript
export function apply(ctx: Context): void {
  // 1. 加载 N-API 桥接
  const napi = loadNapiModule()
  
  // 2. 注册 Qt 渲染服务
  ctx.effect(function* () {
    const renderer = new QtRenderer(napi)
    yield ctx.reflect.provide('qtRenderer', renderer)
  })
  
  // 3. 适配插件槽系统 (100% 兼容)
  // slots 已由 web-app 或其他插件注册
  // dsh-qt-app 只需监听 slots/* 变化并更新 QML
  ctx.on('slots/changed', (key) => {
    updateQmlSlotView(key)
  })
  
  // 4. 事件循环整合 (10ms 计时器)
  ctx.effect(function* () {
    const eventLoop = new EventLoopBridge()
    eventLoop.start()
    yield () => eventLoop.stop()
  })
  
  // 5. 插件检测与回退
  ctx.on('plugin/load', (plugin) => {
    if (isDomDependent(plugin)) {
      warnAndEnableWebViewFallback(plugin)
    }
  })
}
```

---

## 3. SDK 设计 (dsh-qt-sdk)

### 3.1 新包: @deepseek-ai/dsh-qt-sdk

```typescript
/**
 * Qt 插件作者工具包
 * 零运行时依赖 (同 dsh-go/plugin-kit)
 * 供开发者编写 Qt/C++ 兼容的 host plugins
 */

// 1. Qt 组件构造函数
export function qtButton(label: string, options?: ButtonOptions): QtComponent
export function qtInput(placeholder: string, onChange?: (text: string) => void): QtComponent
export function qtMarkdown(text: string, options?: MarkdownOptions): QtComponent
export function qtCodeBlock(code: string, language?: string, options?: CodeBlockOptions): QtComponent
export function qtDialog(builder: (b: QtDialogBuilder) => void): QtComponent
export function qtTable(data: any[], columns: ColumnDef[]): QtComponent
export function qtChart(data: ChartData, options?: ChartOptions): QtComponent

// 2. Qt 对话框 DSL
export class QtDialogBuilder {
  title(text: string): this
  message(text: string): this
  icon(icon: 'info' | 'warning' | 'error' | 'question'): this
  buttons(buttons: Array<{ label: string; id: string; default?: boolean }>): this
  defaultButton(id: string): this
  show(): Promise<{ button: string; value?: unknown }>
}

// 3. 插件定义接口
export interface QtToolDefinition extends BaseToolDefinition {
  /**
   * Qt 专用: 自定义结果渲染 (而非 React slots)
   */
  renderResult?(result: any): QtComponent
  
  /**
   * Qt 专用: 是否需要 Markdown 渲染
   */
  resultMarkdown?: boolean
}

export interface QtSlotContribution {
  surface: 'conversation.*' | 'settings.*' | 'sidebar.*' | 'tool-*'
  id: string
  label?: string
  icon?: string
  /**
   * Qt 组件构造函数
   */
  render(props: SlotProps): QtComponent
}

// 4. Markdown 选项
export interface MarkdownOptions {
  enableTables?: boolean
  enableMermaid?: boolean    // 流程图
  enableLatex?: boolean      // 数学公式
  codeHighlight?: 'cmark' | 'shiki'
  lineNumbers?: boolean
  theme?: 'light' | 'dark'
}

// 5. 代码块选项
export interface CodeBlockOptions extends MarkdownOptions {
  copyButton?: boolean
  expandable?: boolean
  maxLines?: number
}

// 6. 兼容性检查
export function checkQtCompatibility(plugin: any): {
  compatible: boolean
  issues: string[]
}

export function adaptFromWebPlugin(webPlugin: any): QtToolDefinition | null
```

### 3.2 使用示例

```typescript
// my-qt-plugin.ts
import { qtButton, qtMarkdown, QtDialogBuilder, QtSlotContribution } from '@deepseek-ai/dsh-qt-sdk'
import { Context, defineTool } from '@deepseek-ai/cordis'

export function apply(ctx: Context) {
  // Host plugin: 工具注册
  ctx.tools.register(defineTool({
    name: 'my_qt_tool',
    description: 'A Qt-aware tool',
    input: { prompt: 'string' },
    async resolve(input) {
      // 调用 LLM
      const result = await ctx.llm.chat([{ role: 'user', content: input.prompt }])
      return result.message.content
    },
  }))
  
  // Qt 结果渲染
  ctx.on('tool/result', (call) => {
    if (call.tool === 'my_qt_tool') {
      const component = qtMarkdown(call.result, {
        enableMermaid: true,
        codeHighlight: 'shiki'
      })
      ctx.qtRenderer.showDialog('tool-result', {
        title: 'Tool Result',
        buttons: [{ label: 'Close', id: 'close' }]
      })
    }
  })
  
  // 插件槽贡献
  const slot: QtSlotContribution = {
    surface: 'conversation.message-actions',
    id: 'my-plugin-action',
    label: 'Ask My Tool',
    icon: 'star',
    render(props) {
      return qtButton('Ask My Tool', async () => {
        const dialog = new QtDialogBuilder()
          .title('Input')
          .message('What do you want to ask?')
          .buttons([
            { label: 'Ask', id: 'ask', default: true },
            { label: 'Cancel', id: 'cancel' }
          ])
        
        const result = await dialog.show()
        if (result.button === 'ask') {
          // 触发工具
          ctx.tools.invoke('my_qt_tool', { prompt: result.value })
        }
      })
    }
  }
  
  ctx.slots.register(slot)
}
```

---

## 4. N-API 模块 (dsh-qt-napi - 单独仓库)

### 4.1 仓库结构

```
dsh-qt-napi/
├── src/
│   ├── qt-bridge.cc                 # N-API 主桥接
│   ├── markdown-renderer.cc         # cmark 集成
│   ├── code-highlighter.cc          # 高亮器 (Shiki subprocess 或 regex)
│   ├── dialog-bridge.cc             # 对话框管理
│   └── common.h                     # 公共工具
│
├── binding.gyp                      # Node GYP 构建脚本
├── prebuild/                        # 预编译二进制
│   ├── win32-x64/win_binary.node
│   ├── darwin-arm64/mac_binary.node
│   ├── darwin-x64/mac_binary.node
│   └── linux-x64/linux_binary.node
│
├── package.json                     # npm 发布配置
├── CMakeLists.txt                   # 可选: CMake 支持
├── tests/
│   └── addon.test.js                # N-API 绑定测试
│
└── README.md
```

### 4.2 N-API 接口 (C++)

```cpp
// src/qt-bridge.cc
#include <node_api.h>
#include <string>
#include <vector>
#include "markdown-renderer.h"
#include "code-highlighter.h"

namespace qt_bridge {

// renderMarkdown(text: string, options?: object) -> Promise<string>
napi_value renderMarkdown(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  
  char text[4096];
  size_t text_len;
  napi_get_value_string_utf8(env, argv[0], text, 4096, &text_len);
  
  // 调用 cmark
  std::string markdown(text, text_len);
  std::string html = MarkdownRenderer::render(markdown);
  
  napi_value result;
  napi_create_string_utf8(env, html.c_str(), html.length(), &result);
  return result;
}

// highlightCode(code: string, language: string) -> Promise<string>
napi_value highlightCode(napi_env env, napi_callback_info info) {
  // 类似实现
  // 调用外部 Shiki subprocess 或使用 regex 高亮
}

// 模块初始化
napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    { "renderMarkdown", nullptr, renderMarkdown, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "highlightCode", nullptr, highlightCode, nullptr, nullptr, nullptr, napi_default, nullptr },
  };
  
  napi_define_properties(env, exports, 2, desc);
  return exports;
}

NAPI_MODULE(qt_bridge, Init)

} // namespace qt_bridge
```

### 4.3 预编译与分发

使用 `prebuild` npm 包:

```bash
# 本地编译 + 生成预编译二进制
npm run prebuild -- --all

# 或使用 CI (GitHub Actions)
# workflows/release.yml
# - 在 Windows, macOS, Linux 上编译
# - 上传到 GitHub releases
# - npm publish 时自动下载对应平台的二进制
```

---

## 5. 实现阶段 (修订)

### 阶段 1: MVP (3–5 天)
**目标**: 核心聊天 + 会话管理 + 基本工具支持

- [ ] 创建 `packages/dsh-qt-app` 目录结构
- [ ] 实现 Cordis apply 和 Context 扩展
- [ ] N-API 加载器骨架 (qt-bridge.node)
- [ ] QML 基础布局 (主窗口、聊天区、会话列表)
- [ ] 消息渲染 (基础 Markdown, 代码块通过 WebView)
- [ ] 会话 CRUD (create, read, update, delete)
- [ ] 验证: host plugins 能否加载和执行

**交付物**: 功能性 Qt UI, 能运行基本聊天任务

### 阶段 2: 核心 UI (5–7 天)
**目标**: 完整的设置面板、主题切换、cmark Markdown 渲染

- [ ] 设置面板 (LLM、系统 prompt、主题、字体)
- [ ] 主题系统 (深色/浅色、字体大小调整)
- [ ] cmark Markdown 渲染 (N-API 集成)
- [ ] Shiki 代码高亮 (subprocess 或 regex)
- [ ] 消息虚拟化 (10ms 计时器, 只渲染可见行)
- [ ] 命令面板

**交付物**: 功能完整的 UI, 接近 WebUI 视觉

### 阶段 3: 插件与工具 (7–10 天)
**目标**: 完整的插件支持、侧边栏、工具渲染

- [ ] 插件侧边栏 (文件浏览、终端、文档预览)
- [ ] 工具渲染 (工具卡片、确认对话)
- [ ] 插件管理 (浏览、安装、启用/禁用)
- [ ] DOM-dependent 插件检测 + WebView 回退
- [ ] 槽系统适配 (conversation.*, settings.*, etc)
- [ ] 测试: 加载 5–10 个真实 DSH 插件

**交付物**: 插件完全可用，兼容性验证通过

### 阶段 4: 优化与发布 (5–7 天)
**目标**: 性能优化、内存控制、稳定性

- [ ] 内存优化 (目标 <150MB, 进一步虚拟化)
- [ ] 崩溃恢复机制
- [ ] 错误边界与日志
- [ ] CI/CD (Windows/Linux/macOS 预编译)
- [ ] 文档 + SDK 示例
- [ ] 发布准备 (版本号、CHANGELOG)

**交付物**: 生产就绪的 Qt profile

---

## 6. 文件清单 (新增文件)

### 新增 TypeScript 源文件 (~60 个)

```
packages/dsh-qt-app/src/
├── index.ts (200 行)
├── types.ts (150 行)
├── constants.ts (100 行)
├── renderer/ (1200 行)
│   ├── markdown.ts (300 行)
│   ├── highlighter.ts (250 行)
│   ├── dialog-manager.ts (300 行)
│   └── slot-adapter.ts (350 行)
├── qt-bridge/ (400 行)
├── event-loop/ (500 行)
├── ui-integration/ (600 行)
├── plugin-kit/ (800 行)
└── qml/ (~2000 行 QML 代码)
```

### 新增 QML 文件 (~15 个)

```
packages/dsh-qt-app/qml/
├── MainWindow.qml (500 行)
├── ChatView.qml (800 行)
├── MessageList.qml (600 行)
├── MessageItem.qml (400 行)
├── SessionPanel.qml (400 行)
├── SettingsPanel.qml (600 行)
├── PluginSidebar.qml (400 行)
├── MainLayout.qml (300 行)
├── DialogStack.qml (200 行)
├── Theme.qml (200 行)
└── Components/ (~2000 行)
```

### C++ 文件 (dsh-qt-napi)

```
~500 行 C++，涵盖 Markdown、高亮、对话框管理
```

---

## 7. 关键设计决策

| 决策 | 理由 | 备选方案 |
|------|------|--------|
| **路线 A** (完全独立) | 最小化 DSH 官方修改、隔离 Qt 实现、不依赖未发布接口 | 路线 C (SDK fork) 需要官方 PR，时间不确定 |
| **QML** (UI 框架) | 声明式、Qt 原生、开发速度快 | C++ widgets (更复杂)、Flutter (需要学习曲线) |
| **N-API** (Node 桥接) | 零依赖、官方维护、兼容性好 | SWIG (引入新依赖)、IPC (跨进程开销) |
| **10ms libuv 计时器** | 简单可靠、不阻塞 Qt 主线程 | 条件变量 (需要同步原语)、消息队列 (复杂度高) |
| **混合方案** (Markdown) | QML 基础格式 + WebView 高级格式 | 纯 QML (无法渲染表格/流程图)、纯 WebView (内存 +100MB) |
| **虚拟化消息列表** | 大消息流中保持 60fps | 一次性加载 (OOM 风险) |
| **混合插件兼容** (D+B) | React→QML 自动转换 + WebView 回退 | 仅 WebView (内存高)、仅 QML (兼容性差) |

---

## 8. 风险与缓解

| 风险 | 影响 | 缓解方案 |
|------|------|--------|
| **N-API 二进制兼容性** | 不同 Node/平台版本不兼容 | 预编译 + `prebuild` npm 包，支持 Win/Mac/Linux |
| **QML + Node 事件循环冲突** | UI 冻结或崩溃 | 10ms 计时器 + 消息队列隔离，详细的同步文档 |
| **DOM-only 插件崩溃** | 用户无法使用第三方插件 | 自动检测 + WebView 回退，警告用户 |
| **内存超 150MB** | 应用迟缓或 OOM | 虚拟化 + 懒加载，定期性能测试基准 |
| **Markdown 渲染延迟** | UI 卡顿 | 异步 N-API + 后台线程渲染，缓存结果 |
| **插件隔离失效** | 恶意插件影响主应用 | 保留 Cordis effect 边界，不引入新的沙箱 |

---

## 9. 验收标准

### 功能验收
- ✅ 能启动 DSH 和加载 dsh-qt-app 插件
- ✅ 聊天发送/接收消息流正常
- ✅ 会话 CRUD 完整
- ✅ 插件能加载和注册槽点
- ✅ 代码块高亮显示
- ✅ 表格/流程图/LaTeX 渲染正确
- ✅ 主题切换无闪烁
- ✅ 字体大小调整生效

### 性能验收
- ✅ 内存占用 <150MB (基础) + 插件加载后 <200MB
- ✅ 1000 条消息滚动帧率 ≥ 50fps
- ✅ Markdown 渲染延迟 <100ms
- ✅ 代码高亮延迟 <50ms

### 兼容性验收
- ✅ 能加载 5 个真实 DSH host plugins
- ✅ DOM 插件检测 + WebView 回退工作
- ✅ 在 Windows/macOS/Linux 上运行
- ✅ 支持 Node 22.19+

---

## 10. 交付成果清单

| 交付物 | 类型 | 位置 | 说明 |
|------|------|------|------|
| dsh-qt-app | npm 包 | `packages/dsh-qt-app/` | Cordis 插件 + QML UI |
| dsh-qt-sdk | npm 包 | `packages/dsh-qt-sdk/` | 插件作者工具包 |
| dsh-qt-napi | 独立仓库 | `github.com/*/dsh-qt-napi` | Markdown + 高亮 N-API 模块 |
| 文档 | Markdown | `docs/dsh-qt/` | 架构、集成、API 文档 |
| 示例插件 | npm 包 | `examples/my-qt-plugin/` | Qt 插件示例代码 |
| CI/CD | GitHub Actions | `.github/workflows/` | 自动预编译 + 发布 |

---

## 11. 时间表

**总耗时**: ~3–4 周 (按阶段分布，可并行)

| 周 | 阶段 | 里程碑 |
|----|------|--------|
| W1 | 1 (MVP) | 聊天 + 会话 + 基础工具 |
| W2 | 2 (核心 UI) | 设置 + 主题 + Markdown |
| W3 | 3 (插件) | 插件加载 + 侧边栏 + 兼容性 |
| W4 | 4 (发布) | 优化 + 文档 + 发布 |

**可选加速**: 阶段 1 和 2 可在第 1 周并行进行，条件是有多个开发者。

---

## 12. 后续工作 (范围外)

- Tauri/Rust 壳的完全移除和清理
- WebUI 在浏览器中的独立运行支持
- Qt 原生打包 (NSIS/DMG/deb)
- 国际化本地化 (i18n)
- 性能分析工具集成
- 插件市场的 Qt 认证体系
