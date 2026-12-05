import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'boss',
    permissions: ['sidePanel', 'storage'],
    host_permissions: ['*://*.zhipin.com/*'],
    action: { default_title: 'boss' },
  },
});
