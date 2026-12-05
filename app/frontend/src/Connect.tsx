import { Card, SectionTitle } from './ui'

interface Props {
  connection: Record<string, string | undefined>
}

export default function Connect({ connection }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-muted">
        扩展默认连 http://127.0.0.1:7382，不需要 token；对不上时改扩展选项里的地址。
      </p>

      <Card>
        <SectionTitle>接口</SectionTitle>
        <dl className="grid grid-cols-[92px_1fr] gap-x-4 gap-y-2 text-[13px]">
          <dt className="text-muted">接口地址</dt>
          <dd>{connection.baseUrl}</dd>
          <dt className="text-muted">数据库</dt>
          <dd className="break-all font-mono text-[12.5px]">{connection.dbPath}</dd>
        </dl>
      </Card>

      <Card>
        <SectionTitle>目录</SectionTitle>
        <dl className="grid grid-cols-[92px_1fr] gap-x-4 gap-y-2 text-[13px]">
          <dt className="text-muted">配置</dt>
          <dd className="break-all font-mono text-[12.5px]">~/.boss（providers.json / settings.json）</dd>
          <dt className="text-muted">pi</dt>
          <dd className="break-all font-mono text-[12.5px]">~/.boss/.pi（models.json / mcp.json / skills）</dd>
          <dt className="text-muted">会话</dt>
          <dd className="break-all font-mono text-[12.5px]">~/.boss/conversations/&lt;id&gt;/</dd>
        </dl>
      </Card>
    </div>
  )
}
