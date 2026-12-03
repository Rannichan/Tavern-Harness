/**
 * 技能写出的 HTML 预览的响应头策略。
 *
 * 预览文件是技能代码写出来的，按不可信内容对待：在「新标签页打开」时它就是
 * 一个顶级文档，不加限制就能以同源身份读 IndexedDB、调本地 API。附加
 * `sandbox` 后脚本照常运行、`$display` 的 postMessage 照常工作，但文档变成
 * opaque origin，碰不到同源存储。
 *
 * iframe 场景本来就带等价的 sandbox 属性，两边叠加后是同一组权限，行为不变。
 */

/** 与 FileDisplayModal 中 iframe 的 sandbox 属性保持一致。 */
export const PREVIEW_SANDBOX_POLICY = 'sandbox allow-scripts allow-pointer-lock';

/** 只对 HTML 文档生效；图片、脚本等子资源保持原样。 */
export function previewSecurityHeaders(path: string): Record<string, string> {
  return /\.html?$/i.test(path) ? { 'Content-Security-Policy': PREVIEW_SANDBOX_POLICY } : {};
}
