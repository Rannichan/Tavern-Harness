package com.rannichan.tavernharness;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "TavernHarness";
    private static final String APP_URL = "http://127.0.0.1:8765/";
    private static final String HEALTH_URL = APP_URL + "health";
    private static final long SERVICE_START_TIMEOUT_MS = 20_000L;
    private static final long PAGE_LOAD_TIMEOUT_MS = 10_000L;
    private static final long HEALTH_POLL_INTERVAL_MS = 150L;
    private static final int HEALTH_REQUEST_TIMEOUT_MS = 600;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean splashDismissed = new AtomicBoolean(false);
    private final AtomicBoolean appRequested = new AtomicBoolean(false);
    private ExecutorService startupExecutor;
    private boolean safeAreaInsetsKnown;
    private int safeAreaTop;
    private int safeAreaRight;
    private int safeAreaBottom;
    private int safeAreaLeft;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 正常启动只显示原生启动图：等内嵌 Node 服务可用后，直接加载应用。
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> !splashDismissed.get());
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(AppStoragePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        installEdgeToEdgeInsets();
    }

    @Override
    protected void load() {
        super.load();

        // Bridge 创建时会立刻 loadUrl(server.url)，但此时内嵌 Node 服务还没
        // listen。停掉首次加载并用空白页占位（始终被原生启动图盖住），等原生
        // 探活确认服务就绪后再加载应用，避免先闪出 Chromium 错误页或引导页。
        WebView webView = bridge.getWebView();
        webView.stopLoading();
        webView.loadUrl("about:blank");

        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView view) {
                injectSafeAreaCss();
                String url = view.getUrl();
                if (appRequested.get() && url != null && url.startsWith(APP_URL)) {
                    dismissSplash();
                }
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                injectSafeAreaCss();
                // 内容已提交到屏幕即可撤掉原生启动图；不必等 load 完成，
                // 否则更快的设备可能在启动图后面就把网页启动页淡出了。
                if (appRequested.get() && url != null && url.startsWith(APP_URL)) {
                    dismissSplash();
                }
            }
        });

        startupExecutor = Executors.newSingleThreadExecutor();
        startupExecutor.execute(this::waitForLocalService);
    }

    /**
     * 自己处理系统栏 inset，而不是让 Capacitor SystemBars 在 WebView < 140 时把
     * 整个 WebView 内缩。这样旧 WebView 也能真正 edge-to-edge；安全区通过 CSS
     * 变量注入，兼容没有 env(safe-area-inset-*) 的 WebView。
     */
    private void installEdgeToEdgeInsets() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        View decorView = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (view, insets) -> {
            Insets systemBarInsets = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            // 部分厂商（如魅族手势导航）只在 mandatorySystemGestures 里返回小横条
            // 高度，navigationBars 是不可见/0；底部安全区需要两者取最大值。
            Insets gestureInsets = insets.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures());
            Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean keyboardOverlaysWebView =
                (window.getAttributes().softInputMode & WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST)
                    == WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
            boolean keyboardVisible = !keyboardOverlaysWebView && insets.isVisible(WindowInsetsCompat.Type.ime());

            // 仅在有键盘时给 decor 留出高度；状态栏/手势条由 WebView 自己绘制到后面。
            view.setPadding(0, 0, 0, keyboardVisible ? imeInsets.bottom : 0);
            int bottomSystemInset = Math.max(systemBarInsets.bottom, gestureInsets.bottom);
            int bottomSafeInset = keyboardVisible
                ? Math.max(0, bottomSystemInset - imeInsets.bottom)
                : bottomSystemInset;
            updateSafeAreaInsets(
                systemBarInsets.left,
                systemBarInsets.top,
                systemBarInsets.right,
                bottomSafeInset
            );

            WindowInsetsCompat.Builder builder = new WindowInsetsCompat.Builder(insets)
                .setInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                    Insets.of(
                        systemBarInsets.left,
                        systemBarInsets.top,
                        systemBarInsets.right,
                        bottomSafeInset
                    )
                );
            if (keyboardOverlaysWebView) {
                builder
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                    .setVisible(WindowInsetsCompat.Type.ime(), false);
            }
            return builder.build();
        });
        ViewCompat.requestApplyInsets(decorView);
    }

    private void updateSafeAreaInsets(int left, int top, int right, int bottom) {
        float density = getResources().getDisplayMetrics().density;
        int nextTop = (int) Math.ceil(top / density);
        int nextRight = (int) Math.ceil(right / density);
        int nextBottom = (int) Math.ceil(bottom / density);
        int nextLeft = (int) Math.ceil(left / density);
        if (
            safeAreaInsetsKnown &&
            safeAreaTop == nextTop &&
            safeAreaRight == nextRight &&
            safeAreaBottom == nextBottom &&
            safeAreaLeft == nextLeft
        ) {
            return;
        }
        safeAreaTop = nextTop;
        safeAreaRight = nextRight;
        safeAreaBottom = nextBottom;
        safeAreaLeft = nextLeft;
        safeAreaInsetsKnown = true;
        injectSafeAreaCss();
    }

    private void injectSafeAreaCss() {
        if (!safeAreaInsetsKnown || bridge == null) {
            return;
        }
        WebView webView = bridge.getWebView();
        if (webView == null) {
            return;
        }
        String script = String.format(
            Locale.US,
            "(function(){try{var s=document.documentElement.style;" +
                "s.setProperty('--safe-area-inset-top','%dpx');" +
                "s.setProperty('--safe-area-inset-right','%dpx');" +
                "s.setProperty('--safe-area-inset-bottom','%dpx');" +
                "s.setProperty('--safe-area-inset-left','%dpx');}catch(e){}})()",
            safeAreaTop,
            safeAreaRight,
            safeAreaBottom,
            safeAreaLeft
        );
        webView.evaluateJavascript(script, null);
    }

    private void waitForLocalService() {
        long deadline = SystemClock.elapsedRealtime() + SERVICE_START_TIMEOUT_MS;
        while (!Thread.currentThread().isInterrupted()) {
            if (isLocalServiceReady()) {
                Log.i(TAG, "Embedded Node service is ready; loading the app");
                mainHandler.post(this::loadApp);
                return;
            }
            if (SystemClock.elapsedRealtime() >= deadline) {
                Log.w(TAG, "Timed out waiting for the embedded Node service");
                mainHandler.post(this::loadApp);
                return;
            }
            try {
                Thread.sleep(HEALTH_POLL_INTERVAL_MS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private boolean isLocalServiceReady() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(HEALTH_URL).openConnection();
            connection.setConnectTimeout(HEALTH_REQUEST_TIMEOUT_MS);
            connection.setReadTimeout(HEALTH_REQUEST_TIMEOUT_MS);
            connection.setUseCaches(false);
            connection.setRequestMethod("GET");
            // /health 目前由静态服务兜底为 404；只要 HTTP 层有响应就说明 Node
            // 已经在 127.0.0.1:8765 上监听。
            return connection.getResponseCode() > 0;
        } catch (IOException error) {
            return false;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private void loadApp() {
        if (isFinishing() || isDestroyed()) {
            return;
        }
        if (!appRequested.compareAndSet(false, true)) {
            return;
        }
        // 页面加载完成后由 WebViewListener 撤掉启动图；这里兜底，避免启动图
        // 因页面加载异常而无限停留。
        mainHandler.postDelayed(() -> {
            if (!splashDismissed.get()) {
                Log.w(TAG, "Timed out waiting for the WebView to finish loading");
                dismissSplash();
            }
        }, PAGE_LOAD_TIMEOUT_MS);
        bridge.getWebView().loadUrl(APP_URL);
    }

    private void dismissSplash() {
        splashDismissed.set(true);
        View content = findViewById(android.R.id.content);
        if (content != null) {
            // keep-on-screen 条件由 preDraw 监听器读取；主动请求一次重绘，
            // 确保异步探活/加载完成后不需要等待其他事件才撤掉启动图。
            content.invalidate();
        }
    }

    @Override
    public void onDestroy() {
        if (startupExecutor != null) {
            startupExecutor.shutdownNow();
        }
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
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
