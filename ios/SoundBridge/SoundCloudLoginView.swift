import SwiftUI
import WebKit

struct SoundCloudLoginView: View {
    @Environment(\.dismiss) private var dismiss
    var onLoggedIn: (String) -> Void

    @State private var showTokenSheet = false
    @State private var manualToken = ""

    var body: some View {
        NavigationStack {
            SCLoginWebView { token in
                onLoggedIn(token)
                dismiss()
            }
            .navigationTitle("Вход в SoundCloud")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Токен") { showTokenSheet = true }
                }
            }
            .sheet(isPresented: $showTokenSheet) {
                NavigationStack {
                    Form {
                        Section("Вход через Safari / Google") {
                            Text("Если Google или проверка SoundCloud не пускают во встроенном окне, войди на soundcloud.com в обычном браузере и вставь cookie oauth_token:")
                                .font(.caption)
                                .foregroundColor(.gray)
                            TextField("oauth_token...", text: $manualToken)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                                .font(.footnote.monospaced())
                            Button("Войти по токену") {
                                var tok = manualToken.trimmingCharacters(in: .whitespacesAndNewlines)
                                if tok.lowercased().hasPrefix("oauth_token=") {
                                    tok = String(tok.dropFirst("oauth_token=".count))
                                }
                                tok = tok.trimmingCharacters(in: CharacterSet(charactersIn: "\"' "))
                                if tok.count > 10 {
                                    showTokenSheet = false
                                    onLoggedIn(tok)
                                    dismiss()
                                }
                            }
                            .disabled(manualToken.trimmingCharacters(in: .whitespacesAndNewlines).count < 11)
                        }
                    }
                    .navigationTitle("Вход по токену")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Отмена") { showTokenSheet = false }
                        }
                    }
                }
            }
        }
    }
}

private struct SCLoginWebView: UIViewRepresentable {
    var onTokenFound: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onTokenFound: onTokenFound)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        if let url = URL(string: "https://soundcloud.com/signin") {
            webView.load(URLRequest(url: url))
        }
        context.coordinator.startPolling(webView: webView)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let onTokenFound: (String) -> Void
        private var found = false
        private var timer: Timer?

        init(onTokenFound: @escaping (String) -> Void) {
            self.onTokenFound = onTokenFound
        }

        deinit { timer?.invalidate() }

        func startPolling(webView: WKWebView) {
            timer = Timer.scheduledTimer(withTimeInterval: 1.8, repeats: true) { [weak self, weak webView] _ in
                guard let self, let webView, !self.found else { return }
                self.checkCookies(in: webView)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            checkCookies(in: webView)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            // Load OAuth popups (Apple / Facebook) inside the same WebView instead of dropping them
            if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
                webView.load(URLRequest(url: url))
            }
            return nil
        }

        private func checkCookies(in webView: WKWebView) {
            webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
                guard let self, !self.found else { return }
                if let match = cookies.first(where: { $0.name == "oauth_token" && $0.domain.contains("soundcloud.com") && $0.value.count > 10 }) {
                    self.found = true
                    self.timer?.invalidate()
                    DispatchQueue.main.async {
                        self.onTokenFound(match.value)
                    }
                }
            }
        }
    }
}
