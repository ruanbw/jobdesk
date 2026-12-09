# 发版手册（macOS + Windows）

> 这份文档只讲**打包、签名清单、发布**，以及更新链路里已经固定下来的约定。
> 更新机制的取舍与后续计划见最后一节「已知限制」。

## 1. 支持矩阵

| 平台 | 架构 | 产物 | 更新包（thin） | 首装包（full） |
| --- | --- | --- | --- | --- |
| macOS 12+ | Apple Silicon | `jobdesk_<v>_darwin_arm64.zip` | 只含 `JobDesk.app` | `.app` + 内置 runtime |
| macOS 12+ | Intel | `jobdesk_<v>_darwin_x86_64.zip` | 同上 | 同上 |
| Windows 10+ | amd64 | `jobdesk_<v>_windows_amd64.zip` | 只含 `JobDesk.exe` | `JobDesk.exe` + `runtime/` |

- **Windows arm64 暂不支持**：内置的 bun 1.4.5 没有 `bun-windows-arm64.zip`。
  `fetch-runtime.sh` 遇到 `OS=windows ARCH=arm64` 会直接失败，而不是打一个跑不起来的包。
- macOS 不做 universal：runtime 里有一个 90 MB 级的 bun，每架构各一份，合并只会让包翻倍。

## 2. 产物与更新链条的硬约束

Wails updater（`app/internal/update` 包的就是它）在安装时：

1. 把 zip 解压到目标同目录的临时目录；
2. 取**唯一的顶层条目**当 payload；
3. 备份现有 app → 换入 payload → 校验结构与 codesign → 启动新版本；
   失败自动 `restoreFromBackup`，成功后删掉 `.bak`。

因此：

- **更新包（thin）只能有一个顶层条目**。macOS 是 `JobDesk.app/`，Windows 是 `JobDesk.exe`。
  多一个 `runtime/` 就成了非法 payload——`release.sh` 因此让 full 包只用于首装。
- thin 包里没有 runtime，所以运行时单独下发：应用启动时按清单的 `runtime` 段自己比对、下载、替换（见 §4）。
- 更新包的内容就是"整个 App"，不是补丁：macOS 的 codesign 是对整包封签的，改一个字节都要重签。

## 3. 一次发布（本地，macOS 机器上跑）

```sh
cd app
# 1) 版本号 + 更新说明
export VERSION=0.2.0
export NOTES='- 修复简历解析
- 支持 Windows'

# 2) 私钥（一次性生成，之后放 CI secret）
go run ./cmd/sign-release -genkey dist/keys   # 产出 dist/keys/signing.key / signing.pub

# 4) 出全部产物 + 签名清单（下载源只有 GitHub，不设镜像）
SIGNING_KEY=dist/keys/signing.key ./scripts/release.sh

# 5) 发布 + 同步更新源
gh release create "v$VERSION" dist/release/*.zip dist/release/latest.json dist/release/checksums.txt --notes "$NOTES"
git add updates/latest.json && git commit -m "release v$VERSION" && git push
```

`release.sh` 依次做：

| 步骤 | 说明 |
| --- | --- |
| `build-app.sh`（每架构） | Go 二进制 + 前端 + 内置 runtime，组装 `JobDesk.app`，ad-hoc 签名并校验 |
| full zip | `ditto --norsrc`（不加 `--norsrc` 会带 AppleDouble 条目，解封签名） |
| thin zip | `THIN=1` 重新构建一遍，确保签名覆盖最终内容 |
| `build-win.sh` | 交叉编译 `JobDesk.exe`（`-H windowsgui`）+ `runtime/`，`wails3 generate syso` 注入图标与版本信息 |
| Windows zip | full = `JobDesk.exe` + `runtime/`；thin = 只有 `JobDesk.exe` |
| `sign-release` | 每个产物算 sha256、用 ed25519 签 digest，写 `latest.json` |
| 同步 | 把 `latest.json` 拷到仓库的 `updates/` 目录（feed 读这里） |

只想验一条链路时：

```sh
PLATFORMS=windows ./scripts/release.sh          # 只出 Windows
ARCHS=arm64      ./scripts/release.sh           # 只出 Apple Silicon
VERSION=0.0.0-smoke ./scripts/build-win.sh      # 不签名、只验证能打包
```

## 4. 运行时版本（bun + pi）

运行时**独立于应用包下发**。原因：Windows 的更新包必须是单个可执行文件（Wails 只把
zip 里唯一的顶层条目当 payload），macOS 的 thin 包也不含 runtime——把 bun/pi 跟着应用包
走，已经装过的用户永远拿不到新的。

机制：

