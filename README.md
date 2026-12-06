# JobDesk · 求职台

把 BOSS 直聘上的求职流程收进一个本地工作台：岗位匹配评估、打招呼语生成、聊天智能回复、投递进度看板。

两个交付形态，共用一份本地数据：

- **浏览器扩展**（`entrypoints/`，WXT + React）——在 BOSS 页面侧边栏里看岗位、同步简历、写打招呼语
- **桌面端**（`app/`，Go + Wails + React）——简历库、岗位库、模型配置、进度看板，SQLite 落盘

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

# 桌面端：打包 .app
cd app && ./scripts/build-app.sh
```

## 本地数据

| 位置 | 内容 |
|---|---|
| `~/.jobdesk/` | providers.json、settings.json、`.pi/`（模型、会话、技能） |
| `~/Library/Application Support/jobdesk-app/` | `jobdesk.db`（岗位、简历、进度） |

旧版本（`boss`）的 `~/.boss/` 与 `boss-app/` 目录在首次启动时自动迁移。

## 目录

```text
entrypoints/    扩展：background、content scripts、sidepanel、options
lib/            扩展共享逻辑（api、主题、storage、lib/boss/ 为 BOSS 页面适配）
app/            桌面端：Go 内部包 + Wails 前端
public/icon.svg 品牌图标源文件（唯一来源）
scripts/        gen-icons.sh
```
