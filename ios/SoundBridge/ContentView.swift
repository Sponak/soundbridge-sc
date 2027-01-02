import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ContentView: View {
    @ObservedObject var audio = AudioEngineManager.shared
    @ObservedObject var shuffleStore = SmartShuffleStore.shared
    @ObservedObject var offline = OfflineStore.shared
    @ObservedObject var updater = AppUpdater.shared

    @State private var selectedTab: Int = 0
    @State private var showLogin = false
    @State private var showNowPlaying = false
    @State private var showEQ = false
    @State private var showQueue = false
    @State private var showStats = false
    @State private var showLogoutConfirm = false
    @State private var openedPlaylist: SCPlaylist? = nil
    @State private var openedPlaylistTracks: [SCTrack] = []
    @State private var loadingPlaylist = false

    var body: some View {
        ZStack(alignment: .bottom) {
            TabView(selection: $selectedTab) {
                HomeRecsTab(
                    audio: audio,
                    updater: updater,
                    showLogin: $showLogin,
                    onOpenPlaylist: openPlaylist
                )
                .tabItem { Label("Волна", systemImage: "water.waves") }
                .tag(0)

                FeedTab(audio: audio, showLogin: $showLogin)
                    .tabItem { Label("Лента", systemImage: "bolt.fill") }
                    .tag(1)

                LibraryTab(
                    audio: audio,
                    shuffleStore: shuffleStore,
                    offline: offline,
                    showLogin: $showLogin,
                    onOpenPlaylist: openPlaylist
                )
                .tabItem { Label("Библиотека", systemImage: "heart.fill") }
                .tag(2)

                SearchTab(audio: audio)
                    .tabItem { Label("Поиск", systemImage: "magnifyingglass") }
                    .tag(3)

                SettingsAndPCTab(
                    audio: audio,
                    offline: offline,
                    updater: updater,
                    showLogin: $showLogin,
                    showLogoutConfirm: $showLogoutConfirm,
                    showEQ: $showEQ,
                    showStats: $showStats
                )
                .tabItem { Label("Настройки", systemImage: "gearshape.fill") }
                .tag(4)
            }
            .tint(audio.accentColor)

            // Floating Mini-Player safely lifted above iOS TabBar (works cleanly on iOS 16–26 Liquid Glass)
            if audio.currentTrack != nil {
                MiniPlayerBar(
                    audio: audio,
                    showNowPlaying: $showNowPlaying,
                    showEQ: $showEQ,
                    showQueue: $showQueue
                )
                .padding(.bottom, 64)
            }

            // Toast Overlay
            if let toast = audio.toastMessage {
                Text(toast)
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Color.black.opacity(0.9))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(audio.accentColor.opacity(0.65), lineWidth: 1))
                    .cornerRadius(10)
                    .padding(.bottom, audio.currentTrack != nil ? 136 : 74)
                    .transition(.opacity)
            }
        }
        .preferredColorScheme(.dark)
        .sheet(isPresented: $showLogin) {
            SoundCloudLoginView { token in
                Task { await audio.handleLoginToken(token) }
            }
        }
        .sheet(isPresented: $showNowPlaying) {
            NowPlayingSheet(audio: audio)
        }
        .sheet(isPresented: $showEQ) {
            EqualizerSheet(audio: audio)
        }
        .sheet(isPresented: $showQueue) {
            QueueSheet(audio: audio)
        }
        .sheet(isPresented: $showStats) {
            StatsAndHistorySheet(audio: audio)
        }
        .sheet(item: $audio.pendingLikeWebTrack) { tr in
            TrackWebViewSheet(track: tr) {
                Task { await audio.refreshLikesAfterWebView() }
            }
        }
        .sheet(item: $openedPlaylist) { pl in
            PlaylistDetailSheet(
                playlist: pl,
                tracks: openedPlaylistTracks,
                isLoading: loadingPlaylist,
                audio: audio
            )
        }
        .alert("Выйти из аккаунта SoundCloud?", isPresented: $showLogoutConfirm) {
            Button("Выйти", role: .destructive) { audio.logout() }
            Button("Отмена", role: .cancel) {}
        }
    }

    private func openPlaylist(_ pl: SCPlaylist) {
        openedPlaylist = pl
        openedPlaylistTracks = pl.embeddedTracks
        loadingPlaylist = true
        Task {
            let loaded = await SoundCloudAPI.shared.loadPlaylistTracks(pl)
            openedPlaylistTracks = loaded
            loadingPlaylist = false
        }
    }
}

