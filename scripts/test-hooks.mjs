// node --test 的解析钩子：把 WXT 的虚拟模块与 tsconfig 的 `@/` 别名接到真实文件，
// 让 lib/ 下的纯逻辑模块可以脱开浏览器与打包器直接跑单测。
import { registerHooks } from 'node:module';

const projectRoot = new URL('..', import.meta.url);
const browserStub = new URL('./test-support/browser-stub.mjs', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'wxt/browser') {
      return { url: browserStub, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(specifier.slice(2), projectRoot).href, context);
    }
    return nextResolve(specifier, context);
  },
});
