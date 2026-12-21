export const DISPLAY_SUBMIT_TIMEOUT_MS = 10000;
export const TAVERN_DISPLAY_BRIDGE_SCRIPT = `<script data-tavern-display-bridge>
(() => {
  const REQUEST_TYPE = 'tavern-harness:submit-user-message';
  const RESULT_TYPE = 'tavern-harness:submit-user-message-result';
  const TIMEOUT_MS = ${DISPLAY_SUBMIT_TIMEOUT_MS};
  const pending = new Map();
  let sequence = 0;

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== RESULT_TYPE) return;
    const request = pending.get(event.data.requestId);
    if (!request) return;
    pending.delete(event.data.requestId);
    clearTimeout(request.timer);
    request.resolve(event.data.accepted === true);
  });

  const api = Object.freeze({
    submitUserMessage(message) {
      const text = typeof message === 'string' ? message.trim() : '';
      if (!text || window.parent === window) return Promise.resolve(false);
      const requestId = 'display-' + Date.now() + '-' + (++sequence);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          resolve(false);
        }, TIMEOUT_MS);
        pending.set(requestId, { resolve, timer });
        window.parent.postMessage({ type: REQUEST_TYPE, requestId, message: text }, '*');
      });
    },
  });

  Object.defineProperty(window, 'tavern', {
    value: api,
    configurable: false,
    enumerable: true,
    writable: false,
  });
})();
</script>`;
export function injectTavernDisplayBridge(html) {
    if (html.includes('data-tavern-display-bridge'))
        return html;
    const headEnd = html.search(/<\/head\s*>/i);
    if (headEnd >= 0) {
        return `${html.slice(0, headEnd)}${TAVERN_DISPLAY_BRIDGE_SCRIPT}${html.slice(headEnd)}`;
    }
    return `${TAVERN_DISPLAY_BRIDGE_SCRIPT}${html}`;
}
