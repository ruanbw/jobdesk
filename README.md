# JobDesk · 求职台

把 BOSS 直聘、猎聘、智联招聘上的求职流程收进一个本地工作台：岗位匹配评估、打招呼语生成、聊天智能回复、投递进度看板。

三个站点的岗位都会入库，并在扩展侧边栏、桌面端岗位库、列表卡片上标出来源（BOSS / 猎聘 / 智联）；字段差异由 `lib/jobdesk/` 下的站点适配器收敛。

两个交付形态，共用一份本地数据：

- **浏览器扩展**（`entrypoints/`，WXT + React）——在三站岗位页侧边栏里看岗位、同步简历、写打招呼语
- **桌面端**（`app/`，Go + Wails + React）——简历库、模板设计与 AI 助手、岗位库、模型配置、进度看板，SQLite 落盘

## 桌面端聊天与内置工具

聊天面板是一个可复用模块：除了整页聊天，简历模板设计页也内嵌了同一个面板，可以一边聊一边调样式。
模型通过内置 MCP 服务（`本二进制 --agent-mcp`）调用 `resume_*` 工具直接改设计草稿：改动实时出现在预览里，保存才落库。
实现与扩展方式见 [docs/agent-tools.md](docs/agent-tools.md)。

## 开发

```sh
# 扩展：开发模式（产物在 .output/chrome-mv3-dev，需在 Chrome 手动加载一次）
pnpm dev

# 扩展：类型检查 / 生产构建
pnpm compile
pnpm build

# 图标：改 public/icon.svg 后重新生成全部尺寸与桌面端母图
pnpm icons

# 桌面端：开发模式 / 冒烟测试
cd app && wails3 dev
cd app && go test ./...

# 桌面端：打包 .app（macOS，ARCH=arm64 或 x86_64）
cd app && ARCH=arm64 ./scripts/build-app.sh

# 桌面端：打包 Windows（可在 macOS 上交叉编译，产物 dist/win/）
cd app && ./scripts/build-win.sh
```

## 安装与更新

桌面端不签名（也不做公证、不走商店），只从 GitHub 发布：

- **macOS**：首次打开若提示“无法验证开发者”，右键 JobDesk.app → 打开，
  或到「系统设置 → 隐私与安全性」点“仍要打开”，放行一次即可。
- **Windows**：SmartScreen 点「更多信息 → 仍要运行」；启用了智能应用控制（SAC）的
  企业电脑会直接拒绝未签名程序。

之后的更新由应用自己完成：下载 → 校 sha256 与清单签名 → 换包 → 重启。
清单签名验的是“安装包没被篡改”，与代码签名无关。

## 本地数据

| 位置 | 内容 |
|---|---|
| `~/.jobdesk/` | providers.json、settings.json、`.pi/`（模型、会话、技能） |
| `~/Library/Application Support/jobdesk-app/` | `jobdesk.db`（岗位、简历、进度） |

## 目录

```text
entrypoints/    扩展：background、content scripts、sidepanel、options
lib/            扩展共享逻辑（api、主题、storage、lib/jobdesk/ 为 BOSS 页面适配）
app/            桌面端：Go 内部包 + Wails 前端
public/icon.svg 品牌图标源文件（唯一来源）
scripts/        gen-icons.sh
```
