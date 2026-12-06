// 测试用的 DOM 环境：linkedom 提供解析与查询能力，另外把 node 里缺的两样补上
// （getComputedStyle / location），让 extract.ts、resume.ts 这类直接读 document 的模块能跑。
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
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = (el: Element) => ({
    display: BLOCK_TAGS.has(el.tagName) ? 'block' : 'inline',
    visibility: 'visible',
  });

  return { document, window };
}
