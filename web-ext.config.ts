import { defineWebExtConfig } from 'wxt';

// 开发时不自动拉起 Chrome（不然每次 pnpm dev / 重启都会弹一个调试窗口）。
// 扩展装在自己的 Chrome 里，改完代码由自己刷新。
export default defineWebExtConfig({
  disabled: true,
});
