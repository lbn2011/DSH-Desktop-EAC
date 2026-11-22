# DSH Qt/C++ 原生 Profile 设计文档

**版本**: 1.0.0-draft  
**日期**: 2026-11-22  
**作者**: Kiro (AI Agent)  
**项目**: `/data/EAC-Desktop` — DeepSeek Harness 原生桌面 UI

---

## 1. 背景与目标

### 1.1 当前问题

`/data/EAC-Desktop` 项目当前使用 Tauri + Rust 作为桌面壳，包裹 DSH WebUI。这带来以下问题：

1. **资源开销**：Tauri 内嵌 Chromium，内存占用 ~200MB+
2. **架构冗余**：Rust 壳层 + WebUI + Node 引擎三层结构
3. **插件兼容性不确定**：Web 插件依赖 DOM，原生环境下需要额外处理
4. **启动延迟**：需要启动完整 Web 服务器

### 1.2 目标

**核心目标**：
- 替换 Tauri/Rust 为纯原生 Qt/C++ UI
- 保持 DSH 第三方插件完全兼容
- Qt 窗口与 Node 引擎在同一进程内（通过 N-API）
- 实现完整 DSH 功能（配置、插件管理、能力定制等）
- 支持按需启动 WebUI（为需要 DOM 的插件提供回退）

**非目标**：
- 不需要支持纯外部客户端连接（如 Electron 远程连接）
- 不需要支持移动端（已有 dsh-Go）

---

## 2. 架构设计

### 2.1 总体架构

```
┌─────────────────────────────────────────────────────────┐
│                    DSH Qt Profile                        │
│  ┌─────────────────────────────────────────────────┐   │
│  │          dsh-qt-app (Cordis Bundle)              │   │
│  │  ┌───────────────────────────────────────────┐  │   │
│  │  │    N-API 原生模块 (qt-bridge.node)        │  │   │
│  │  │  ┌─────────────────────────────────────┐  │  │   │
│  │  │  │      Qt6 原生窗口 (C++17)            │  │  │   │
│  │  │  │  - QMainWindow                       │  │  │   │
│  │  │  │  - QML/Widgets UI                    │  │  │   │
│  │  │  │  - 事件循环集成 (libuv ↔ Qt)         │  │  │   │
│  │  │  └─────────────────────────────────────┘  │  │   │
│  │  │                 ↕                          │  │   │
│  │  │        N-API 绑定层 (NAPI_MODULE)         │  │   │
│  │  │                 ↕                          │  │   │
│  │  │    JavaScript 接口 (QtRenderer API)       │  │   │
│  │  └───────────────────────────────────────────┘  │   │
│  │                     ↕                            │   │
│  │         Cordis 插件加载器 (apply 函数)          │   │
│  └─────────────────────────────────────────────────┘   │
│                       ↕                                  │
│              DSH Core (dsh-base)                        │
│   ┌──────────────────────────────────────────────┐     │
│   │  ctx.sessions  │  ctx.tools  │  ctx.llm      │     │
│   │  ctx.agents    │  ctx.agentLoop              │     │
│   └──────────────────────────────────────────────┘     │
│                       ↕                                  │
│              Cordis 插件系统（不变）                    │
└─────────────────────────────────────────────────────────┘
```

### 2.2 核心组件

#### 2.2.1 dsh-qt-app Bundle

位于 `packages/dsh-qt-app/`，职责：

1. **Bundle 配置**：在 `package.json` 中声明为 Cordis Bundle
2. **N-API 模块加载**：通过 `require('./native/qt-bridge.node')` 加载原生模块
3. **Renderer 注册**：将 Qt 作为渲染后端注册到 `ctx.renderer`（新增接口点）
4. **生命周期管理**：处理启动、停止、错误恢复

#### 2.2.2 N-API 原生模块 (qt-bridge.node)

C++ 代码位于 `packages/dsh-qt-app/src/native/`，职责：

