/**
 * 品牌改名（boss → JobDesk）后的一次性键名迁移。
 *
 * Chrome 的 storage 按字符串键存，改名后新键是空的。这里把旧键里的数据搬到新键，
 * 搬完删掉旧键，用户已有的设置、排雷规则、待同步队列都不会丢。
 */
import { browser } from 'wxt/browser';

const migrated = new Set<string>();

export async function migrateKey(key: string, legacy: string): Promise<void> {
  if (migrated.has(key)) return;
  migrated.add(key);

  const stored = await browser.storage.local.get([key, legacy]);
  if (stored[legacy] === undefined) return;

  if (stored[key] === undefined) {
    await browser.storage.local.set({ [key]: stored[legacy] });
  }
  await browser.storage.local.remove(legacy);
}
