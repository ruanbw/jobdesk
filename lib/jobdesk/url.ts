export function jobId(url: string): string {
  const match = /\/job_detail\/([^/?#]+)/.exec(url);
  return match?.[1] ?? url;
}