// MARK: - Tab 1: My Wave & Recommendations

private struct HomeRecsTab: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var updater: AppUpdater
    @Binding var showLogin: Bool
    var onOpenPlaylist: (SCPlaylist) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // Update banner (1-tap TrollStore / SideStore update!)
                    if updater.status.available {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("🔄 Доступно обновление SoundBridge")
                                    .font(.caption.weight(.bold))
                                    .foregroundColor(.white)
                                Text("Нажми, чтобы обновить поверх без потери данных")
                                    .font(.caption2)
                                    .foregroundColor(.gray)
                            }
                            Spacer()
                            Button("Обновить") {
                                updater.openAltStoreForUpdate()
                            }
                            .font(.caption.weight(.bold))
                            .padding(.horizontal, 12).padding(.vertical, 7)
                            .background(audio.accentColor)
                            .foregroundColor(.white)
                            .cornerRadius(9)
                        }
                        .padding(12)
                        .background(audio.accentColor.opacity(0.16))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(audio.accentColor.opacity(0.5), lineWidth: 1))
                        .cornerRadius(12)
                    }

                    // Infinite My Wave Hero Card (matching PC)
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("🌊 Моя волна")
                                    .font(.title3.weight(.heavy))
                                    .foregroundColor(.white)
                                Text("Бесконечный поток под твой вкус")
                                    .font(.caption)
                                    .foregroundColor(.gray)
                            }
                            Spacer()
                            Button {
                                audio.startMyWave()
                            } label: {
                                if audio.isStartingWave {
                                    ProgressView().tint(.white).frame(width: 88, height: 38)
                                } else {
                                    Label("Старт", systemImage: "play.fill")
                                        .font(.subheadline.weight(.bold))
                                        .padding(.horizontal, 16).padding(.vertical, 10)
                                }
                            }
                            .background(audio.accentColor)
                            .foregroundColor(.white)
                            .cornerRadius(99)
                            .shadow(color: audio.accentColor.opacity(0.4), radius: 10)
                        }

                        // Wave Mode selector
                        HStack(spacing: 8) {
                            ForEach(WaveMode.allCases) { mode in
                                Button {
                                    audio.waveMode = mode
                                } label: {
                                    Text(mode.title)
                                        .font(.caption.weight(.bold))
                                        .padding(.horizontal, 10).padding(.vertical, 6)
                                        .background(audio.waveMode == mode ? audio.accentColor.opacity(0.28) : AppTheme.elev)
                                        .overlay(RoundedRectangle(cornerRadius: 99).stroke(audio.waveMode == mode ? audio.accentColor : Color.clear, lineWidth: 1))
                                        .foregroundColor(.white)
                                        .cornerRadius(99)
                                }
                            }
                        }

                        // Wave Mood selector
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(WaveMood.allCases) { mood in
                                    Button {
                                        audio.waveMood = mood
                                    } label: {
                                        Text(mood.title)
                                            .font(.caption.weight(.semibold))
                                            .padding(.horizontal, 10).padding(.vertical, 6)
                                            .background(audio.waveMood == mood ? audio.accentColor.opacity(0.28) : AppTheme.elev)
                                            .overlay(RoundedRectangle(cornerRadius: 99).stroke(audio.waveMood == mood ? audio.accentColor : Color.clear, lineWidth: 1))
                                            .foregroundColor(.white)
                                            .cornerRadius(99)
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                    .background(
                        LinearGradient(
                            colors: [audio.accentColor.opacity(0.22), AppTheme.card],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .overlay(RoundedRectangle(cornerRadius: 18).stroke(audio.accentColor.opacity(0.42), lineWidth: 1))
                    .cornerRadius(18)

                    if audio.scUser == nil {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Войди в свой SoundCloud ☁️")
                                .font(.headline.weight(.bold))
                            Text("Подтянутся все твои любимые треки, плейлисты, лента, персональная Моя волна и офлайн-скачивание.")
                                .font(.caption)
                                .foregroundColor(.gray)
                            Button {
                                showLogin = true
                            } label: {
                                Text("Войти в SoundCloud")
                                    .font(.subheadline.weight(.bold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 11)
                                    .background(audio.accentColor)
                                    .foregroundColor(.white)
                                    .cornerRadius(10)
                            }
                        }
                        .padding(16)
                        .background(AppTheme.card)
                        .cornerRadius(14)
                    } else {
                        HStack(spacing: 8) {
                            Button {
                                audio.playLikesSmartShuffle(includePlayed: true)
                            } label: {
                                Label("Перемешать ВСЕ", systemImage: "shuffle")
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 11)
                                    .background(audio.accentColor)
                                    .foregroundColor(.white)
                                    .cornerRadius(10)
                            }
                            Button {
                                audio.playLikesSmartShuffle(includePlayed: false)
                            } label: {
                                Label("Только новые", systemImage: "sparkles")
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 11)
                                    .background(AppTheme.elev)
                                    .foregroundColor(.white)
                                    .cornerRadius(10)
                            }
                        }
                    }

                    if audio.sessionExpired {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("🔑 Сессия SoundCloud истекла")
                                    .font(.caption.weight(.bold))
                                    .foregroundColor(.white)
                                Text("Войди заново, чтобы подтянулись лайки, плейлисты и лента")
                                    .font(.caption2)
                                    .foregroundColor(.gray)
                            }
                            Spacer()
                            Button("Войти") {
                                showLogin = true
                            }
                            .font(.caption.weight(.bold))
                            .padding(.horizontal, 12).padding(.vertical, 7)
                            .background(audio.accentColor)
                            .foregroundColor(.white)
                            .cornerRadius(9)
                        }
                        .padding(12)
                        .background(Color.orange.opacity(0.16))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.orange.opacity(0.5), lineWidth: 1))
                        .cornerRadius(12)
                    }

                    if let err = audio.feedError {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("⚠️ Ошибка загрузки SoundCloud")
                                    .font(.caption.weight(.bold))
                                    .foregroundColor(.white)
                                Text(err)
                                    .font(.caption2)
                                    .foregroundColor(.gray)
                            }
                            Spacer()
                            Button("↻ Повторить") {
                                Task { await audio.refreshAccountAndFeeds() }
                            }
                            .font(.caption.weight(.bold))
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .background(AppTheme.elev)
                            .foregroundColor(.white)
                            .cornerRadius(9)
                        }
                        .padding(12)
                        .background(Color.red.opacity(0.15))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.red.opacity(0.45), lineWidth: 1))
                        .cornerRadius(12)
                    }

                    if audio.isLoadingFeeds && audio.recShelves.isEmpty && audio.waveTracks.isEmpty {
                        HStack(spacing: 10) {
                            ProgressView().tint(audio.accentColor)
                            Text("Загружаю SoundCloud...")
                                .font(.caption)
                                .foregroundColor(.gray)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 20)
                    }

                    ForEach(audio.recShelves) { shelf in
                        VStack(alignment: .leading, spacing: 10) {
                            Text(shelf.title)
                                .font(.headline.weight(.bold))
                                .foregroundColor(.white)
                            ScrollView(.horizontal, showsIndicators: false) {
                                LazyHStack(spacing: 12) {
                                    ForEach(shelf.items) { item in
                                        Button {
                                            onOpenPlaylist(item)
                                        } label: {
                                            VStack(alignment: .leading, spacing: 6) {
                                                ArtworkView(url: item.artworkUrl, size: 138, accent: audio.accentColor, cornerRadius: 10)
                                                Text(item.title)
                                                    .font(.caption.weight(.bold))
                                                    .foregroundColor(.white)
                                                    .lineLimit(1)
                                                Text(item.subtitle)
                                                    .font(.caption2)
                                                    .foregroundColor(.gray)
                                                    .lineLimit(1)
                                            }
                                            .frame(width: 138)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if !audio.waveTracks.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text("✨ Похожие на твои лайки")
                                    .font(.headline.weight(.bold))
                                Spacer()
                                Button("🔀 Играть") {
                                    audio.playCollection(audio.waveTracks, title: "Похожие треки", smartShuffle: true)
                                }
                                .font(.caption.weight(.bold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(audio.accentColor)
                                .foregroundColor(.white)
                                .cornerRadius(8)
                            }
                            ForEach(Array(audio.waveTracks.enumerated()), id: \.element.uid) { idx, track in
                                TrackRowView(track: track, audio: audio) {
                                    audio.playCollection(audio.waveTracks, startIndex: idx, title: "Похожие треки")
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 84)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("SoundBridge")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await audio.refreshAccountAndFeeds() }
        }
    }
}

// MARK: - Tab 2: Stream Feed

private struct FeedTab: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showLogin: Bool

    var body: some View {
        NavigationStack {
            Group {
                if audio.scUser == nil {
                    VStack(spacing: 12) {
                        Text("Войди в SoundCloud, чтобы видеть ленту подписок").foregroundColor(.gray)
                        Button("Войти") { showLogin = true }
                            .padding(.horizontal, 18).padding(.vertical, 9)
                            .background(audio.accentColor).foregroundColor(.white).cornerRadius(9)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(AppTheme.bg)
                } else {
                    ScrollView {
                        LazyVStack(spacing: 8) {
                            ForEach(Array(audio.streamFeed.enumerated()), id: \.element.uid) { idx, track in
                                TrackRowView(track: track, audio: audio) {
                                    audio.playCollection(audio.streamFeed, startIndex: idx, title: "Лента SoundCloud")
                                }
                            }
                        }
                        .padding(14)
                        .padding(.bottom, 84)
                    }
                    .background(AppTheme.bg.ignoresSafeArea())
                }
            }
            .navigationTitle("Лента")
            .toolbar {
                if !audio.streamFeed.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("🔀") {
                            audio.playCollection(audio.streamFeed, title: "Лента SoundCloud", smartShuffle: true)
                        }
                    }
                }
            }
            .refreshable { await audio.refreshAccountAndFeeds() }
        }
    }
}

// MARK: - Tab 3: Library (Likes + Playlists + Offline + Local iPhone Files)

private struct LibraryTab: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var shuffleStore: SmartShuffleStore
    @ObservedObject var offline: OfflineStore
    @Binding var showLogin: Bool
    var onOpenPlaylist: (SCPlaylist) -> Void

    @State private var segment = 0
    @State private var filterText = ""
    @State private var showFileImporter = false

    private var filteredLikes: [SCTrack] {
        let q = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return audio.likes }
        return audio.likes.filter { t in
            t.title.lowercased().contains(q) || t.artist.lowercased().contains(q)
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                Picker("Раздел", selection: $segment) {
                    Text("♥ Любимые").tag(0)
                    Text("💿 Плейлисты").tag(1)
                    Text("📥 Офлайн").tag(2)
                    Text("📂 Файлы").tag(3)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 14)

                if offline.batchDownloading {
                    HStack(spacing: 8) {
                        ProgressView().tint(audio.accentColor)
                        Text(offline.batchProgressText)
                            .font(.caption2)
                            .lineLimit(1)
                        Spacer()
                        Button("Стоп") { offline.cancelBatchDownload() }
                            .font(.caption2.weight(.bold))
                            .foregroundColor(.red)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
                    .background(AppTheme.card)
                }

                if segment == 0 {
                    if audio.scUser == nil {
                        Spacer()
                        Button("Войти в SoundCloud") { showLogin = true }
                            .padding(.horizontal, 20).padding(.vertical, 11)
                            .background(audio.accentColor).foregroundColor(.white).cornerRadius(10)
                        Spacer()
                    } else {
                        let st = shuffleStore.stats(for: audio.likes)
                        VStack(spacing: 8) {
                            HStack {
                                Text("Новых: \(st.remaining) из \(st.total)")
                                    .font(.caption.weight(.bold))
                                Spacer()
                                Button("⬇ Всё офлайн") {
                                    offline.downloadCollection(audio.likes)
                                }
                                .font(.caption2.weight(.bold))
                                .padding(.horizontal, 8).padding(.vertical, 5)
                                .background(Color.green.opacity(0.2))
                                .foregroundColor(.green)
                                .cornerRadius(6)

                                Button("↺ Сброс") {
                                    shuffleStore.resetAll()
                                    audio.showToast("История прослушанных сброшена")
                                }
                                .font(.caption2.weight(.bold))
                                .padding(.horizontal, 8).padding(.vertical, 5)
                                .background(AppTheme.elev).cornerRadius(6)
                            }
                            HStack(spacing: 8) {
                                Button("▶ По порядку") { audio.playCollection(audio.likes, startIndex: 0, title: "Мои любимые", forceOrder: true) }
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity).padding(.vertical, 9)
                                    .background(AppTheme.elev).foregroundColor(.white).cornerRadius(8)
                                Button("🔀 Перемешать") { audio.playLikesSmartShuffle(includePlayed: true) }
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity).padding(.vertical, 9)
                                    .background(audio.accentColor).foregroundColor(.white).cornerRadius(8)
                                Button("✨ Новые") { audio.playLikesSmartShuffle(includePlayed: false) }
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity).padding(.vertical, 9)
                                    .background(AppTheme.elev).foregroundColor(.white).cornerRadius(8)
                            }
                            TextField("Поиск по любимым...", text: $filterText)
                                .padding(8)
                                .background(AppTheme.card)
                                .cornerRadius(8)
                        }
                        .padding(.horizontal, 14)

                        ScrollView {
                            LazyVStack(spacing: 8) {
                                ForEach(filteredLikes) { track in
                                    TrackRowView(track: track, audio: audio) {
                                        let start = audio.likes.firstIndex(where: { $0.scId == track.scId }) ?? 0
                                        audio.playCollection(audio.likes, startIndex: start, title: "Мои любимые")
                                    }
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 84)
                        }
                    }
                } else if segment == 1 {
                    ScrollView {
                        if audio.playlists.isEmpty {
                            Text("Плейлистов пока нет").foregroundColor(.gray).padding(.top, 40)
                        } else {
                            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 14) {
                                ForEach(audio.playlists) { pl in
                                    Button { onOpenPlaylist(pl) } label: {
                                        VStack(alignment: .leading, spacing: 6) {
                                            ArtworkView(url: pl.artworkUrl, size: 160, accent: audio.accentColor, cornerRadius: 10)
                                            Text(pl.title).font(.caption.weight(.bold)).foregroundColor(.white).lineLimit(1)
                                            Text("\(pl.trackCount) трек.").font(.caption2).foregroundColor(.gray)
                                        }
                                    }
                                }
                            }
                            .padding(14)
                            .padding(.bottom, 84)
                        }
                    }
                } else if segment == 2 {
                    VStack(spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("📥 Офлайн (\(offline.entries.count) треков)")
                                    .font(.subheadline.weight(.bold))
                                Text("Работают без интернета и VPN · \(formatBytes(offline.totalBytes))")
                                    .font(.caption2)
                                    .foregroundColor(.gray)
                            }
                            Spacer()
                            if !offline.entries.isEmpty {
                                Button("▶ Играть") {
                                    audio.playCollection(offline.offlineTracks, startIndex: 0, title: "📥 Офлайн-треки", forceOrder: true)
                                }
                                .font(.caption.weight(.bold))
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(audio.accentColor).foregroundColor(.white).cornerRadius(8)
                            }
                        }
                        .padding(.horizontal, 14)

                        if offline.entries.isEmpty {
                            Spacer()
                            Text("Пока нет скачанных треков.\nНажми ⋮ → «Сохранить офлайн» или «⬇ Всё офлайн» в Любимых.")
                                .font(.caption)
                                .foregroundColor(.gray)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 28)
                            Spacer()
                        } else {
                            ScrollView {
                                LazyVStack(spacing: 8) {
                                    ForEach(Array(offline.offlineTracks.enumerated()), id: \.element.uid) { idx, track in
                                        TrackRowView(track: track, audio: audio) {
                                            audio.playCollection(offline.offlineTracks, startIndex: idx, title: "📥 Офлайн-треки")
                                        }
                                    }
                                }
                                .padding(.horizontal, 14)
                                .padding(.bottom, 84)
                            }
                        }
                    }
                } else {
                    VStack(spacing: 12) {
                        Button {
                            showFileImporter = true
                        } label: {
                            Label("Импортировать MP3 / M4A / FLAC с iPhone", systemImage: "folder.badge.plus")
                                .font(.subheadline.weight(.bold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                                .background(audio.accentColor)
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }
                        .padding(.horizontal, 14)

                        ScrollView {
                            LazyVStack(spacing: 8) {
                                ForEach(Array(audio.localFiles.enumerated()), id: \.element.uid) { idx, track in
                                    HStack {
                                        TrackRowView(track: track, audio: audio) {
                                            audio.playCollection(audio.localFiles, startIndex: idx, title: "Файлы iPhone")
                                        }
                                        Button {
                                            audio.deleteLocalFile(track)
                                        } label: {
                                            Image(systemName: "trash").foregroundColor(.red).padding(8)
                                        }
                                    }
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 84)
                        }
                    }
                }
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("Библиотека")
            .fileImporter(
                isPresented: $showFileImporter,
                allowedContentTypes: [.audio],
                allowsMultipleSelection: true
            ) { result in
                if case .success(let urls) = result {
                    audio.importLocalFiles(urls)
                }
            }
        }
    }
}

