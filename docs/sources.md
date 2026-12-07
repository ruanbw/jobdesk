# 站点适配：BOSS 直聘 / 猎聘 / 智联招聘

三站的岗位字段同构（标题、薪资、公司、标签、描述、链接），差异集中在 URL 形态、DOM 结构与岗位 ID 规则。
适配器把差异收敛在 `lib/jobdesk/` 下，content script 只消费统一结构。

## 分层

| 文件 | 职责 |
|---|---|
| `lib/jobdesk/sources.ts` | 来源模型：域名识别、来源名与品牌色、详情页判定、岗位 ID、`tintColor` |
| `lib/jobdesk/extract.ts` | 详情页字段抓取：`DetailAdapter` 按站点提供选择器，猎聘额外支持 schema.org `JobPosting` 兜底 |
| `lib/jobdesk/list-adapter.ts` | 列表页：卡片选择器、详情链接、卡片字段、`data-*` 里的岗位 ID |
| `lib/jobdesk/chat-adapter.ts` | 沟通页：输入框、发送按钮、消息列表、角色判别正则、顶部岗位栏 |

每个适配器都是一份 `Record<JobSource, Adapter>`，新增站点时补一份配置并登记到 `JOB_SOURCES` 即可。

## 岗位 ID

必须跨站唯一，三站都可能有相同的纯数字 ID：

- BOSS：沿用历史规则，直接取 `/job_detail/<id>` 的值（如 `abc123.html`），已入库的数据不受影响
- 猎聘：`liepin-<id>`，企业页 `/job/<id>.shtml` 与猎头页 `/a/<id>.shtml` 都归一
- 智联：`zhilian-<id>`，新版 `/jobdetail/<id>.htm` 与老版 `jobs.zhaopin.com/<id>.htm` 都归一

来源值写入 `jobs.source`（`boss` / `liepin` / `zhilian`，默认 `boss`），桌面端与侧边栏据此显示来源角标。

## 页面覆盖范围

| 站点 | 详情页 | 列表页 |
|---|---|---|
| BOSS | `/job_detail/*` | `/web/geek/job*`、`/web/geek/recommend*`、`/c*/*` |
| 猎聘 | `/job/*.shtml`、`/a/*.shtml` | `/zhaopin/*` |
| 智联 | `/jobdetail/*.htm`、`jobs.zhaopin.com/*.htm` | `/jobs/*`、`/sou/*`、`sou.zhaopin.com/*` |

## 维护：抓不到字段时

1. 在详情页打开扩展侧边栏 → 「诊断」。`diagnose()` 会列出当前来源的选择器命中数与高频 class。
2. 按高频 class 调整 `extract.ts` 里对应站点的选择器（越靠前优先级越高），或补到 `descriptionBlocks` 做多段落拼接。
3. 列表页卡片失效时对照 `list-adapter.ts` 的 `cardSelectors` / `linkSelector`，必要时补 `fallbackCardSelector` 的模糊匹配。
4. 沟通页消息方向判错时调 `chat-adapter.ts` 的 `selfClassRe` / `hrClassRe`；时间戳与系统提示由 `systemClassRe` 过滤。
5. 改完跑 `pnpm test`（`lib/jobdesk/*.test.ts` 里有三站的 DOM fixture）与 `pnpm build`。
