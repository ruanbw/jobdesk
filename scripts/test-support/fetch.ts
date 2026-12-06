// 测试用的 fetch 替身：记录每次请求，由用例决定回什么或直接失败，
// 让 lib/api.ts 与 lib/jobdesk/outbox.ts 可以在 node 里跑（不需要真桌面端）。
export interface FetchCall {
  url: string;
  init: RequestInit;
}

type Handler = (call: FetchCall) => Response | Error | Promise<Response | Error>;

export interface InstalledFetch {
  calls: FetchCall[];
  restore(): void;
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

export function installFetch(handler: Handler): InstalledFetch {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    const result = await handler(call);
    if (result instanceof Error) throw result;
    return result;
  }) as typeof fetch;

  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

/** 把所有请求都当网络不通 */
export function offlineFetch(): InstalledFetch {
  return installFetch(() => new Error('fetch failed'));
}

/** 解析出 POST /api/... 的 JSON body，便于断言上报内容 */
export function bodyOf(call: FetchCall): Record<string, unknown> | undefined {
  if (!call.init.body) return undefined;
  const parsed: unknown = JSON.parse(String(call.init.body));
  // SAFETY: 本仓库的上报体都是 JSON 对象，数组/标量不会出现在这些接口里。
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
}