// MARK: - Tab 4: Search & SoundCloud Links

private struct SearchTab: View {
    @ObservedObject var audio: AudioEngineManager
    @State private var query = ""
    @State private var results: [SCTrack] = []
    @State private var searching = false

    private let chips = ["phonk", "lofi chill", "deep house", "russian rap", "drum and bass", "slowed reverb"]

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                HStack(spacing: 8) {
                    TextField("Поиск или ссылка soundcloud.com...", text: $query)
                        .padding(10)
                        .background(AppTheme.card)
                        .cornerRadius(9)
                        .submitLabel(.search)
                        .onSubmit { runSearch() }

                    Button("Найти") { runSearch() }
                        .font(.subheadline.weight(.bold))
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(audio.accentColor).foregroundColor(.white).cornerRadius(9)
                }
                .padding(.horizontal, 14)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(chips, id: \.self) { c in
                            Button(c) {
                                query = c
                                runSearch()
                            }
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(AppTheme.elev).foregroundColor(.white).cornerRadius(99)
                        }
                    }
                    .padding(.horizontal, 14)
                }

                if searching {
                    ProgressView().tint(audio.accentColor).padding(.top, 30)
                    Spacer()
                } else {
                    ScrollView {
                        LazyVStack(spacing: 8) {
                            ForEach(Array(results.enumerated()), id: \.element.uid) { idx, track in
                                TrackRowView(track: track, audio: audio) {
                                    audio.playCollection(results, startIndex: idx, title: "Поиск: \(query)")
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.bottom, 84)
                    }
                }
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("Поиск SoundCloud")
        }
    }

    private func runSearch() {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        searching = true
        Task {
            defer { searching = false }
            if q.lowercased().contains("soundcloud.com") || q.lowercased().contains("soundcloud.app.goo.gl") {
                do {
                    let res = try await SoundCloudAPI.shared.resolveSoundCloudUrl(q)
                    if !res.tracks.isEmpty {
                        audio.playCollection(res.tracks, startIndex: 0, title: res.title)
                        audio.showToast("Включено: \(res.title)")
                        query = ""
                    }
                } catch {
                    audio.showToast(error.localizedDescription)
                }
                return
            }
            if q.lowercased().hasPrefix("http://") || q.lowercased().hasPrefix("https://") {
                audio.showToast("Это не ссылка SoundCloud")
                return
            }
            do {
                results = try await SoundCloudAPI.shared.searchTracks(q)
            } catch {
                audio.showToast("Ошибка поиска: \(error.localizedDescription)")
            }
        }
    }
}