- `fetch-runtime.sh` 在 `runtime/VERSION` 写一行 `bun<ver>+pi<ver>`；
- `release.sh` 把每个平台/架构的运行时打成 `runtime_<v>_<os>_<arch>.zip`（内含 `runtime/`
  目录），并把版本标识写进清单的 `runtime` 段；
- 应用启动 30 秒后在后台调 `update.EnsureRuntime`：比对 `<配置目录>/runtime/VERSION`
  与清单，不同就下载 → 验 sha256 + ed25519 → 解包到临时目录 → 整目录替换。
  失败只记日志，聊天继续用旧运行时；成功后新会话用新 bun（已在跑的子进程不受影响）。

所以**升级 bun/pi 不需要发 full 包**，也不用动应用版本号以外的东西：
改 `BUN_VERSION`/`PI_VERSION` → `fetch-runtime.sh` → `release.sh` 就会把新的 runtime zip
和新的 `runtime.version` 一起发出去。

## 5. 更新清单（`updates/latest.json`）

```json
{
  "schemaVersion": 1,
  "version": "0.2.0",
  "notes": "…",
  "publishedAt": "2026-12-07T02:00:00Z",
  "artifacts": [
    {
      "url": "https://github.com/ruanbw/jobdesk/releases/download/v0.2.0/jobdesk_0.2.0_windows_amd64.zip",
      "filename": "jobdesk_0.2.0_windows_amd64.zip",
      "filetype": "zip",
      "size": 74372608,
      "platform": "windows",
      "arch": "amd64",
      "digestAlgo": "sha256",
      "digest": "…",
      "signatureAlgo": "ed25519",
      "signature": "…"
    }
  ],
  "runtime": {
    "version": "bun1.4.5+pi1.8.0",
    "artifacts": [
      {
        "url": "https://github.com/ruanbw/jobdesk/releases/download/v0.2.0/runtime_0.2.0_windows_amd64.zip",
        "filename": "runtime_0.2.0_windows_amd64.zip",
        "filetype": "zip",
        "size": 90211328,
        "platform": "windows",
        "arch": "amd64",
        "digestAlgo": "sha256",
        "digest": "…",
        "signatureAlgo": "ed25519",
        "signature": "…"
      }
    ]
  },
  "signature": "…"
}
```

- 客户端按 `platform` + `arch` 选条目；`arch` 用 Go 的 `GOARCH`（`amd64`/`arm64`）。
- 产物签名对象是 **sha256 digest**，不是整个文件；公钥在构建时通过
  `-X main.updatePublicKey=` 注入，缺公钥的构建会**拒绝安装**（`UpdateAPI.Install`）。
- 顶层 `signature` 是整份清单（去掉该字段后规范化序列化的 JSON）的 ed25519 签名，覆盖
  `version`/`publishedAt` 与每个产物的 `platform`/`arch`/`url`/`size`/`digest`：只改版本号
  把旧产物重排冒充新版、或把 URL 换到别处，都会在客户端验签时被拒绝（`Check`/`Install`/运行时拉取均验）。
  `sign-release` 生成清单时自动写入，无需额外步骤；旧客户端不认识该字段会忽略，向后兼容。
- `runtime` 段可选：没有它就不做运行时更新（旧清单/旧发布都能正常解析——但新客户端要求清单带顶层签名）。
- 下载源只有 GitHub（`releases/download`）；不设镜像，也不依赖第三方 CDN。

## 6. 自动更新的节奏（M2 已落地）

用户在「版本与更新」里控制三件事：`AutoCheck`（轮询间隔 1h–168h，默认 6h）、
`AutoDownload`（发现就下 vs 只提示）、以及手动「检查/安装」。自动流程的规则：

1. **每轮只查一次**，发现了就 `Emit(eventUpdateAvailable)`，界面立刻能看到，
   不管下不下。
2. **自动下载 24 小时最多一次**（`internal/update/throttle.go:FetchedAt/FetchOpen`，
   状态落在 `<配置目录>/update-fetched.json`）。发版密集时不会每个小版本都吃一次 70MB；
   手动点「安装」不受这个限制。
3. **装不上的版本不反复下**：`verify`/`install` 阶段的失败（签名不符、目录不可写、
   被系统策略拒绝）会记到 `<配置目录>/update-blocked.json`，之后的自动检查只提示
   「有新版、为什么装不上」，不再下载。用户手动点安装会清掉记录再试一次；
   版本追平后记录自动作废。
4. **重启等空闲**：`AutoDownload` 装完后不立刻重启，而是每 30 秒看一眼
   `chat.Service.Busy()`（有会话在跑 = 用户在等流式回复），空闲了才重启；
   最多等 30 分钟，超时就放弃自动重启（更新包已就绪，用户点「重启并安装」
   或下次启动都能生效）。