1. **Qt 应用初始化**：创建 `QApplication` 和主窗口
2. **事件循环集成**：同步 libuv（Node.js 事件循环）和 Qt 事件循环
3. **JavaScript ↔ C++ 绑定**：通过 N-API 暴露以下接口：
   - `QtBridge::init(config)` — 初始化 Qt 应用
   - `QtBridge::showWindow()` — 显示主窗口
   - `QtBridge::updateSession(sessionData)` — 更新当前会话
   - `QtBridge::renderMessage(message)` — 渲染消息
   - `QtBridge::invokeAction(actionId, params)` — 触发 UI 动作（如发送消息）
4. **回调桥接**：将 Qt 事件（用户点击、输入等）转发为 JavaScript 回调

#### 2.2.3 Qt UI 层

技术栈：
- **Qt 6.8+**（LTS）
- **C++17**（node-addon-api 要求）
- **QML 或 Qt Widgets**（待选择，推荐 QML）

UI 模块：
1. **主窗口**：`QMainWindow` 或 QML `ApplicationWindow`
2. **会话管理**：左侧会话列表 + 右侧聊天面板
3. **消息渲染**：支持 Markdown、代码块、工具调用结果
4. **工具面板**：工具参数输入、执行进度、结果可视化
5. **配置界面**：插件管理、LLM 配置、系统设置
6. **插件管理**：启用/禁用插件、安装新插件、查看插件文档

---

## 3. 实现方案

### 3.1 路线组合：A + C

#### 路线 A：独立 N-API 模块 + 加载器

```typescript
// packages/dsh-qt-app/src/index.ts
import { Context } from 'cordis';
import * as path from 'path';

export const name = 'dsh-qt-app';

export function apply(ctx: Context, config: any) {
  const QtBridge = require('./native/qt-bridge.node');
  
  const bridge = new QtBridge.Bridge({
    title: 'DeepSeek Harness',
    width: 1200,
    height: 800,
    ...config
  });

  // 注册渲染器
  ctx.renderer = {
    init: () => bridge.init(),
    showWindow: () => bridge.showWindow(),
    updateSession: (session) => bridge.updateSession(session),
    renderMessage: (msg) => bridge.renderMessage(msg),
  };

  // 监听 DSH 事件
  ctx.on('agent/assistant-stream', (content) => {
    bridge.appendStreamChunk(content);
  });

  ctx.on('tool/result', (result) => {
    bridge.renderToolResult(result);
  });

  // Qt → DSH 回调
  bridge.on('user-input', (text: string) => {
    ctx.agents.sendMessage(ctx.sessions.current(), text);
  });

  bridge.on('quit', () => {
    ctx.scope.dispose();
    process.exit(0);
  });
}
```

#### 路线 C：官方 SDK 预留渲染接口

修改 `packages/core/scope/src/index.ts`，添加渲染接口点：

```typescript
// packages/core/scope/src/index.ts
export interface RendererAPI {
  init(): void;
  showWindow(): void;
  updateSession(session: Session): void;
  renderMessage(message: Message): void;
}

declare module 'cordis' {
  interface Context {
    renderer?: RendererAPI;
  }
}
```

修改 `packages/dsh-base/src/index.ts`，在启动时调用渲染器：

```typescript
// packages/dsh-base/src/index.ts
export function apply(ctx: Context) {
  // ... 现有逻辑 ...

  ctx.on('ready', () => {
    if (ctx.renderer) {
      ctx.renderer.init();
      ctx.renderer.showWindow();
    }
  });
}
```

### 3.2 N-API 模块实现

#### 3.2.1 构建配置 (binding.gyp)

```json
{
  "targets": [
    {
      "target_name": "qt-bridge",
      "sources": [
        "src/native/qt_bridge.cc",
        "src/native/main_window.cc",
        "src/native/event_loop.cc"
      ],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")",
        "/usr/include/x86_64-linux-gnu/qt6",
        "/usr/include/x86_64-linux-gnu/qt6/QtCore",
        "/usr/include/x86_64-linux-gnu/qt6/QtWidgets",
        "/usr/include/x86_64-linux-gnu/qt6/QtGui"
      ],
      "libraries": [
        "-lQt6Core",
        "-lQt6Widgets",
        "-lQt6Gui"
      ],
      "cflags!": ["-fno-exceptions"],
      "cflags_cc!": ["-fno-exceptions"],
      "cflags_cc": ["-std=c++17"],
      "defines": ["NAPI_DISABLE_CPP_EXCEPTIONS"]
    }
  ]
}
```