// MARK: - Tab 5: Settings, TrollStore/SideStore Updater, Theme, Stats & Account

private struct SettingsAndPCTab: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var offline: OfflineStore
    @ObservedObject var updater: AppUpdater
    @Binding var showLogin: Bool
    @Binding var showLogoutConfirm: Bool
    @Binding var showEQ: Bool
    @Binding var showStats: Bool

    var body: some View {
        NavigationStack {
            Form {
                // In-App Updater (AltStore Classic)
                Section("🔄 Обновления (AltStore)") {
                    HStack {
                        Text("Версия")
                        Spacer()
                        let commit = updater.installedBuildCommit.isEmpty ? "" : " (\(updater.installedBuildCommit))"
                        Text("v\(updater.installedVersion)\(commit)")
                            .font(.caption.monospaced())
                            .foregroundColor(.gray)
                    }

                    Button {
                        Task { await updater.checkForUpdates(manual: true) }
                    } label: {
                        HStack {
                            Label("Проверить обновления", systemImage: "arrow.clockwise")
                            Spacer()
                            if updater.isChecking { ProgressView().tint(audio.accentColor) }
                        }
                    }

                    if !updater.lastCheckMessage.isEmpty {
                        Text(updater.lastCheckMessage)
                            .font(.caption)
                            .foregroundColor(updater.status.available ? audio.accentColor : .green)
                    }

                    Button {
                        updater.openAltStoreForUpdate()
                    } label: {
                        Label("🔄 Открыть AltStore для обновления", systemImage: "arrow.down.app.fill")
                            .foregroundColor(audio.accentColor)
                            .font(.subheadline.weight(.bold))
                    }

                    Button {
                        UIPasteboard.general.string = updater.altStoreSourceURL
                        audio.showToast("Ссылка источника AltStore скопирована 📋")
                    } label: {
                        Label("📋 Скопировать ссылку источника AltStore", systemImage: "link")
                    }
                }

                Section("🎨 Тема и Акцент") {
                    ColorPicker("Свой RGB-акцент", selection: Binding(
                        get: { audio.accentColor },
                        set: { audio.accentHex = $0.toHexString() }
                    ))
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(AppTheme.accentPresets, id: \.hex) { preset in
                                Button {
                                    audio.accentHex = preset.hex
                                } label: {
                                    Circle()
                                        .fill(Color(hex: preset.hex))
                                        .frame(width: 28, height: 28)
                                        .overlay(
                                            Circle().stroke(Color.white, lineWidth: audio.accentHex.lowercased() == preset.hex ? 2.5 : 0)
                                        )
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }

                Section("Звук, EQ, FX и Статистика") {
                    Button {
                        showEQ = true
                    } label: {
                        HStack {
                            Label("10-полосный EQ, Авто ИИ & FX", systemImage: "slider.vertical.3")
                            Spacer()
                            Text(audio.eqEnabled ? audio.eqPreset.shortTitle : (audio.fxPreset != .none ? audio.fxPreset.shortTitle : "Выкл"))
                                .foregroundColor(audio.accentColor)
                        }
                    }

                    Button {
                        showStats = true
                    } label: {
                        Label("📊 Статистика (Mini-Wrapped) и История", systemImage: "chart.bar.fill")
                    }

                    HStack {
                        Label("📥 Офлайн-треки", systemImage: "arrow.down.circle")
                        Spacer()
                        Text("\(offline.entries.count) · \(formatBytes(offline.totalBytes))")
                            .font(.caption)
                            .foregroundColor(.gray)
                    }
                    if !offline.entries.isEmpty {
                        Button("Очистить офлайн-кэш", role: .destructive) {
                            offline.clearAll()
                            audio.showToast("Офлайн-кэш очищен")
                        }
                    }
                }

                Section("Аккаунт SoundCloud") {
                    if let user = audio.scUser {
                        HStack(spacing: 12) {
                            ArtworkView(url: user.avatarUrl, size: 44, accent: audio.accentColor, fallbackIcon: "person.fill", cornerRadius: 22)
                            VStack(alignment: .leading) {
                                Text(user.username).font(.headline)
                                Text("Любимых треков: \(audio.likes.count)").font(.caption).foregroundColor(.gray)
                            }
                        }
                        Button("Выйти из SoundCloud", role: .destructive) {
                            showLogoutConfirm = true
                        }
                    } else {
                        Button("Войти в SoundCloud") { showLogin = true }
                            .foregroundColor(audio.accentColor)
                    }
                }

                Section("Вывод звука (опционально: Пульт для ПК)") {
                    Picker("Где играть музыку", selection: $audio.outputTarget) {
                        Text("🎧 Прямо на iPhone (автономно)").tag(OutputTarget.iphone)
                        Text("🖥 Отправлять в наушники ПК").tag(OutputTarget.pcRemote)
                    }
                    .pickerStyle(.inline)

                    TextField("http://192.168.1.100:3456", text: $audio.pcHost)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .font(.footnote.monospaced())
                }

                Section("👤 О разработчике") {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("SoundBridge · open-source (MIT)")
                            .font(.subheadline.weight(.bold))
                        Text("Создатель: Krigan (@Sponak)")
                            .font(.caption)
                            .foregroundColor(.gray)
                    }
                    if let gh = URL(string: "https://github.com/Sponak/soundbridge-sc") {
                        Link("⭐ GitHub репозиторий SoundBridge", destination: gh)
                    }
                    if let hob = URL(string: "https://hobsec.top/") {
                        Link("🛡 Другой проект автора: НОВ (hobsec.top)", destination: hob)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(AppTheme.bg.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                Color.clear.frame(height: audio.currentTrack != nil ? 96 : 20)
            }
            .navigationTitle("Настройки")
        }
    }
}

// MARK: - Shared Components

private struct TrackRowView: View {
    let track: SCTrack
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var shuffleStore = SmartShuffleStore.shared
    @ObservedObject var offline = OfflineStore.shared
    var onPlay: () -> Void

    var body: some View {
        let isNow = audio.currentTrack?.canonicalKey == track.canonicalKey
        let isPl = shuffleStore.isPlayed(track)
        let isLiked = audio.likedIds.contains(track.scId)
        let isOff = offline.isOffline(track.scId)

        HStack(spacing: 10) {
            ArtworkView(
                url: track.artworkUrl,
                scId: track.scId,
                size: 50,
                accent: audio.accentColor,
                fallbackIcon: track.source == .local ? "music.note" : "cloud.fill"
            )
            VStack(alignment: .leading, spacing: 3) {
                Text("\(isOff ? "📥 " : "")\(track.title)")
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(isNow ? audio.accentColor : .white)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(track.artist)
                        .font(.caption)
                        .foregroundColor(.gray)
                        .lineLimit(1)
                    if isPl {
                        Text("✓")
                            .font(.caption2.weight(.bold))
                            .foregroundColor(.green)
                    }
                }
            }
            Spacer()
            if track.source == .soundcloud {
                Menu {
                    Button {
                        audio.startTrackWave(track)
                    } label: {
                        Label("🌊 Волна по треку", systemImage: "water.waves")
                    }
                    Button {
                        audio.addToQueue(track, playNext: true)
                    } label: {
                        Label("⏭ Включить следующим", systemImage: "text.insert")
                    }
                    Button {
                        audio.addToQueue(track, playNow: false)
                    } label: {
                        Label("➕ В конец очереди", systemImage: "text.append")
                    }
                    Button {
                        if isOff {
                            offline.removeTrack(scId: track.scId)
                            audio.showToast("Удалено из офлайна")
                        } else {
                            audio.showToast("⬇ Скачиваю офлайн...")
                            Task {
                                let ok = await offline.downloadTrack(track)
                                audio.showToast(ok ? "✅ Сохранено офлайн!" : "Не удалось скачать")
                            }
                        }
                    } label: {
                        Label(isOff ? "🗑 Удалить из офлайна" : "⬇ Сохранить офлайн", systemImage: isOff ? "trash" : "arrow.down.circle")
                    }
                    Button {
                        Task { await audio.toggleLike(track) }
                    } label: {
                        Label(isLiked ? "💔 Убрать лайк" : "♥ Лайкнуть", systemImage: isLiked ? "heart.slash" : "heart")
                    }
                    if !track.permalinkUrl.isEmpty {
                        Button {
                            UIPasteboard.general.string = track.permalinkUrl
                            audio.showToast("Ссылка скопирована 🔗")
                        } label: {
                            Label("🔗 Копировать ссылку", systemImage: "link")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.gray)
                        .frame(width: 32, height: 32)
                }
            }
        }
        .padding(10)
        .background(isNow ? audio.accentColor.opacity(0.14) : AppTheme.card)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(isNow ? audio.accentColor.opacity(0.5) : AppTheme.border, lineWidth: 1))
        .cornerRadius(10)
        .contentShape(Rectangle())
        .onTapGesture {
            if isNow { audio.togglePlayPause() } else { onPlay() }
        }
    }
}

private struct PlaylistDetailSheet: View {
    let playlist: SCPlaylist
    let tracks: [SCTrack]
    let isLoading: Bool
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var offline = OfflineStore.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    ArtworkView(url: playlist.artworkUrl, size: 170, accent: audio.accentColor, cornerRadius: 14)
                    Text(playlist.title).font(.title3.weight(.bold)).multilineTextAlignment(.center)
                    Text("\(playlist.subtitle) · \(tracks.count) трек.").font(.caption).foregroundColor(.gray)

                    HStack(spacing: 8) {
                        Button("▶ По порядку") {
                            audio.playCollection(tracks, startIndex: 0, title: playlist.title, forceOrder: true)
                            dismiss()
                        }
                        .font(.caption.weight(.bold))
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                        .background(audio.accentColor).foregroundColor(.white).cornerRadius(9)

                        Button("🔀 Перемешать") {
                            audio.playCollection(tracks, title: playlist.title, smartShuffle: true)
                            dismiss()
                        }
                        .font(.caption.weight(.bold))
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                        .background(AppTheme.elev).foregroundColor(.white).cornerRadius(9)

                        Button("⬇ Офлайн") {
                            offline.downloadCollection(tracks)
                        }
                        .font(.caption.weight(.bold))
                        .padding(.horizontal, 12).padding(.vertical, 10)
                        .background(Color.green.opacity(0.2)).foregroundColor(.green).cornerRadius(9)
                    }

                    if isLoading && tracks.isEmpty {
                        ProgressView().tint(audio.accentColor).padding(.top, 20)
                    } else {
                        LazyVStack(spacing: 8) {
                            ForEach(Array(tracks.enumerated()), id: \.element.uid) { idx, t in
                                TrackRowView(track: t, audio: audio) {
                                    audio.playCollection(tracks, startIndex: idx, title: playlist.title)
                                }
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Закрыть") { dismiss() }.foregroundColor(audio.accentColor)
                }
            }
        }
    }
}