5. **手动安装后必须 `Restart()`**：Wails 只在 `Restart()` 时拉起替换助手，
   界面上的安装流程已经是「下载 → 重启」，不再是「下载完等一个不会来的下次启动」。
6. **换包前先保命**：`prepareUpdate`（安装前调用，自动与手动同一条路）做两件事——
   用 `VACUUM INTO` 给数据库留一份一致性快照到 `<配置目录>/backups/`（只留最近 3 份），
   并把当前版本整包复制到 `<配置目录>/previous/`（macOS 上是`.app`，近 200MB）。
7. **启动健康门禁**：每次启动先 `updatehealth.Guard(version)`——同一版本连续
   `maxAttempts`（=2）次没能活过 15 秒，就启动一个独立脚本在本次退出后把
   `previous/` 换回安装位、重新启动旧版。判定健康之后会删掉那份副本腾出磁盘。

## 7. 签名策略：**不签名**（有意为之）

干物发布在 GitHub，用户自己下载、自己同意安装。这是产品决定，不是待办。

- **macOS**：`build-app.sh` 里的 `codesign --force --sign -` 是 **ad-hoc 签名**，
  不是开发者签名。它必须存在：Apple Silicon 上不经任何签名的二进制根本不会被执行。
  它只保证“这份包完整、可以跑”，不提供身份担保，也没做公证。
  - 后果：首次从浏览器下载的包带着 quarantine，需要右键 → 打开，或在
    「系统设置 → 隐私与安全性」点“仍要打开”；放行一次之后不再问。
  - 应用内的自动更新不会被 Gatekeeper 拦：文件是本进程下载的，没有 quarantine 标记。
- **Windows**：未做代码签名。首次运行 SmartScreen 会提示，点「更多信息 → 仍要运行」。
  启用了智能应用控制（Smart App Control）的机器直接拒绝运行未签名程序，
  这类机器上更新会记成 blocked 不再反复下载（见 §6）。
- **两件事不要混**：清单的 ed25519 签名验的是“下载的安装包没被篡改”（更新完整性），
  与代码签名无关，也不受影响，会一直保留。

## 8. 已知限制（按优先级）

1. **“健康之后”再崩不会自动回滚**：门禁只看启动的 15 秒窗口（那是最容易被
   新版迁移搞崩的时段）。跑过 15 秒后被标记健康、副本即删除，之后才出的问题
   （例如跑两天才碰到的代码路径）没有自动兜底，但更新前的数据库快照还在。
2. **下载源只有 GitHub**：`raw.githubusercontent.com`（清单）与 `releases/download`（产物）
   在部分网络下不可达，这是有意取舍——不设镜像，也就没有镜像可信性问题。
3. **运行时替换不做回滚**：新运行时解包/验签失败不会动旧的那份（`swapDir` 两段改名），
   但换上去之后新 bun 自己跑不起来（上游废包）不会自动退回——需人工删掉
   `<配置目录>/runtime` 让下次启动从内置副本重建。
4. **“无法验证开发者”只问首次下载时**：从浏览器重新下载的安装包带着 quarantine，
   每次都会被 Gatekeeper 重新评估，需要手动放行一次；应用内自动更新下载的包没有
   quarantine 标记，不会再问（见 §7）。若用户以前点过“移到废纸篓”，需要重新从系统设置里放行。
5. **helper 模式的启动成本**：`main()` 首行已处理（`WAILS_UPDATER_HELPER`），
   但更新助手仍然是“再跑一遍同一个二进制”，启动越重、替换越慢。

## 9. 回滚手册

**自动**：同一版本连续两次没能活过 15 秒，下次启动时 `updatehealth.Guard` 会用一个
独立脚本在进程退出后把上一版换回安装位并启动它。事件都在日志里（`app.log` / stderr）。

**手动**（自动没生效、或健康之后才出问题）：

- 上一版副本：`<配置目录>/previous/JobDesk.app`（macOS）或 `.../previous/JobDesk.exe`（Windows）。
  把它换回 `/Applications/JobDesk.app` 或 exe 所在目录即可（换完之后先退出程序）。
- 数据库快照：`<配置目录>/backups/pre-<版本>-<时间>.db`，保留最近 3 份。
  确认要回退时，退出应用、把快照改名为 `jobdesk.db` 放回配置目录再说。
- `<配置目录>` 在各平台上：
  - macOS：`~/Library/Application Support/jobdesk-app`
  - Windows：`%APPDATA%\jobdesk-app`
- updater 自己也会在换包时留 `JobDesk.app.bak` / `JobDesk.exe.old.<时间戳>`，
  但**换包成功后会删除**，所以长期依靠的是 `previous/` 那一份。
- 运行时：若新的 bun 本身跑不起来（上游废包），删掉 `<配置目录>/runtime`，
  下次启动会从包内自带的副本重建。