#### 3.2.2 核心 C++ 代码结构

```cpp
// src/native/qt_bridge.cc
#include <napi.h>
#include <QApplication>
#include <QMainWindow>
#include <uv.h>
#include "main_window.h"
#include "event_loop.h"

class QtBridge : public Napi::ObjectWrap<QtBridge> {
public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports);
  QtBridge(const Napi::CallbackInfo& info);
  ~QtBridge();

private:
  Napi::Value Init(const Napi::CallbackInfo& info);
  Napi::Value ShowWindow(const Napi::CallbackInfo& info);
  Napi::Value UpdateSession(const Napi::CallbackInfo& info);
  Napi::Value RenderMessage(const Napi::CallbackInfo& info);
  
  void EmitUserInput(const std::string& text);
  void EmitQuit();

  QApplication* app_;
  MainWindow* window_;
  EventLoopIntegrator* event_loop_;
  Napi::FunctionReference user_input_callback_;
  Napi::FunctionReference quit_callback_;
};

// 事件循环集成
class EventLoopIntegrator {
public:
  EventLoopIntegrator(uv_loop_t* uv_loop);
  void ProcessQtEvents();
  
private:
  static void ProcessQtEventsCallback(uv_timer_t* handle);
  uv_timer_t timer_;
  uv_loop_t* uv_loop_;
};

NODE_API_MODULE(qt_bridge, QtBridge::Init)
```

#### 3.2.3 事件循环集成策略

**挑战**：Node.js 使用 libuv 事件循环，Qt 使用 `QEventLoop`。两者需要协同工作。

**解决方案**：使用 libuv 定时器定期调用 `QApplication::processEvents()`：

```cpp
// src/native/event_loop.cc
#include "event_loop.h"
#include <QApplication>

EventLoopIntegrator::EventLoopIntegrator(uv_loop_t* uv_loop) 
  : uv_loop_(uv_loop) {
  uv_timer_init(uv_loop_, &timer_);
  timer_.data = this;
  // 每 10ms 处理一次 Qt 事件
  uv_timer_start(&timer_, ProcessQtEventsCallback, 0, 10);
}

void EventLoopIntegrator::ProcessQtEventsCallback(uv_timer_t* handle) {
  auto* self = static_cast<EventLoopIntegrator*>(handle->data);
  QApplication::processEvents();
}
```

**替代方案**（更优雅但复杂）：使用 Qt 的 `QSocketNotifier` 监听 libuv 的文件描述符。

### 3.3 Qt UI 实现

#### 3.3.1 QML vs Qt Widgets

| 特性 | QML | Qt Widgets |
|------|-----|------------|
| **声明式 UI** | ✅ 是 | ❌ 否（命令式） |
| **现代化外观** | ✅ 易实现 | ⚠️ 需要自定义样式 |
| **性能** | ⚠️ 中等（QML 引擎开销） | ✅ 高 |
| **开发效率** | ✅ 快 | ⚠️ 中等 |
| **与 N-API 集成** | ✅ 通过 `Q_INVOKABLE` | ✅ 直接调用 |
| **Markdown 渲染** | ⚠️ 需自定义 | ⚠️ 需 QTextBrowser 或 WebEngineView |

**推荐**：**QML** — 更适合快速开发现代 UI，且 Qt 6 的 QML 性能已大幅提升。

#### 3.3.2 UI 模块设计

