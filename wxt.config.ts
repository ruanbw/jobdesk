import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: ({ browser }) => ({
    name: 'JobDesk · 求职台',
    description: '求职工作台：BOSS直聘 / 猎聘 / 智联招聘 的岗位匹配、打招呼语、智能回复与进度看板',
    permissions: ['sidePanel', 'storage', 'alarms'],
    host_permissions: [
      '*://*.zhipin.com/*',
      '*://*.liepin.com/*',
      '*://*.zhaopin.com/*',
      'http://127.0.0.1/*',
      // 用户在设置页手填 localhost 时没有这条权限会连不上（语义等价 127.0.0.1）
      'http://localhost/*',
      // 归一化层允许的第三种回环写法（::1），同样需要权限才能发出请求
      'http://[::1]/*',
    ],
    action: { default_title: 'JobDesk · 求职台' },
    // Firefox 需要显式扩展 ID（MV3 硬性要求；MV2 缺了它会随安装路径变化，AMO 更新拿不到稳定标识）。
    // 只给 Firefox，避免 Chrome 报「Unrecognized manifest key」。
    ...(browser === 'firefox'
      ? { browser_specific_settings: { gecko: { id: 'jobdesk@ruanbw.com' } } }
      : {}),
  }),
});
