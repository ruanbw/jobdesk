// 测试用的 `wxt/browser` 替身：内存版 storage.local + onChanged，
// 语义按 chrome.storage 来（get 只回存在的键、set 触发变更事件）。
const data = new Map();
const listeners = new Set();

function emit(key, oldValue, newValue) {
  const changes = { [key]: { oldValue, newValue } };
  for (const listener of listeners) listener(changes, 'local');
}

export const browser = {
  storage: {
    local: {
      async get(keys) {
        if (keys === null || keys === undefined) return Object.fromEntries(data);
        if (typeof keys === 'string') {
          return data.has(keys) ? { [keys]: data.get(keys) } : {};
        }
        if (Array.isArray(keys)) {
          const out = {};
          for (const key of keys) if (data.has(key)) out[key] = data.get(key);
          return out;
        }
        return {};
      },
      async set(items) {
        for (const [key, value] of Object.entries(items)) {
          emit(key, data.get(key), value);
          data.set(key, value);
        }
      },
      async remove(keys) {
        for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key);
      },
      async clear() {
        data.clear();
      },
    },
    onChanged: {
      addListener(listener) {
        listeners.add(listener);
      },
      removeListener(listener) {
        listeners.delete(listener);
      },
    },
  },
};

/** 清空存储与监听器，避免用例之间互相污染 */
export function __resetBrowserStub() {
  data.clear();
  listeners.clear();
}

/** 直接读某个键，用于断言落盘内容 */
export function __storageValue(key) {
  return data.get(key);
}

/** 直接写某个键（不触发 onChanged），用于铺初始状态 */
export function __seedStorage(key, value) {
  data.set(key, value);
}