```qml
// src/native/ui/MainWindow.qml
import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

ApplicationWindow {
    id: root
    title: "DeepSeek Harness"
    width: 1200
    height: 800
    
    RowLayout {
        anchors.fill: parent
        
        // 左侧会话列表
        Rectangle {
            Layout.preferredWidth: 250
            Layout.fillHeight: true
            color: "#0A0D12"
            
            SessionList {
                id: sessionList
                anchors.fill: parent
                model: sessionListModel
                onSessionClicked: (sessionId) => bridge.switchSession(sessionId)
            }
        }
        
        // 右侧聊天面板
        Rectangle {
            Layout.fillWidth: true
            Layout.fillHeight: true
            color: "#0F131C"
            
            ColumnLayout {
                anchors.fill: parent
                
                // 消息列表
                MessageList {
                    id: messageList
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    model: messageListModel
                }
                
                // 输入框
                ChatInput {
                    id: chatInput
                    Layout.fillWidth: true
                    Layout.preferredHeight: 100
                    onMessageSent: (text) => bridge.sendMessage(text)
                }
            }
        }
    }
}
```

C++ 后端：

```cpp
// src/native/main_window.h
#include <QMainWindow>
#include <QQmlApplicationEngine>
#include <QQmlContext>

class MainWindow : public QObject {
  Q_OBJECT
  
public:
  MainWindow(QObject* parent = nullptr);
  void show();
  void updateSession(const QVariantMap& session);
  void renderMessage(const QVariantMap& message);
  
  Q_INVOKABLE void sendMessage(const QString& text);
  Q_INVOKABLE void switchSession(const QString& sessionId);
  
signals:
  void userInput(const QString& text);
  void sessionSwitched(const QString& sessionId);
  
private:
  QQmlApplicationEngine engine_;
  QObject* root_;
};
```

---

## 4. 接口设计

### 4.1 N-API JavaScript 接口

```typescript
// packages/dsh-qt-app/types/qt-bridge.d.ts
declare module 'qt-bridge' {
  export class Bridge {
    constructor(config: BridgeConfig);
    
    // 初始化
    init(): void;
    showWindow(): void;
    
    // 会话管理
    updateSession(session: Session): void;
    switchSession(sessionId: string): void;
    
    // 消息渲染
    renderMessage(message: Message): void;
    appendStreamChunk(content: string): void;
    renderToolResult(result: ToolResult): void;
    
    // 事件监听
    on(event: 'user-input', callback: (text: string) => void): void;
    on(event: 'session-switch', callback: (sessionId: string) => void): void;
    on(event: 'quit', callback: () => void): void;
  }
  
  export interface BridgeConfig {
    title?: string;
    width?: number;
    height?: number;
    darkMode?: boolean;
  }
  
  export interface Session {
    id: string;
    title: string;
    createdAt: number;
    messages: Message[];
  }
  
  export interface Message {
    id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    timestamp: number;
    toolCalls?: ToolCall[];
  }
  
  export interface ToolResult {
    toolName: string;
    input: any;
    output: any;
    error?: string;
  }
}
```

### 4.2 Cordis Renderer 接口

```typescript
// packages/core/scope/src/renderer.ts
export interface RendererAPI {
  // 生命周期
  init(): void;
  showWindow(): void;
  hideWindow?(): void;
  dispose(): void;
  
  // 会话管理
  updateSession(session: Session): void;
  updateSessionList(sessions: Session[]): void;
  
  // 消息渲染
  renderMessage(message: Message): void;
  updateMessage(messageId: string, update: Partial<Message>): void;
  
  // 工具执行可视化
  renderToolCall(toolCall: ToolCall): void;
  renderToolResult(toolResult: ToolResult): void;
  
  // 配置 UI
  showSettings?(): void;
  showPluginManager?(): void;
}
```

---

## 5. 数据流

### 5.1 用户输入 → DSH 引擎

```
用户在 Qt UI 输入文本
     ↓
QML ChatInput::onMessageSent
     ↓
MainWindow::sendMessage (C++)
     ↓
QtBridge::EmitUserInput (触发 N-API 回调)
     ↓
JavaScript: bridge.on('user-input', callback)
     ↓
ctx.agents.sendMessage(sessionId, text)
     ↓
DSH 引擎处理（agent-loop）
```

### 5.2 DSH 引擎 → UI 渲染

