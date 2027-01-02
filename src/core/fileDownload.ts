import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

// ============================================================
// 文件下载（支持用户选择保存位置与文件名）
// 返回：'saved' 已保存到用户选择的位置；'downloaded' 已下载到默认目录；
//       'canceled' 用户取消（不产生任何文件）
// ============================================================

export type SaveResult = 'saved' | 'downloaded' | 'canceled';

function isIosNative(): boolean {
  return Capacitor.getPlatform() === 'ios';
}

function safeExportFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.slice(0, 140) || 'tavern-harness-export';
}

function isShareCanceled(error: unknown): boolean {
  return /cancel/i.test(error instanceof Error ? error.message : String(error));
}

/**
 * iOS 没有浏览器下载目录，`.download` 链接在 WKWebView 中也不会自动保存。
 * 改为写入 App 缓存目录，再弹出系统分享面板（可「存储到文件」、隔空投送、发送给其他 App）。
 * 分享完成后删除缓存副本，避免导出的数据长期留在 Cache 中。
 */
async function shareCachedFile(fileName: string, title: string): Promise<SaveResult> {
  try {
    const { uri } = await Filesystem.getUri({ directory: Directory.Cache, path: fileName });
    await Share.share({ files: [uri], title });
    return 'saved';
  } catch (error) {
    if (isShareCanceled(error)) return 'canceled';
    throw error;
  } finally {
    await Filesystem.deleteFile({ directory: Directory.Cache, path: fileName }).catch(() => undefined);
  }
}

async function saveTextFileOnIos(content: string, suggestedName: string): Promise<SaveResult> {
  const fileName = safeExportFileName(suggestedName);
  await Filesystem.writeFile({
    path: fileName,
    data: content,
    directory: Directory.Cache,
    encoding: Encoding.UTF8,
  });
  return shareCachedFile(fileName, fileName);
}

/**
 * 让 iOS 通过原生下载 + 分享面板保存一个 URL 对应的文件。
 * 非 iOS 返回 null，调用方继续使用浏览器下载。
 */
export async function saveUrlFileOnIos(url: string, suggestedName: string): Promise<SaveResult | null> {
  if (!isIosNative()) return null;
  const fileName = safeExportFileName(suggestedName);
  await Filesystem.downloadFile({
    url: new URL(url, window.location.origin).toString(),
    path: fileName,
    directory: Directory.Cache,
  });
  return shareCachedFile(fileName, fileName);
}

async function pickSaveFileHandle(suggestedName: string): Promise<FileSystemFileHandle | 'canceled' | null> {
  // 仅在安全上下文（localhost / https）下可用
  if (typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker !== 'function') {
    return null;
  }
  try {
    return await (window as unknown as {
      showSaveFilePicker: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<FileSystemFileHandle>;
    }).showSaveFilePicker({
      suggestedName,
      types: [
        {
          description: 'Text Files',
          accept: { 'text/plain': ['.txt', '.json', '.md', '.csv', '.log'] },
        },
      ],
    });
  } catch (e) {
    // 用户主动取消（Esc / 点取消）→ 不产生任何文件
    if ((e as Error).name === 'AbortError') return 'canceled';
    // 其余异常（如浏览器不支持）→ 回退默认下载目录
    return null;
  }
}

/** 保存文本内容：iOS 使用系统分享面板；其他平台优先调用「另存为」对话框，
 *  不可用时回退为浏览器默认下载目录。用户取消时不产生任何文件。 */
export async function saveTextFile(content: string, mime: string, suggestedName: string): Promise<SaveResult> {
  if (isIosNative()) return saveTextFileOnIos(content, suggestedName);

  const handle = await pickSaveFileHandle(suggestedName);
  if (handle === 'canceled') return 'canceled';
  if (handle) {
    try {
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return 'saved';
    } catch (e) {
      // 写入失败（如权限被拒）→ 回退默认下载
      console.warn('saveTextFile: File System Access API 写入失败，回退下载', e);
    }
  }
  // 回退：浏览器默认下载目录 + 建议文件名
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
  return 'downloaded';
}

/** 保存 JSON 对象为文件（便于各导出入口统一调用） */
export function saveJsonFile(payload: unknown, suggestedName: string): Promise<SaveResult> {
  return saveTextFile(JSON.stringify(payload, null, 2), 'application/json', suggestedName);
}
