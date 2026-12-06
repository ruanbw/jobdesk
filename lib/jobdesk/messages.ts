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

export const JOB_DETAIL_URL = /^https?:\/\/([a-z0-9-]+\.)*zhipin\.com\/job_detail\//i;

export const isJobDetailUrl = (url?: string) => (url ? JOB_DETAIL_URL.test(url) : false);