```
DSH 触发事件：ctx.emit('agent/assistant-stream', chunk)
     ↓
dsh-qt-app 监听器：ctx.on('agent/assistant-stream', ...)
     ↓
bridge.appendStreamChunk(chunk)
     ↓
N-API 调用 MainWindow::appendStreamChunk (C++)
     ↓
QML 信号：messageListModel.append({ role: 'assistant', content: chunk })
     ↓
MessageList 组件自动更新
```

### 5.3 插件工具调用可视化

```
工具调用开始：ctx.emit('tool/start', { name, input })
     ↓
bridge.renderToolCall({ name, input, status: 'running' })
     ↓
Qt UI 显示工具执行卡片（加载动画）
     ↓
工具完成：ctx.emit('tool/result', { name, output })
     ↓
bridge.renderToolResult({ name, output })
     ↓
Qt UI 更新卡片状态为完成，显示结果
```

---

## 6. 插件兼容性策略

### 6.1 服务端插件（完全兼容）

服务端插件（如工具、钩子）在 Node 引擎中运行，完全不受 UI 层影响：

```typescript
// 示例：自定义工具插件
export function apply(ctx: Context) {
  ctx.tools.register({
    name: 'calculate',
    execute: async (input) => {
      return eval(input.expression);
    }
  });
}
```

**兼容性保证**：✅ 100% 兼容，无需任何修改。

### 6.2 Web 客户端插件（回退到 WebUI）

Web 插件依赖 DOM 和浏览器 API：

```typescript
// 示例：sidebar 插件
export function apply(ctx: Context) {
  const panel = document.createElement('div');
  panel.id = 'my-plugin-panel';
  document.body.appendChild(panel);
}
```

**策略**：
1. **检测环境**：在 `dsh-qt-app` 中设置 `process.env.DSH_RENDERER = 'qt'`
2. **插件自适应**：插件通过 `if (process.env.DSH_RENDERER === 'qt')` 跳过 DOM 操作
3. **WebUI 回退**：
   - Qt UI 提供"启动 WebUI"按钮
   - 内部启动 `dsh web --port <random>` 作为子进程
   - Qt 嵌入 `QWebEngineView` 或打开系统浏览器

**实现**：

```typescript
// packages/dsh-qt-app/src/webui-fallback.ts
import { spawn } from 'child_process';
import { QtBridge } from './native/qt-bridge.node';

export class WebUIFallback {
  private process?: ChildProcess;
  
  start(port: number = 0): Promise<string> {
    return new Promise((resolve, reject) => {
      this.process = spawn('dsh', ['web', '--port', port.toString()], {
        stdio: 'pipe'
      });
      
      this.process.stdout.on('data', (data) => {
        const match = data.toString().match(/Server listening on (.+)/);
        if (match) {
          resolve(match[1]); // 返回 URL
        }
      });
      
      this.process.on('error', reject);
    });
  }
  
  stop() {
    if (this.process) {
      this.process.kill();
    }
  }
}
```

Qt UI 中嵌入 WebView：

```qml
// src/native/ui/WebUIPanel.qml
import QtWebEngine 1.10

WebEngineView {
    id: webView
    url: bridge.webUIUrl
    visible: bridge.webUIEnabled
}
```

---

## 7. 风险与缓解

### 7.1 事件循环集成风险

**风险**：libuv 和 Qt 事件循环冲突，导致 UI 卡顿或 Node.js 回调丢失。

**缓解**：
1. **定时器方案**（初版）：使用 10ms 定时器，简单可靠
2. **文件描述符方案**（优化）：监听 libuv 的 backend_fd，零延迟
3. **测试覆盖**：编写压力测试，模拟高频事件（每秒 1000 次消息）

### 7.2 跨平台兼容性

**风险**：Qt 在不同平台的行为差异（Linux/Windows/macOS）。

**缓解**：
1. **CI 矩阵**：在 GitHub Actions 上测试三大平台
2. **平台抽象层**：将平台相关代码隔离到 `src/native/platform/`
3. **条件编译**：使用 `#ifdef _WIN32` 等处理平台差异

