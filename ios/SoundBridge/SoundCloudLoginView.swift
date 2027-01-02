import SwiftUI
import UIKit
import WebKit

struct SoundCloudLoginView: View {
    @Environment(\.dismiss) private var dismiss
    var onLoggedIn: (String) -> Void

    @State private var showEmbeddedWeb = false
    @State private var manualToken = ""
    @State private var showTokenText = false
    @State private var statusHint: String? = nil

    private var cleanedToken: String {
        var tok = manualToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if tok.lowercased().hasPrefix("oauth_token=") {
            tok = String(tok.dropFirst("oauth_token=".count))
        }
        return tok.trimmingCharacters(in: CharacterSet(charactersIn: "\"' "))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    // Method 1: Embedded SoundCloud WebView (fixed OAuth popups + event-driven cookie check)
                    VStack(alignment: .leading, spacing: 10) {
                        Text("1. Быстрый вход в окне приложения")
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(.white)
                        Text("Подходит для входа по почте, Apple и Facebook. После успешного входа окно закроется само.")
                            .font(.caption)
                            .foregroundColor(.gray)

                        Button {
                            showEmbeddedWeb = true
                        } label: {
                            Label("Открыть окно входа SoundCloud", systemImage: "cloud.fill")
                                .font(.subheadline.weight(.bold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                                .background(Color(hex: "#ff5500"))
                                .foregroundColor(.white)
                                .cornerRadius(11)
                        }

                        Button {
                            checkSharedWebCookies()
                        } label: {
                            Label("Я уже вошёл — проверить", systemImage: "arrow.clockwise")
                                .font(.caption.weight(.bold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 9)
                                .background(AppTheme.elev)
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }

                        if let statusHint {
                            Text(statusHint)
                                .font(.caption2)
                                .foregroundColor(.orange)
                        }
                    }
                    .padding(14)
                    .background(AppTheme.card)
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(AppTheme.border, lineWidth: 1))
                    .cornerRadius(14)

                    // Method 2: Safari / Google / Registration / "This request didn't pass our check"
                    VStack(alignment: .leading, spacing: 10) {
                        Text("2. Вход через Google, регистрация или ошибка проверки")
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(.white)

                        Text("Google запрещает вход через встроенные окна приложений, а SoundCloud иногда пишет «This request didn't pass our check» при регистрации или с VPN. Войди в обычном браузере (Safari / Chrome) и вставь cookie oauth_token:")
                            .font(.caption)
                            .foregroundColor(.gray)
                            .padding(10)
                            .background(Color.orange.opacity(0.12))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.orange.opacity(0.32), lineWidth: 1))
                            .cornerRadius(10)

                        Button {
                            if let url = URL(string: "https://soundcloud.com/signin") {
                                UIApplication.shared.open(url)
                            }
                        } label: {
                            Label("Открыть SoundCloud в Safari ↗", systemImage: "safari")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                                .background(AppTheme.elev)
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }

                        VStack(alignment: .leading, spacing: 4) {
                            Text("1. Войди через Google / почту или создай аккаунт на soundcloud.com (если мешает проверка — временно выключи VPN).")
                            Text("2. Скопируй значение cookie oauth_token с сайта soundcloud.com (например, через ПК F12 → Application → Cookies → soundcloud.com).")
                            Text("3. Вставь oauth_token ниже:")
                        }
                        .font(.caption2)
                        .foregroundColor(.gray)

                        HStack(spacing: 8) {
                            Group {
                                if showTokenText {
                                    TextField("Вставь oauth_token...", text: $manualToken)
                                } else {
                                    SecureField("Вставь oauth_token...", text: $manualToken)
                                }
                            }
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .font(.footnote.monospaced())
                            .padding(10)
                            .background(Color.black.opacity(0.35))
                            .overlay(RoundedRectangle(cornerRadius: 9).stroke(AppTheme.border, lineWidth: 1))
                            .cornerRadius(9)

                            Button {
                                showTokenText.toggle()
                            } label: {
                                Image(systemName: showTokenText ? "eye.slash" : "eye")
                                    .foregroundColor(.gray)
                                    .frame(width: 38, height: 38)
                                    .background(AppTheme.elev)
                                    .cornerRadius(9)
                            }
                        }

                        Button {
                            let tok = cleanedToken
                            guard tok.count > 10 else { return }
                            onLoggedIn(tok)
                            dismiss()
                        } label: {
                            Text("✓ Войти по токену")
                                .font(.subheadline.weight(.bold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 11)
                                .background(cleanedToken.count > 10 ? Color(hex: "#ff5500") : AppTheme.elev)
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }
                        .disabled(cleanedToken.count <= 10)

                        Text("🔒 Токен хранится только локально на твоём iPhone.")
                            .font(.caption2)
                            .foregroundColor(.gray)
                    }
                    .padding(14)
                    .background(AppTheme.card)
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(AppTheme.border, lineWidth: 1))
                    .cornerRadius(14)
                }
                .padding(14)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("☁️ Вход в SoundCloud")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") { dismiss() }
                }
            }
            .sheet(isPresented: $showEmbeddedWeb, onDismiss: {
                checkSharedWebCookies(silent: true)
            }) {
                EmbeddedSCLoginSheet { token in
                    showEmbeddedWeb = false
                    onLoggedIn(token)
                    dismiss()
                }
            }
        }
    }

    private func checkSharedWebCookies(silent: Bool = false) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            DispatchQueue.main.async {
                if let match = cookies.first(where: { $0.name == "oauth_token" && $0.domain.contains("soundcloud.com") && $0.value.count > 10 }) {
                    onLoggedIn(match.value)
                    dismiss()
                } else if !silent {
                    statusHint = "Вход ещё не завершён — заверши вход в окне SoundCloud или вставь oauth_token ниже."
                }
            }
        }
    }
}

private struct EmbeddedSCLoginSheet: View {
    @Environment(\.dismiss) private var dismiss
    var onTokenFound: (String) -> Void

    var body: some View {
        NavigationStack {
            SCLoginWebView { token in
                onTokenFound(token)
                dismiss()
            }
            .navigationTitle("SoundCloud")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") {
                        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
                            DispatchQueue.main.async {
                                if let match = cookies.first(where: { $0.name == "oauth_token" && $0.domain.contains("soundcloud.com") && $0.value.count > 10 }) {
                                    onTokenFound(match.value)
                                }
                                dismiss()
                            }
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
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let onTokenFound: (String) -> Void
        private var found = false

        init(onTokenFound: @escaping (String) -> Void) {
            self.onTokenFound = onTokenFound
        }

        private func isLoggedInURL(_ url: URL?) -> Bool {
            guard let url, let host = url.host?.lowercased() else { return false }
            guard host == "soundcloud.com" || host == "www.soundcloud.com" || host == "m.soundcloud.com" else {
                return false
            }
            let p = url.path.lowercased()
            let authPaths = ["/signin", "/signup", "/login", "/connect", "/oauth", "/logout", "/terms", "/pages"]
            return !authPaths.contains(where: { p.hasPrefix($0) })
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // Only inspect cookies after navigating away from /signin so typing email is never interrupted!
            if isLoggedInURL(webView.url) {
                checkCookies(in: webView)
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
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
                    DispatchQueue.main.async {
                        self.onTokenFound(match.value)
                    }
                }
            }
        }
    }
}
