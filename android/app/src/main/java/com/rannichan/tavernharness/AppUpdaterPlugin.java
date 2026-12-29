package com.rannichan.tavernharness;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/**
 * 应用内更新 Android 安装包：下载到应用专属目录后，交给系统安装界面。
 *
 * 安装 APK 仍需要用户在系统界面上确认（Android 的安全要求）；插件负责下载并
 * 调起安装界面，避免用户离开应用手动寻找文件。
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final String UPDATE_URL_PREFIX = "https://github.com/Rannichan/Tavern-Harness/releases/download/";
    private static final String PREFS_NAME = "tavern_updater";
    private static final String PREF_DOWNLOAD_ID = "downloadId";
    private static final long POLL_INTERVAL_MS = 300L;
    private static final int MAX_POLLS = 2000;
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        super.load();
        cleanupLeftoverUpdate();
    }

    /**
     * 插件在每次应用进程启动时加载：此时若还有更新安装包，要么更新已经装完，
     * 要么用户已经离开系统安装器。删除旧包并移除对应的 DownloadManager 记录，
     * 避免每次更新长期遗留约 170 MB 的文件。
     */
    private void cleanupLeftoverUpdate() {
        Context context = getContext();
        if (context == null) {
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long previousDownloadId = prefs.getLong(PREF_DOWNLOAD_ID, -1L);
        if (previousDownloadId >= 0L) {
            DownloadManager manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager != null) {
                try {
                    manager.remove(previousDownloadId);
                } catch (Exception ignored) {
                    // 记录可能已被系统清理，或服务暂时不可用；不影响删除文件。
                }
            }
            prefs.edit().remove(PREF_DOWNLOAD_ID).apply();
        }
        File downloadsRoot = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadsRoot == null) {
            return;
        }
        File apk = new File(new File(downloadsRoot, "updates"), "tavern-harness-update.apk");
        if (apk.exists()) {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith(UPDATE_URL_PREFIX) || !url.endsWith(".apk")) {
            call.reject("Invalid update download URL", "INVALID_URL");
            return;
        }

        Context context = getContext();
        if (!context.getPackageManager().canRequestPackageInstalls()) {
            if (getActivity() != null) {
                Intent settingsIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
                );
                getActivity().startActivity(settingsIntent);
            }
            call.reject("Allow this app to install updates, then try again.", "INSTALL_PERMISSION_REQUIRED");
            return;
        }

        File downloadsRoot = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadsRoot == null) {
            call.reject("The update download directory is unavailable", "DOWNLOAD_FAILED");
            return;
        }
        File updatesDir = new File(downloadsRoot, "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            call.reject("Cannot create the update download directory", "DOWNLOAD_FAILED");
            return;
        }
        File apk = new File(updatesDir, "tavern-harness-update.apk");
        if (apk.exists()) {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
        }

        DownloadManager manager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) {
            call.reject("The system download service is unavailable", "DOWNLOAD_FAILED");
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long previousDownloadId = prefs.getLong(PREF_DOWNLOAD_ID, -1L);
        if (previousDownloadId >= 0L) {
            try {
                manager.remove(previousDownloadId);
            } catch (Exception ignored) {
                // 旧下载记录可能已不存在，继续发起新下载。
            }
            prefs.edit().remove(PREF_DOWNLOAD_ID).apply();
        }

        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
        request.setTitle("Tavern Harness");
        request.setDescription("Downloading update");
        request.setMimeType("application/vnd.android.package-archive");
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, "updates/tavern-harness-update.apk");

        long downloadId;
        try {
            downloadId = manager.enqueue(request);
        } catch (Exception error) {
            call.reject("Cannot start the update download", "DOWNLOAD_FAILED", error);
            return;
        }
        prefs.edit().putLong(PREF_DOWNLOAD_ID, downloadId).apply();
        pollDownload(call, manager, downloadId, apk, 0);
    }

    private void pollDownload(PluginCall call, DownloadManager manager, long downloadId, File apk, int pollCount) {
        handler.postDelayed(() -> {
            if (pollCount >= MAX_POLLS) {
                call.reject("The update download timed out", "DOWNLOAD_TIMEOUT");
                return;
            }

            DownloadManager.Query query = new DownloadManager.Query().setFilterById(downloadId);
            try (Cursor cursor = manager.query(query)) {
                if (cursor == null || !cursor.moveToFirst()) {
                    pollDownload(call, manager, downloadId, apk, pollCount + 1);
                    return;
                }

                int statusIndex = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS);
                int status = statusIndex >= 0 ? cursor.getInt(statusIndex) : DownloadManager.STATUS_PENDING;
                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    installApk(call, apk);
                    return;
                }
                if (status == DownloadManager.STATUS_FAILED) {
                    int reasonIndex = cursor.getColumnIndex(DownloadManager.COLUMN_REASON);
                    int reason = reasonIndex >= 0 ? cursor.getInt(reasonIndex) : 0;
                    call.reject("The update download failed (reason " + reason + ")", "DOWNLOAD_FAILED");
                    return;
                }

                int bytesIndex = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                int totalIndex = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
                long bytes = bytesIndex >= 0 ? cursor.getLong(bytesIndex) : -1L;
                long total = totalIndex >= 0 ? cursor.getLong(totalIndex) : -1L;
                if (bytes >= 0 && total > 0) {
                    JSObject progress = new JSObject();
                    progress.put("percent", (int) Math.min(100L, (bytes * 100L) / total));
                    notifyListeners("downloadProgress", progress);
                }
                pollDownload(call, manager, downloadId, apk, pollCount + 1);
            } catch (Exception error) {
                call.reject("Cannot read the update download status", "DOWNLOAD_FAILED", error);
            }
        }, POLL_INTERVAL_MS);
    }

    private void installApk(PluginCall call, File apk) {
        if (!apk.isFile() || apk.length() == 0L) {
            call.reject("The downloaded update file is missing or empty", "DOWNLOAD_FAILED");
            return;
        }
        if (getActivity() == null) {
            call.reject("The app activity is unavailable", "INSTALL_FAILED");
            return;
        }
        try {
            Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apk
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(installIntent);
            JSObject result = new JSObject();
            result.put("status", "installer_opened");
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Cannot open the system installer", "INSTALL_FAILED", error);
        }
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.handleOnDestroy();
    }
}