### 7.3 N-API 版本兼容

**风险**：不同 Node.js 版本的 N-API ABI 不兼容。

**缓解**：
1. **固定 N-API 版本**：使用 N-API v8（Node 16.9.0+）
2. **预编译二进制**：通过 `prebuild` 发布多版本二进制
3. **运行时检查**：在启动时验证 Node.js 版本

### 7.4 Qt 依赖安装

**风险**：用户机器上没有 Qt 运行时。

**缓解**：
1. **静态链接**：将 Qt 库静态链接到 `qt-bridge.node`（增加 ~20MB）
2. **安装检测**：提供 `dsh doctor` 命令检测 Qt 安装
3. **自动安装脚本**：提供平台相关的安装指南

---

## 8. 开发计划

### 8.1 阶段 1：最小可行原型（MVP）

**目标**：验证 N-API + Qt 集成可行性

**任务**：
1. ✅ 设计文档编写
2. ⬜ 搭建 N-API 模块脚手架
   - 创建 `packages/dsh-qt-app/`
   - 配置 `binding.gyp`
   - 编写基础 `qt_bridge.cc`
3. ⬜ 实现事件循环集成
   - 测试 libuv 定时器方案
   - 验证 Qt 事件正常处理
4. ⬜ 创建简单 Qt 窗口
   - 显示"Hello DSH"窗口
   - 接收用户输入并打印到控制台
5. ⬜ 编写集成测试
   - 测试 JavaScript → C++ → Qt 数据流
   - 测试 Qt → C++ → JavaScript 回调

**验收标准**：
- [ ] 能启动 Qt 窗口
- [ ] 能从 JavaScript 调用 Qt 方法
- [ ] 能从 Qt 触发 JavaScript 回调
- [ ] Node.js 事件循环不阻塞

**预计时间**：3–5 天

---

### 8.2 阶段 2：核心 UI 实现

**目标**：实现基本聊天功能

**任务**：
1. ⬜ 设计 QML UI 框架
   - 会话列表组件
   - 消息列表组件
   - 输入框组件
2. ⬜ 实现会话管理
   - 从 `ctx.sessions` 获取会话列表
   - 切换会话并加载历史消息
3. ⬜ 实现消息渲染
   - 支持 Markdown（使用 `QTextDocument` 或第三方库）
   - 代码块语法高亮
   - 流式输出动画
4. ⬜ 实现用户输入处理
   - 文本输入 → `ctx.agents.sendMessage`
   - 支持多行输入（Shift+Enter）

**验收标准**：
- [ ] 能显示会话列表
- [ ] 能切换会话
- [ ] 能发送消息并接收回复
- [ ] 消息正确渲染 Markdown

**预计时间**：5–7 天

---

### 8.3 阶段 3：工具与插件管理

**目标**：实现完整 DSH 功能

**任务**：
1. ⬜ 工具调用可视化
   - 显示工具名称、输入参数
   - 显示执行进度（loading 动画）
   - 显示结果（支持 JSON/表格/图表）
2. ⬜ 插件管理 UI
   - 列出已安装插件
   - 启用/禁用插件
   - 安装新插件（输入 GitHub URL）
3. ⬜ 配置界面
   - LLM 配置（API Key、模型选择）
   - 系统设置（主题、字体大小）
4. ⬜ WebUI 回退机制
   - "启动 WebUI"按钮
   - 嵌入 `QWebEngineView` 或打开浏览器

**验收标准**：
- [ ] 能可视化工具调用
- [ ] 能管理插件
- [ ] 能配置 LLM
- [ ] 能回退到 WebUI

**预计时间**：7–10 天

---

### 8.4 阶段 4：打磨与发布

**目标**：生产就绪

**任务**：
1. ⬜ 性能优化
   - 消息列表虚拟化（处理大量消息）
   - 减少不必要的重渲染
2. ⬜ 主题与样式
   - 实现深色/浅色主题
   - 遵循 design_sense 的色彩系统
3. ⬜ 错误处理与日志
   - 捕获 C++ 异常并传递到 JavaScript
   - 显示友好的错误提示
