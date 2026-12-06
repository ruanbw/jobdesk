---
version: 1
slug: "product-html"
primary_target: "product.html"
related_targets: []
---

# JobDesk 产品介绍页 · surface brief

- Target: `product.html`
- Mode: Persuade
- Audience: 正在 BOSS 直聘寻找工作的中文求职者
- Primary action: 获取 JobDesk（GitHub）
- Proof: `README.md`、真实功能名称与界面、`public/icon.svg`；无虚构评价或效果数据
- Constraints: 纯静态 HTML/CSS/原生 JavaScript；界面示例可用虚构演示内容，但必须有演示标注；不虚构商业证明。

## Direction contract

THESIS: 以一条岗位旅程为页面主线：从岗位匹配与招呼语，到阶段变化与本地看板，让访问者看见记录如何连续；拒绝把产品拆成互不相关的功能卡片阵列。

OWN-WORLD: 现有 JobDesk 深青世界——纸白底 `#f7f9f8`，浅灰绿面 `#ebf0ee`，深青墨与行动色 `#06525c`，界面强调 `#0d9488`；Urbanist 与系统中文字体，UI 全部为真实尺寸的内联 HTML，控件与阴影来自应用本身，不用插画、渐变字或毛玻璃。

STORY: 访问者理解 JobDesk 收住 BOSS 求职流程、两端共用本地数据、生成内容可核对后自己确认；并愿意前往 GitHub 获取。

FIRST VIEWPORT: `triptych` 首屏。左侧 h1 与一句话说明，中部 628×716 产品拼贴展示岗位记录、阶段旅程与进度看板，右侧 `获取 JobDesk` 按钮；拼贴每 2.8 秒在岗位旅程与沟通生成两组之间轮换，手机固定第一组。首屏唯一，下一屏不露出。

FORM: 7 个结构候选按产品贴合度排序后，选定第 3 位「岗位旅程」；本轮 surface roll 三个候选中第 2 位被锁定。 SEED REFERENCE: seed:764d6cc35bfbd0ba

SIGNATURE INTERACTION: 首屏产品拼贴轮换；岗位记录界面中的阶段按钮可切换记录状态，展示“一个岗位，一条完整记录”。

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
