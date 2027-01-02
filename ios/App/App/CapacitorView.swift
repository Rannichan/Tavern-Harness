import SwiftUI
import UIKit
import WebKit
import Combine
import Capacitor

/// 启动状态：在本地 Node 页面真正加载完成前，用启动图盖住 WKWebView。
final class BootStatus: ObservableObject {
    @Published var loaded = false
    @Published var failed = false
    private var retryHandler: (() -> Void)?

    func setRetryHandler(_ handler: @escaping () -> Void) {
        retryHandler = handler
    }

    func markLoaded() {
        loaded = true
        failed = false
        retryHandler = nil
    }

    func markFailed() {
        failed = true
    }

    func retryStartup() {
        failed = false
        retryHandler?()
    }
}

public struct CapacitorView: View {
    @StateObject private var bootStatus = BootStatus()

    public init() {}

    public var body: some View {
        ZStack {
            TavernBridgeView(status: bootStatus)
                .ignoresSafeArea()
            if !bootStatus.loaded {
                StartupSplashView(failed: bootStatus.failed) {
                    bootStatus.retryStartup()
                }
            }
        }
    }
}

private struct TavernBridgeView: UIViewControllerRepresentable {
    let status: BootStatus

    func makeUIViewController(context: Context) -> TavernBridgeViewController {
        let controller = TavernBridgeViewController()
        controller.onAppLoaded = { [weak status] in status?.markLoaded() }
        controller.onStartupFailed = { [weak status] in status?.markFailed() }
        status.setRetryHandler { [weak controller] in controller?.retryStartup() }
        return controller
    }

    func updateUIViewController(_ uiViewController: TavernBridgeViewController, context: Context) {}
}

private struct StartupSplashView: View {
    let failed: Bool
    let onRetry: () -> Void

    private var isChinese: Bool {
        Locale.preferredLanguages.first?.hasPrefix("zh") == true
    }

    var body: some View {
        ZStack {
            Color.white
            Image("Splash")
                .resizable()
                .scaledToFill()
            if failed {
                VStack(spacing: 12) {
                    Text(isChinese ? "本地服务启动失败" : "Local service failed to start")
                        .font(.headline)
                    Text(isChinese
                        ? "请点击重试；如果仍然失败，请完全退出后重新打开 Tavern Harness。"
                        : "Please retry. If it still fails, quit and reopen Tavern Harness.")
                        .font(.footnote)
                        .multilineTextAlignment(.center)
                        .foregroundColor(.secondary)
                    Button(isChinese ? "重试" : "Retry", action: onRetry)
                        .buttonStyle(.borderedProminent)
                }
                .padding(24)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                .padding(32)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .ignoresSafeArea()
    }
}

/// WKWebView 的配置由 Capacitor 创建；把消息处理器与启动脚本追加到它的
/// userContentController 上，页面 load 完成后通知原生层撤掉启动图。
final class TavernBridgeViewController: CAPBridgeViewController, WKScriptMessageHandler {
    var onAppLoaded: (() -> Void)?
    var onStartupFailed: (() -> Void)?

    private static let bootMessageName = "tavernBoot"
    private static let localServiceURL = URL(string: "http://127.0.0.1:8765/health")!
    private static let startupTimeout: TimeInterval = 30

    private var startupTask: Task<Void, Never>?
    private var hasLoaded = false

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        let handler = WeakScriptMessageHandler(target: self)
        configuration.userContentController.add(handler, name: Self.bootMessageName)
        let source = """
        (function () {
          function notify() {
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                try {
                  window.webkit.messageHandlers.tavernBoot.postMessage('loaded');
                } catch (e) {}
              });
            });
          }
          if (document.readyState === 'complete') {
            notify();
          } else {
            window.addEventListener('load', notify, { once: true });
          }
        })();
        """
        configuration.userContentController.addUserScript(
            WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )
        return super.webView(with: frame, configuration: configuration)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // super.viewDidLoad() 会立即加载 server.url，此时内嵌 Node 可能还没 listen。
        // SwiftUI 启动图盖住这次失败的加载；等服务可用后再重新加载。
        waitForEmbeddedService()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.bootMessageName else { return }
        DispatchQueue.main.async { [weak self] in
            self?.handleAppLoaded()
        }
    }

    func retryStartup() {
        if hasLoaded {
            onAppLoaded?()
            return
        }
        waitForEmbeddedService()
    }

    private func waitForEmbeddedService() {
        startupTask?.cancel()
        startupTask = Task { @MainActor [weak self] in
            let deadline = Date().addingTimeInterval(Self.startupTimeout)
            while !Task.isCancelled && Date() < deadline {
                if await Self.embeddedServiceIsListening() {
                    guard let self, !Task.isCancelled else { return }
                    if !self.hasLoaded {
                        self.loadWebView()
                    }
                    return
                }
                try? await Task.sleep(nanoseconds: 150_000_000)
            }
            guard !Task.isCancelled else { return }
            self?.onStartupFailed?()
        }
    }

    private func handleAppLoaded() {
        guard !hasLoaded else { return }
        hasLoaded = true
        startupTask?.cancel()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.bootMessageName)
        onAppLoaded?()
    }

    private static func embeddedServiceIsListening() async -> Bool {
        var request = URLRequest(url: Self.localServiceURL)
        request.timeoutInterval = 0.6
        request.cachePolicy = .reloadIgnoringLocalCacheData
        do {
            _ = try await URLSession.shared.data(for: request)
            return true
        } catch {
            return false
        }
    }
}

/// userContentController 会强持有 handler；用弱引用转发避免与控制器形成循环引用。
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}
