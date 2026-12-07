/**
 * 岗位来源标记（桌面端）。
 *
 * 桌面端与浏览器扩展是两个独立的 Vite 工程，不共享源码目录，
 * 这里只保留界面需要的最小集合；抓取侧的来源规则在扩展的 lib/jobdesk/sources.ts。
 */
export type JobSource = 'boss' | 'liepin' | 'zhilian'

export interface JobSourceMeta {
  id: JobSource
  label: string
  short: string
  color: string
}

export const JOB_SOURCES: Record<JobSource, JobSourceMeta> = {
  boss: { id: 'boss', label: 'BOSS直聘', short: 'BOSS', color: '#00a6a6' },
  liepin: { id: 'liepin', label: '猎聘', short: '猎聘', color: '#e8590c' },
  zhilian: { id: 'zhilian', label: '智联招聘', short: '智联', color: '#1c5fdc' },
}

/** 未知 / 空来源按 BOSS 处理，与库里的列默认值保持一致 */
export function normalizeJobSource(value?: string | null): JobSource {
  const raw = (value ?? '').trim().toLowerCase()
  return raw === 'liepin' || raw === 'zhilian' ? raw : 'boss'
}

export function sourceMeta(value?: string | null): JobSourceMeta {
  return JOB_SOURCES[normalizeJobSource(value)]
}

/** 把 #rrggbb 与透明度转成 rgba()：角标用品牌色的浅底 + 描边 */
export function tintColor(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  if (![r, g, b].every((part) => Number.isFinite(part))) return `rgba(0, 0, 0, ${alpha})`
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
