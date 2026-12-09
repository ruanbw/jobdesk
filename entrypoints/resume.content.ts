import type { ContentMessage } from '@/lib/jobdesk/messages.ts';
import { extractResume, isResumeUrl } from '@/lib/jobdesk/resume.ts';

export default defineContentScript({
  // 整站注入 + 脚本内守门：SPA 内从其它页切到简历路由不会重新注入声明式脚本，
  // 只匹配导航时 URL 的旧写法在 SPA 进入简历页后永远收不到消息（与详情/聊天脚本一致）
  matches: ['*://*.zhipin.com/*'],
  runAt: 'document_idle',
  main() {
    // 面板点“同步简历”时才来问，只读不写；存储由面板统一负责
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if ((message as ContentMessage | undefined)?.type !== 'GET_RESUME') return;
      if (!isResumeUrl(location.href)) {
        sendResponse(undefined);
        return;
      }
      sendResponse(extractResume());
    });
  },
});
