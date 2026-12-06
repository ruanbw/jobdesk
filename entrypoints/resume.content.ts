import type { ContentMessage } from '@/lib/jobdesk/messages.ts';
import { extractResume } from '@/lib/jobdesk/resume.ts';

export default defineContentScript({
  matches: ['*://*.zhipin.com/web/geek/resume*', '*://*.zhipin.com/geek/resume*'],
  runAt: 'document_idle',
  main() {
    // 面板点“同步简历”时才来问，只读不写；存储由面板统一负责
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if ((message as ContentMessage | undefined)?.type !== 'GET_RESUME') return;
      sendResponse(extractResume());
    });
  },
});
