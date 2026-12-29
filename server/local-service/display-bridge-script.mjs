// 图片可能需要在宿主侧读取、校验并写入消息存储，给异步提交留出更宽裕的时间。
export const DISPLAY_SUBMIT_TIMEOUT_MS = 30000;
export const TAVERN_DISPLAY_BRIDGE_SCRIPT = `<script data-tavern-display-bridge>
(() => {
  const REQUEST_TYPE = 'tavern-harness:submit-user-message';
  const RESULT_TYPE = 'tavern-harness:submit-user-message-result';
  const TIMEOUT_MS = ${DISPLAY_SUBMIT_TIMEOUT_MS};
  const pending = new Map();
  let sequence = 0;

  function normalizeSubmission(input) {
    if (typeof input === 'string') {
      const text = input.trim();
      return text ? { text, images: [] } : null;
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    if (input.text !== undefined && typeof input.text !== 'string') return null;
    if (input.images !== undefined && !Array.isArray(input.images)) return null;
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    const images = input.images ?? [];
    if (images.some((image) => !(image instanceof Blob))) return null;
    if (!text && images.length === 0) return null;
    return { text, images };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== RESULT_TYPE) return;
    const request = pending.get(event.data.requestId);
    if (!request) return;
    pending.delete(event.data.requestId);
    clearTimeout(request.timer);
    request.resolve(event.data.accepted === true);
  });

  const api = Object.freeze({
    submitUserMessage(input) {
      const normalized = normalizeSubmission(input);
      if (!normalized || window.parent === window) return Promise.resolve(false);
      const { text, images } = normalized;
      const requestId = 'display-' + Date.now() + '-' + (++sequence);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          resolve(false);
        }, TIMEOUT_MS);
        pending.set(requestId, { resolve, timer });
        const payload = { type: REQUEST_TYPE, requestId, message: text };
        if (images.length > 0) payload.images = images.slice();
        try {
          window.parent.postMessage(payload, '*');
        } catch {
          pending.delete(requestId);
          clearTimeout(timer);
          resolve(false);
        }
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
const BRIDGE_SCRIPT_PATTERN = /<script\b[^>]*\bdata-tavern-display-bridge\b[^>]*>[\s\S]*?<\/script\s*>/gi;

export function injectTavernDisplayBridge(html) {
    // HTML 可能是从旧页面保存下来的，或由测试夹具带进一份旧 bridge。
    // 受管脚本必须替换为当前版本，不能因为带有标记就跳过注入。
    let replaced = false;
    const withCurrentBridge = html.replace(BRIDGE_SCRIPT_PATTERN, () => {
        if (replaced) return '';
        replaced = true;
        return TAVERN_DISPLAY_BRIDGE_SCRIPT;
    });
    if (replaced) return withCurrentBridge;

    // 放在 <head> 开始位置，保证页面自己的脚本没有机会先定义 window.tavern。
    const headStart = html.search(/<head\b[^>]*>/i);
    if (headStart >= 0) {
        const headOpenEnd = html.indexOf('>', headStart);
        return `${html.slice(0, headOpenEnd + 1)}${TAVERN_DISPLAY_BRIDGE_SCRIPT}${html.slice(headOpenEnd + 1)}`;
    }
    return `${TAVERN_DISPLAY_BRIDGE_SCRIPT}${html}`;
}
