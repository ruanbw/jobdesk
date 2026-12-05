/** 从岗位详情页 URL 取稳定的岗位 id：/job_detail/<id>.html */
export function jobId(url: string): string {
  const match = /\/job_detail\/([^/?#]+)/.exec(url);
  return match?.[1] ?? url;
}
