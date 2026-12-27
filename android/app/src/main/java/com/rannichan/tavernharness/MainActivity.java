package com.rannichan.tavernharness;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    protected void load() {
        super.load();

        // Bridge 创建时会立刻 loadUrl(server.url = http://127.0.0.1:8765)，而内嵌
        // Node 服务还没开始 listen，WebView 会先画出 Chromium 的
        // ERR_CONNECTION_REFUSED 错误页，之后才被 errorPath 的引导页替换。
        // 这里在 onCreate 返回（第一帧绘制）之前就停掉那次加载，换成 Capacitor
        // 本地 origin 的引导页；它负责等 /health 就绪后再跳回 Node origin。
        WebView webView = bridge.getWebView();
        String bootstrapUrl = bridge.getErrorUrl();
        if (bootstrapUrl != null) {
            webView.stopLoading();
            webView.loadUrl(bootstrapUrl);
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        // 进入后台时用短生命周期前台服务保护同一个 App 进程，避免长回复和命令在
        // WebView 不可见后被系统回收。返回键退出（isFinishing）时不启动。
        if (!isFinishing()) {
            ContextCompat.startForegroundService(this, new Intent(this, RuntimeKeepAliveService.class));
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        stopService(new Intent(this, RuntimeKeepAliveService.class));
    }
}
