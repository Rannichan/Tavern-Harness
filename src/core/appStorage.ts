import { Capacitor, registerPlugin } from '@capacitor/core';

/** Android 系统口径的应用数据 / 缓存 / 更新安装包占用（字节）。 */
export interface NativeAppStorageStats {
  dataBytes: number;
  cacheBytes: number;
  updatePackageBytes: number;
}

interface AppStoragePlugin {
  getStats(): Promise<NativeAppStorageStats>;
}

let appStoragePlugin: AppStoragePlugin | null = null;

/**
 * 读取原生端递归统计的应用目录大小。Android 上它与系统「应用信息」的
 * 数据 / 缓存口径一致；其他平台返回 null，继续使用本地服务的统计。
 */
export async function getAndroidAppStorageStats(): Promise<NativeAppStorageStats | null> {
  if (Capacitor.getPlatform() !== 'android') return null;
  try {
    appStoragePlugin ??= registerPlugin<AppStoragePlugin>('AppStorage');
    return await appStoragePlugin.getStats();
  } catch {
    return null;
  }
}
