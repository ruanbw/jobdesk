import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'boss',
    permissions: ['sidePanel', 'storage', 'alarms'],
    host_permissions: ['*://*.zhipin.com/*', 'http://127.0.0.1/*'],
    action: { default_title: 'boss' },
  },
});
