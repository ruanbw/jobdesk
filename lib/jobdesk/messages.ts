import type { JobInfo } from './extract.ts';

export interface GetResumeMessage {
  type: 'GET_RESUME';
}

export interface DiagnoseMessage {
  type: 'DIAGNOSE';
}

export interface GetJobInfoMessage {
  type: 'GET_JOB_INFO';
}

export interface JobInfoUpdatedMessage {
  type: 'JOB_INFO_UPDATED';
}

export type ContentMessage = GetJobInfoMessage | GetResumeMessage | DiagnoseMessage;
export type PanelMessage = JobInfoUpdatedMessage;

export type { JobInfo };

// 详情页判定覆盖 BOSS / 猎聘 / 智联三站，规则集中在 sources.ts。
export { isJobDetailUrl } from './sources.ts';
