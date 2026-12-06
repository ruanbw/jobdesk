/**
 * 品牌改名（boss → JobDesk）后的一次性键名迁移。
 *
 * Chrome 的 storage 按字符串键存，改名后新键是空的。这里把旧键里的数据搬到新键，
 * 搬完删掉旧键，用户已有的设置、排雷规则、待同步队列都不会丢。
 */
import { browser } from 'wxt/browser';

// 进行中/已完成的迁移按 key 记忆：并发首调共享同一个 promise，避免第二个调用方
// 在第一个的 set 还没落盘时就读到空值（会把自定义 baseUrl 静默忽略）。
const migrations = new Map<string, Promise<void>>();

export function migrateKey(key: string, legacy: string): Promise<void> {
  const existing = migrations.get(key);
  if (existing) return existing;

  const task = (async () => {
    const stored = await browser.storage.local.get([key, legacy]);
    if (stored[legacy] === undefined) return;

    if (stored[key] === undefined) {
      await browser.storage.local.set({ [key]: stored[legacy] });
    }
    await browser.storage.local.remove(legacy);
  })();

  migrations.set(key, task);
  // 失败就把记忆清掉，下次调用重试（否则这个键在本次 SW 生命周期内永久跳过迁移）
  task.catch(() => migrations.delete(key));
  return task;
}
