// 测试用的 `wxt/browser` 替身：内存版 storage.local + onChanged。
// 语义按 chrome.storage 来：get 对象形式回默认值、set 先落盘后发事件、
// remove/clear 也发事件、存取经深拷贝（Chrome 本就是序列化语义，
// 按引用存取会掩盖「改了对象没 set」之类的问题）。
const data = new Map();
const listeners = new Set();

function clone(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function emitChanges(changes) {
  for (const listener of listeners) listener(changes, 'local');
}

export const browser = {
  storage: {
    local: {
      async get(keys) {
        if (keys === null || keys === undefined) return clone(Object.fromEntries(data));
        if (typeof keys === 'string') {
          return data.has(keys) ? { [keys]: clone(data.get(keys)) } : {};
        }
        if (Array.isArray(keys)) {
          const out = {};
          for (const key of keys) if (data.has(key)) out[key] = clone(data.get(key));
          return out;
        }
        if (typeof keys === 'object') {
          // chrome.storage.get({key: default})：缺失的键回默认值
          const out = {};
          for (const [key, def] of Object.entries(keys)) {
            out[key] = data.has(key) ? clone(data.get(key)) : clone(def);
          }
          return out;
        }
        return {};
      },
      async set(items) {
        const changes = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: clone(data.get(key)), newValue: clone(value) };
          data.set(key, clone(value));
        }
        emitChanges(changes);
      },
      async remove(keys) {
        const changes = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (data.has(key)) {
            changes[key] = { oldValue: clone(data.get(key)), newValue: undefined };
            data.delete(key);
          }
        }
        if (Object.keys(changes).length > 0) emitChanges(changes);
      },
      async clear() {
        const changes = {};
        for (const [key, value] of data) {
          changes[key] = { oldValue: clone(value), newValue: undefined };
        }
        data.clear();
        if (Object.keys(changes).length > 0) emitChanges(changes);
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
  return clone(data.get(key));
}

/** 直接写某个键（不触发 onChanged），用于铺初始状态 */
export function __seedStorage(key, value) {
  data.set(key, clone(value));
}
