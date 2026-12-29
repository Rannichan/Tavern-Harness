package com.rannichan.tavernharness;

import android.content.Context;
import android.os.Environment;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;

/**
 * 统计 App 实际占用的存储空间，口径与 Android 系统「应用信息」一致：
 * data 不含 cache / code_cache，cache 单独返回；另外返回应用内更新下载的 APK 大小。
 * 目录遍历放在后台线程，避免大目录阻塞主线程。
 */
@CapacitorPlugin(name = "AppStorage")
public class AppStoragePlugin extends Plugin {

    @PluginMethod
    public void getStats(PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("The application context is unavailable", "STORAGE_STATS_FAILED");
            return;
        }
        new Thread(() -> {
            try {
                File cacheDir = context.getCacheDir();
                File codeCacheDir = context.getCodeCacheDir();
                File externalCacheDir = context.getExternalCacheDir();
                Set<String> excluded = new HashSet<>();
                addPath(excluded, cacheDir);
                addPath(excluded, codeCacheDir);
                addPath(excluded, externalCacheDir);

                long internalDataBytes = directoryBytes(context.getDataDir(), excluded);
                long externalFilesBytes = directoryBytes(context.getExternalFilesDir(null), new HashSet<>());
                long cacheBytes = directoryBytes(cacheDir, new HashSet<>())
                    + directoryBytes(codeCacheDir, new HashSet<>())
                    + directoryBytes(externalCacheDir, new HashSet<>());

                long updatePackageBytes = 0L;
                File downloadsRoot = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (downloadsRoot != null) {
                    File apk = new File(new File(downloadsRoot, "updates"), "tavern-harness-update.apk");
                    if (apk.isFile()) {
                        updatePackageBytes = apk.length();
                    }
                }

                JSObject result = new JSObject();
                result.put("dataBytes", internalDataBytes + externalFilesBytes);
                result.put("cacheBytes", cacheBytes);
                result.put("updatePackageBytes", updatePackageBytes);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Cannot calculate app storage usage", "STORAGE_STATS_FAILED", error);
            }
        }, "tavern-storage-stats").start();
    }

    private static void addPath(Set<String> paths, File file) {
        if (file != null) {
            paths.add(file.getAbsolutePath());
        }
    }

    private static long directoryBytes(File root, Set<String> excludedPaths) {
        if (root == null) {
            return 0L;
        }
        String rootPath = root.getAbsolutePath();
        if (excludedPaths.contains(rootPath)) {
            return 0L;
        }
        String rootCanonical;
        try {
            rootCanonical = root.getCanonicalPath();
        } catch (IOException error) {
            return 0L;
        }
        long total = 0L;
        ArrayDeque<File> stack = new ArrayDeque<>();
        stack.push(root);
        while (!stack.isEmpty()) {
            File current = stack.pop();
            File[] entries = current.listFiles();
            if (entries == null) {
                continue;
            }
            for (File entry : entries) {
                String path = entry.getAbsolutePath();
                if (excludedPaths.contains(path)) {
                    continue;
                }
                if (entry.isDirectory()) {
                    try {
                        String canonical = entry.getCanonicalPath();
                        if (canonical.equals(rootCanonical) || canonical.startsWith(rootCanonical + File.separator)) {
                            stack.push(entry);
                        }
                    } catch (IOException error) {
                        // 目录在遍历时消失或不可访问：跳过。
                    }
                } else if (entry.isFile()) {
                    total += entry.length();
                }
            }
        }
        return total;
    }
}