4. ⬜ 跨平台构建
   - Linux 构建脚本
   - Windows/macOS 构建（可选）
5. ⬜ 文档与示例
   - 编写用户文档
   - 编写开发者文档（如何扩展 Qt UI）

**验收标准**：
- [ ] 通过所有 E2E 测试
- [ ] 内存占用 < 150MB（无大会话）
- [ ] 启动时间 < 2s
- [ ] 文档完整

**预计时间**：5–7 天

---

### 8.5 总体时间线

| 阶段 | 任务 | 时间 | 累计 |
|------|------|------|------|
| 1 | 最小可行原型（MVP） | 3–5 天 | 5 天 |
| 2 | 核心 UI 实现 | 5–7 天 | 12 天 |
| 3 | 工具与插件管理 | 7–10 天 | 22 天 |
| 4 | 打磨与发布 | 5–7 天 | 29 天 |

**总计**：约 **3–4 周**（单人全职开发）

---

## 9. 技术债务与未来工作

### 9.1 已知限制

1. **Markdown 渲染**：QML 自带的 `Text.richText` 功能有限，可能需要集成第三方库（如 `cmark`）
2. **代码块语法高亮**：需要集成 `highlight.js` 或类似库，并通过 N-API 传递高亮后的 HTML
3. **WebUI 回退的性能**：嵌入 `QWebEngineView` 会增加内存占用（~100MB），需权衡

### 9.2 未来优化方向

1. **GPU 加速**：使用 Qt Quick Scene Graph 进行渲染加速
2. **流式渲染优化**：使用 Web Workers 或 QML WorkerScript 处理大量流式数据
3. **插件沙箱**：为不受信任的插件提供隔离环境
4. **多窗口支持**：允许用户打开多个独立的聊天窗口

---

## 10. 附录

### 10.1 参考资料

- [DSH 官方文档](https://deepseekdocs.com)
- [Node-Addon-API 文档](https://github.com/nodejs/node-addon-api)
- [Qt 6 文档](https://doc.qt.io/qt-6/)
- [dsh-Go 参考实现](https://github.com/ccch1mneyyy/dsh-Go)
- [dsh-mcp-bridge](https://github.com/liiiubai/dsh-mcp-bridge)
- [Obsidian DSH Bridge](https://community.obsidian.md/plugins/dsh-bridge)

### 10.2 依赖版本

| 依赖 | 版本 | 说明 |
|------|------|------|
| Node.js | 22.19+ | DSH 要求 |
| Qt | 6.8+ | LTS 版本 |
| node-addon-api | ^8.0.0 | N-API C++ 包装 |
| node-gyp | ^10.0.0 | 原生模块构建 |
| pnpm | 9.x | DSH 包管理器 |

### 10.3 构建命令

```bash
# 安装依赖
cd packages/dsh-qt-app
pnpm install

# 构建 N-API 模块
pnpm run build:native  # 调用 node-gyp rebuild

# 运行测试
pnpm test

# 启动 Qt UI
pnpm run dev  # 等同于 node src/index.js
```

---

## 11. 决策记录

| 决策 | 选项 | 原因 |
|------|------|------|
| **架构路线** | 路线 A + C | 改动隔离 + 官方接口预留，兼顾开发效率和长期可维护性 |
| **UI 框架** | QML | 声明式 UI，开发效率高，Qt 6 性能已提升 |
| **事件循环集成** | libuv 定时器 | 简单可靠，初版足够，后续可优化为文件描述符方案 |
| **Markdown 渲染** | 待定 | 阶段 2 决定，可能使用 `cmark` + 自定义 QML 组件 |
| **WebUI 回退** | QWebEngineView | 嵌入式方案，用户体验更好（无需外部浏览器） |
| **N-API 版本** | N-API v8 | 兼容 Node 16.9.0+，覆盖 DSH 要求的 Node 22+ |

---

**文档状态**：✅ 待审核  
**下一步**：用户审核 → 通过后执行"阶段 1：最小可行原型"

