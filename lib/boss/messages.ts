import type { JobInfo } from './extract.ts';

/** 侧边栏 → 简历页内容脚本：请求当前在线简历 */
export interface GetResumeMessage {
  type: 'GET_RESUME';
}

/** 侧边栏 → 内容脚本：抓取诊断（各选择器命中数 + 页面主要 class） */
export interface DiagnoseMessage {
  type: 'DIAGNOSE';
}

/** 侧边栏 → 内容脚本：请求当前页面的岗位信息 */
export interface GetJobInfoMessage {
  type: 'GET_JOB_INFO';
}

/** 内容脚本 → 侧边栏：DOM 变化后重新抓取成功，通知面板刷新 */
export interface JobInfoUpdatedMessage {
  type: 'JOB_INFO_UPDATED';
}

export type ContentMessage = GetJobInfoMessage | GetResumeMessage | DiagnoseMessage;
export type PanelMessage = JobInfoUpdatedMessage;

export type { JobInfo };

/** BOSS 直聘岗位详情页，如 https://www.zhipin.com/job_detail/xxxx.html */
export const JOB_DETAIL_URL = /^https?:\/\/([a-z0-9-]+\.)*zhipin\.com\/job_detail\//i;

export const isJobDetailUrl = (url?: string) => (url ? JOB_DETAIL_URL.test(url) : false);
