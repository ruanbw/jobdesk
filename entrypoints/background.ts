export default defineBackground(() => {
  // 点击工具栏图标 → 直接在右侧打开侧边栏
  browser.sidePanel
    ?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('setPanelBehavior failed', err));
});
