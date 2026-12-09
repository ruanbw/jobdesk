// 测试用的 DOM 环境：linkedom 提供解析与查询能力，另外把 node 里缺的两样补上
// （getComputedStyle / location），让 extract.ts、resume.ts 这类直接读 document 的模块能跑。
//
// 已知保真度边界：linkedom 的 innerText 仍包含 display:none 子树的文本（与真实浏览器
// 不同），依赖 innerText 长度打分的逻辑（如 extract.ts 的 largestTextBlock）在桩里测
// 不出隐藏模板块的干扰；依赖 getComputedStyle 的逻辑已 honor 行内样式/hidden 类。
// 隐藏语义敏感的用例请同时保留真浏览器冒烟（CI 只跑扩展构建，不跑真实站点）。
import { parseHTML } from 'linkedom';

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
  'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
  'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

interface DomOptions {
  url?: string;
}

/** 把 linkedom 的文档挂到 globalThis，模拟 content script 的运行环境 */
export function installDom(html: string, { url = 'https://www.zhipin.com/job_detail/abc123.html' }: DomOptions = {}) {
  const { document, window } = parseHTML(html);

  // SAFETY: linkedom 的 Document 实现覆盖本项目用到的子集（querySelector、innerText、
  // dataset、closest 等），但类型声明与 DOM 库的完整接口不一致，只能断言。
  const domDocument = document as unknown as Document;
  // SAFETY: 同上，linkedom 的 window 覆盖断言所需接口，与 DOM 库 Window 类型不完全一致。
  const domWindow = window as unknown as Window & typeof globalThis;

  globalThis.document = domDocument;
  globalThis.window = domWindow;
  // SAFETY: linkedom 的 window 上确实导出了 Node 构造函数（含 TEXT_NODE），类型声明未体现在 Window 上。
  globalThis.Node = (window as unknown as { Node: typeof Node }).Node;
  Object.defineProperty(globalThis, 'location', { value: { href: url }, writable: true, configurable: true });
  // SAFETY: node 没有样式系统，这里用 UA 默认的块级/行内规则替代，只覆盖本仓库断言所需的两项。
  // 但行内样式和 Tailwind 的 hidden 类要按真实语义生效：否则 fixture 里 display:none
  // 的隐藏子树永远能走进「可见」分支，测试绿了线上反着走（resume.ts 靠这个跳过隐藏区）。
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = (el: Element) => {
    const styleAttr = el.getAttribute('style') ?? '';
    const inlineDisplay = /display\s*:\s*([a-z-]+)/i.exec(styleAttr)?.[1];
    const inlineVisibility = /visibility\s*:\s*([a-z-]+)/i.exec(styleAttr)?.[1];
    const classHidden = typeof el.className === 'string' && /(?:^|\s)hidden(?:\s|$)/.test(el.className);
    return {
      display: inlineDisplay ?? (classHidden ? 'none' : BLOCK_TAGS.has(el.tagName) ? 'block' : 'inline'),
      visibility: inlineVisibility ?? 'visible',
    };
  };

  return { document, window };
}
