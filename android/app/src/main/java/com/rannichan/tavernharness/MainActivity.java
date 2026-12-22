package com.rannichan.tavernharness;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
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
}
