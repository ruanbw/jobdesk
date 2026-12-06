import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'JobDesk · 求职台',
    description: '求职工作台：岗位匹配、打招呼语、智能回复与进度看板',
    permissions: ['sidePanel', 'storage', 'alarms'],
    host_permissions: ['*://*.zhipin.com/*', 'http://127.0.0.1/*'],
    action: { default_title: 'boss' },
  },
});
