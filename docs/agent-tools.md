# 内置 Agent 工具与可嵌入聊天面板

> 2026-12 起，聊天面板是一个可复用模块；桌面端通过 MCP 把「当前工作区」暴露成
> 内置工具，模型可以在聊天里直接操作界面（第一个落地的是简历模板设计）。

## 结构

```text
pi 子进程（每个会话一个）
  │  --tools mcp__jobdesk__*[,mcp__<用户服务>__*（仅 exposure=direct 时）]
  │  mcp.json → jobdesk = 本二进制 --agent-mcp（stdio, exposure=direct）
  ▼
app/internal/agentmcp   MCP JSON-RPC server（initialize / tools/list / tools/call）+ 工作区只读工具（workspace_read/ls/grep）
  │  POST /api/agent/tool  (Bearer token, 127.0.0.1)
  ▼
app/internal/api        token 鉴权后转给 agenttools.Bridge
app/internal/agenttools 设计工作区状态 + 5 个设计工具实现 + chat:design 事件
  ▲                                    │
  │ BindDesign(当前草稿)                │ Wails event
  │                                    ▼
app/frontend/src/chat   useChat / ChatPanel / ChatTurns / Composer / SessionList
```

设计工作区是**应用级**的：同一时间只有一个模板设计页在绑定草稿。写类工具会校验
调用方会话（MCP 携带 sessionDir，bridge 据此查到会话 ID，必须与绑定草稿的会话一致
才允许）——在普通聊天会话里让 agent 调设计保存会被拒绝。

文件读取不走 pi 内置的 read/grep/ls（它们对绝对路径与 `..` 不做包含性检查，
JD 里的提示注入可借此读工作区外文件）：改由内置 MCP 的
`workspace_read` / `workspace_ls` / `workspace_grep` 提供，强制限域在会话工作区内。
外部 MCP 服务默认不 direct 暴露，只有条目显式写 `"exposure": "direct"` 才进工具白名单。

## 为什么用 MCP 而不是 pi 扩展

随应用打包的 pi 运行时只有 `dist`（`scripts/fetch-runtime.sh` 用 `npm pack` 解包，
不含 `node_modules`）。pi 的扩展加载器依赖 `jiti`，加载任何 `.ts` / `.js` 扩展都会
报 `Cannot find module 'jiti'`。MCP 是 pi 的 builtin 扩展，能直接工作；应用本来也
用 `mcp.json` 管理外部 MCP 服务，内置工具走同一条路。

`--tools` 是白名单：MCP 工具必须显式匹配 `mcp__<server>__*`，否则不会声明给模型
（只能从 codemode 里调用）。`chat.Service.toolAllowList()` 会读取 `mcp.json`，把
内置服务和显式标记 direct 的用户服务列进去。

## 工具

| 工具 | 作用 |
| --- | --- |
| `resume_style_get` | 读当前样式（16 个参数）、内置模板与「我的模板」列表 |
| `resume_style_update` | 只传要改的字段，实时改到设计预览 |
| `resume_template_apply` | 整套套用 `preset:*` 或用户模板 ID |
| `resume_design_save` | 请求把草稿写入当前简历（只改外观）：不直接落库，向用户发起确认，确认后才写入 |
| `resume_template_save` | 请求把当前草稿存成「我的模板」（需要 `title`）：同样先确认后创建 |

两个落库类工具都过同一道人工确认门：调用时只登记待确认项并发 `chat:design-confirm` 事件（带一次性令牌，令牌不经模型），前端展示确认条；用户点「确认保存」后 `ChatAPI.ConfirmDesignSave(token)` 才执行写入，序列号变化（草稿被改过）或取消会令牌作废。这样 JD/附件里的提示注入最多只能驱动模型改草稿并发起请求，落库必须真人点击。

模型看到的完整名字是 `mcp__jobdesk__resume_style_update`。

写类工具要求当前有绑定的设计草稿，否则返回可读错误（提示用户打开
「简历 → 模板 → 设计参数」），不会静默改库。所有改动先生效于草稿并广播
`chat:design` 事件，前端实时更新预览；落库只发生在 `resume_design_save` 或用户点保存。

## 每次发消息前的上下文

`chat.SyncContext` 会把设计工作区写成会话目录下的 `context/design.md`：绑定状态、
16 个参数的当前值与合法范围、内置/自定义模板列表、工具用法。模型不必先调
`resume_style_get` 也能直接给方案。

## 扩展方式（把聊天面板嵌到别的功能）

前端：

1. 用 `useChat()` 拿状态机（会话、流式事件、模型/推理强度、工具活动）。
2. 用 `<ChatPanel variant="panel" scopeKey="..." designContext={...} />` 渲染面板；
   `scopeKey` 决定会话记忆（localStorage），`beforeSend` 可以在每次发送前同步工作区。
3. 监听对应事件（当前是 `chat:design`）把 Agent 的改动应用到本地状态。

后端：

1. 在 `agenttools.Bridge` 里加一类工作区（参考 `DesignBinding`）与对应工具；
2. 在 `agentmcp.toolDefinitions()` 里补 `inputSchema`，
   `Bridge.Call()` 里补分发；
3. 在 `chat.Service.toolAllowList()` 已经覆盖的前提下无需再改白名单；
4. 给前端加 Wails 绑定（`ChatAPI` 已有 `BindDesign` / `UnbindDesign` 的先例）。

安全边界：工具通道只监听 `127.0.0.1`，用应用启动时随机生成的 Bearer token 鉴权；
token 与端口写在 `~/.jobdesk/.pi/mcp.json` 的内置服务条目里（权限 0600），
每次启动 pi 前重写。用户编辑 `mcp.json` 保存后，内置条目会被自动合并回来。
