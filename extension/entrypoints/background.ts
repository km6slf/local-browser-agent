import { checkHealth, DEFAULT_ENDPOINT } from '@/src/llm/health';
import { enablePanelOnActionClick } from '@/src/platform/browser';
import { API_KEY_KEY, ENDPOINT_KEY, type PanelRequest } from '@/src/messages';

export default defineBackground(() => {
  enablePanelOnActionClick().catch((e) => console.error('[strata] side panel behaviour', e));

  // The service worker owns the network call to Strata (host_permissions, no CORS).
  chrome.runtime.onMessage.addListener((msg: PanelRequest, _sender, sendResponse) => {
    if (msg?.type !== 'settings.test') return false;
    chrome.storage.local
      .get([ENDPOINT_KEY, API_KEY_KEY])
      .then((s) => checkHealth((s[ENDPOINT_KEY] as string) || DEFAULT_ENDPOINT, (s[API_KEY_KEY] as string) || ''))
      .then(sendResponse);
    return true; // async response
  });
});
