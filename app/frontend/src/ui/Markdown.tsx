import { isValidElement, memo, useEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { cn } from './index'
import { IconCheck, IconCopy } from './icons'

const REMARK_PLUGINS = [remarkGfm]

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children)
  return ''
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="my-2.5 overflow-hidden rounded-xl bg-surface">
      <div className="flex items-center justify-between px-3.5 py-2 text-[12px] text-muted">
        <span className="font-mono lowercase">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] text-muted transition-colors hover:bg-surface2 hover:text-body"
        >
          {copied ? <IconCheck size={12} className="text-success" /> : <IconCopy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 pb-3.5 pt-0.5 font-mono text-[13px] leading-[1.6] text-body">
        <code>{code}</code>
      </pre>
    </div>
  )
}

const COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2 mt-4 text-[18px] font-semibold tracking-[-0.02em] text-body first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-1.5 mt-4 text-[16px] font-semibold tracking-[-0.015em] text-body first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-3.5 text-[14.5px] font-semibold text-body first:mt-0">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-3 text-[14px] font-semibold text-body2 first:mt-0">{children}</h4>
  ),
  h5: ({ children }) => (
    <h5 className="mb-1 mt-2.5 text-[13.5px] font-semibold text-body2 first:mt-0">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="mb-1 mt-2.5 text-[13px] font-semibold text-muted first:mt-0">{children}</h6>
  ),
  p: ({ children }) => <p className="my-2 leading-[1.75] text-body first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => (
    <ul className="my-2 flex list-disc flex-col gap-1.5 pl-5 marker:text-muted/80">{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="my-2 flex list-decimal flex-col gap-1.5 pl-5 marker:text-muted/80">
      {children}
    </ol>
  ),
  li: ({ children, className }) => (
    <li className={cn('leading-[1.7] text-body', className?.includes('task-list-item') && 'list-none -ml-5 flex items-start gap-2')}>
      {children}
    </li>
  ),
  input: ({ type, checked, ...rest }) =>
    type === 'checkbox' ? (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        readOnly
        className="mt-1.5 h-3.5 w-3.5 shrink-0 accent-accent"
        {...rest}
      />
    ) : (
      <input type={type} {...rest} />
    ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-accent/45 pl-3.5 text-[13.5px] leading-[1.7] text-body2">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 h-px border-0 bg-line/70" />,
  strong: ({ children }) => <strong className="font-semibold text-body">{children}</strong>,
  del: ({ children }) => <del className="text-muted line-through">{children}</del>,
  img: ({ src, alt }) => {
    // 远程图片默认不加载：模型可能在回答里埋跟踪像素（分析陌生 JD 是提示注入高发面），
    // 加载即向第三方泄露 IP/UA/时间。用户自己上传的图片走 data:，不受影响。
    const srcText = typeof src === 'string' ? src : ''
    if (srcText.startsWith('data:image/') || srcText.startsWith('blob:')) {
      return <img src={srcText} alt={alt ?? ''} loading="lazy" className="my-2 max-w-full rounded-xl" />
    }
    return (
      <span className="my-2 flex items-center gap-1.5 rounded-lg bg-surface2/70 px-2.5 py-1.5 text-[12px] text-muted" title={srcText}>
        <span>远程图片已拦截{alt ? `：${alt}` : ''}</span>
      </span>
    )
  },
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-accent underline decoration-accent/40 underline-offset-[3px] transition-colors hover:text-accent-hover hover:decoration-accent"
    >
      {children}
    </a>
  ),
  pre: ({ children }) => {
    const child = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null
    const langMatch = child?.props.className?.match(/language-([\w-]+)/)
    const code = extractText(child?.props.children ?? children).replace(/\n$/, '')
    return <CodeBlock lang={langMatch?.[1] ?? ''} code={code} />
  },
  code: ({ className, children }) => (
    <code className={cn('rounded-md bg-surface2/85 px-1.5 py-[1px] font-mono text-[0.88em] text-body', className)}>
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-xl bg-surface">
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b border-line/80">{children}</thead>,
  tbody: ({ children }) => <tbody className="divide-y divide-line/55">{children}</tbody>,
  tr: ({ children }) => <tr className="transition-colors hover:bg-surface2/45">{children}</tr>,
  th: ({ children, style }) => (
    <th style={style} className="px-3.5 py-2.5 font-semibold text-body">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="px-3.5 py-2 text-body2">
      {children}
    </td>
  ),
}

const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn('min-w-0 break-words text-[14px]', className)}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
})

export default Markdown
