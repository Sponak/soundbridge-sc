import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @ObservedObject var audio = AudioEngineManager.shared
    @ObservedObject var shuffleStore = SmartShuffleStore.shared

    @State private var selectedTab: Int = 0
    @State private var showLogin = false
    @State private var showNowPlaying = false
    @State private var showEQ = false
    @State private var showQueue = false
    @State private var showLogoutConfirm = false
    @State private var openedPlaylist: SCPlaylist? = nil
    @State private var openedPlaylistTracks: [SCTrack] = []
    @State private var loadingPlaylist = false

    var body: some View {
        ZStack(alignment: .bottom) {
            TabView(selection: $selectedTab) {
                HomeRecsTab(
                    audio: audio,
                    showLogin: $showLogin,
                    onOpenPlaylist: openPlaylist
                )
                .tabItem { Label("Главная", systemImage: "house.fill") }
                .tag(0)

                FeedTab(audio: audio, showLogin: $showLogin)
                    .tabItem { Label("Лента", systemImage: "bolt.fill") }
                    .tag(1)

                LibraryTab(
                    audio: audio,
                    shuffleStore: shuffleStore,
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
                    showLogin: $showLogin,
                    showLogoutConfirm: $showLogoutConfirm,
                    showEQ: $showEQ
                )
                .tabItem { Label("ПК / Акк", systemImage: "headphones") }
                .tag(4)
            }
            .tint(AppTheme.scOrange)

            // Sticky Mini-Player right above TabBar
            if audio.currentTrack != nil {
                MiniPlayerBar(
                    audio: audio,
                    showNowPlaying: $showNowPlaying,
                    showEQ: $showEQ,
                    showQueue: $showQueue
                )
                .padding(.bottom, 49)
            }

            // Toast Overlay
            if let toast = audio.toastMessage {
                Text(toast)
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Color.black.opacity(0.88))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(AppTheme.scOrange.opacity(0.6), lineWidth: 1))
                    .cornerRadius(10)
                    .padding(.bottom, audio.currentTrack != nil ? 116 : 64)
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
            NowPlayingSheet(audio: audio, showEQ: $showEQ, showQueue: $showQueue)
        }
        .sheet(isPresented: $showEQ) {
            EqualizerSheet(audio: audio)
        }
        .sheet(isPresented: $showQueue) {
            QueueSheet(audio: audio)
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

// MARK: - Tab 1: Home / Recommendations

private struct HomeRecsTab: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showLogin: Bool
    var onOpenPlaylist: (SCPlaylist) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if audio.scUser == nil {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Войди в свой SoundCloud ☁️")
                                .font(.headline.weight(.bold))
                            Text("Подтянутся все твои любимые треки, плейлисты, лента и персональные реки + умная перемешка без повторов и 10-полосный Авто-ИИ эквалайзер.")
                                .font(.caption)
                                .foregroundColor(.gray)
                            Button {
                                showLogin = true
                            } label: {
                                Text("Войти в SoundCloud")
                                    .font(.subheadline.weight(.bold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 11)
                                    .background(AppTheme.scOrange)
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
                                    .background(AppTheme.scOrange)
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
                                                ArtworkView(url: item.artworkUrl, size: 138, cornerRadius: 10)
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
                                Text("🌊 Волна по твоим любимым")
                                    .font(.headline.weight(.bold))
                                Spacer()
                                Button("🔀 Волна") {
                                    audio.playCollection(audio.waveTracks, title: "Волна по любимым", smartShuffle: true)
                                }
                                .font(.caption.weight(.bold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(AppTheme.scOrange)
                                .foregroundColor(.white)
                                .cornerRadius(8)
                            }
                            ForEach(Array(audio.waveTracks.enumerated()), id: \.element.uid) { idx, track in
                                TrackRowView(track: track, audio: audio) {
                                    audio.playCollection(audio.waveTracks, startIndex: idx, title: "Волна по любимым")
                                }
                            }
                        }
                    }
                }
                .padding(16)
                .padding(.bottom, 80)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("SoundBridge ☁️")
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
                            .background(AppTheme.scOrange).foregroundColor(.white).cornerRadius(9)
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
                        .padding(.bottom, 80)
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

// MARK: - Tab 3: Library (Likes + Playlists + Local iPhone Files)

private struct LibraryTab: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var shuffleStore: SmartShuffleStore
    @Binding var showLogin: Bool
    var onOpenPlaylist: (SCPlaylist) -> Void

    @State private var segment = 0
    @State private var filterText = ""
    @State private var hidePlayed = false
    @State private var showFileImporter = false

    private var filteredLikes: [SCTrack] {
        let q = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return audio.likes.filter { t in
            if hidePlayed && shuffleStore.isPlayed(t) { return false }
            if q.isEmpty { return true }
            return t.title.lowercased().contains(q) || t.artist.lowercased().contains(q)
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                Picker("Раздел", selection: $segment) {
                    Text("♥ Любимые").tag(0)
                    Text("📀 Плейлисты").tag(1)
                    Text("📂 Файлы").tag(2)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 14)

                if segment == 0 {
                    if audio.scUser == nil {
                        Spacer()
                        Button("Войти в SoundCloud") { showLogin = true }
                            .padding(.horizontal, 20).padding(.vertical, 11)
                            .background(AppTheme.scOrange).foregroundColor(.white).cornerRadius(10)
                        Spacer()
                    } else {
                        let st = shuffleStore.stats(for: audio.likes)
                        VStack(spacing: 8) {
                            HStack {
                                Text("Новых: \(st.remaining) из \(st.total)")
                                    .font(.caption.weight(.bold))
                                Spacer()
                                Toggle("Скрыть просл.", isOn: $hidePlayed)
                                    .labelsHidden()
                                    .tint(AppTheme.scOrange)
                                Button("↺ Сброс") {
                                    shuffleStore.resetAll()
                                    audio.showToast("История прослушанных сброшена")
                                }
                                .font(.caption2.weight(.bold))
                                .padding(.horizontal, 8).padding(.vertical, 5)
                                .background(AppTheme.elev).cornerRadius(6)
                            }
                            HStack(spacing: 8) {
                                Button("🔀 Перемешать ВСЕ") { audio.playLikesSmartShuffle(includePlayed: true) }
                                    .font(.caption.weight(.bold))
                                    .frame(maxWidth: .infinity).padding(.vertical, 9)
                                    .background(AppTheme.scOrange).foregroundColor(.white).cornerRadius(8)
                                Button("✨ Только новые") { audio.playLikesSmartShuffle(includePlayed: false) }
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
                                        let pool = hidePlayed ? audio.likes.filter { !shuffleStore.isPlayed($0) } : audio.likes
                                        let start = pool.firstIndex(where: { $0.scId == track.scId }) ?? 0
                                        audio.playCollection(pool, startIndex: start, title: "Мои любимые")
                                    }
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 80)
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
                                            ArtworkView(url: pl.artworkUrl, size: 160, cornerRadius: 10)
                                            Text(pl.title).font(.caption.weight(.bold)).foregroundColor(.white).lineLimit(1)
                                            Text("\(pl.trackCount) трек.").font(.caption2).foregroundColor(.gray)
                                        }
                                    }
                                }
                            }
                            .padding(14)
                            .padding(.bottom, 80)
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
                                .background(AppTheme.scOrange)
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
                            .padding(.bottom, 80)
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

    private let chips = ["phonk", "lofi chill", "deep house", "russian rap", "drum and bass"]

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
                        .background(AppTheme.scOrange).foregroundColor(.white).cornerRadius(9)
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
                    ProgressView().tint(AppTheme.scOrange).padding(.top, 30)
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
                        .padding(.bottom, 80)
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

// MARK: - Tab 5: Account, Output Mode (iPhone vs PC) & EQ

private struct SettingsAndPCTab: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showLogin: Bool
    @Binding var showLogoutConfirm: Bool
    @Binding var showEQ: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section("Вывод звука") {
                    Picker("Где играть музыку", selection: $audio.outputTarget) {
                        Text("🎧 Прямо на iPhone (автономно)").tag(OutputTarget.iphone)
                        Text("🖥 Отправлять в наушники ПК").tag(OutputTarget.pcRemote)
                    }
                    .pickerStyle(.inline)

                    TextField("Адрес ПК SoundBridge", text: $audio.pcHost)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .font(.footnote.monospaced())
                    HStack {
                        Button("Wi-Fi ПК") { audio.pcHost = "http://192.168.31.29:3456" }
                            .font(.caption.weight(.semibold))
                        Spacer()
                        Button("Tailscale ПК") { audio.pcHost = "http://100.107.166.0:3456" }
                            .font(.caption.weight(.semibold))
                    }
                }

                Section("Звук и Эквалайзер") {
                    Button {
                        showEQ = true
                    } label: {
                        HStack {
                            Label("10-полосный EQ & Авто ИИ", systemImage: "slider.vertical.3")
                            Spacer()
                            Text(audio.eqEnabled ? audio.eqPreset.shortTitle : "Выкл")
                                .foregroundColor(AppTheme.scOrange)
                        }
                    }
                }

                Section("Аккаунт SoundCloud") {
                    if let user = audio.scUser {
                        HStack(spacing: 12) {
                            ArtworkView(url: user.avatarUrl, size: 44, fallbackIcon: "person.fill", cornerRadius: 22)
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
                            .foregroundColor(AppTheme.scOrange)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("ПК и Настройки")
        }
    }
}

// MARK: - Shared Components

private struct TrackRowView: View {
    let track: SCTrack
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var shuffleStore = SmartShuffleStore.shared
    var onPlay: () -> Void

    var body: some View {
        let isNow = audio.currentTrack?.canonicalKey == track.canonicalKey
        let isPl = shuffleStore.isPlayed(track)
        let isLiked = audio.likedIds.contains(track.scId)

        HStack(spacing: 10) {
            ArtworkView(url: track.artworkUrl, size: 50, fallbackIcon: track.source == .local ? "music.note" : "cloud.fill")
            VStack(alignment: .leading, spacing: 3) {
                Text(track.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundColor(isNow ? AppTheme.scOrange : .white)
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
                Button {
                    Task { await audio.toggleLike(track) }
                } label: {
                    Image(systemName: isLiked ? "heart.fill" : "heart")
                        .foregroundColor(isLiked ? AppTheme.scOrange : .gray)
                        .padding(6)
                }
            }
            Button { audio.addToQueue(track, playNow: false) } label: {
                Image(systemName: "plus.circle")
                    .foregroundColor(.gray)
                    .padding(4)
            }
        }
        .padding(10)
        .background(isNow ? AppTheme.scOrange.opacity(0.14) : AppTheme.card)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(isNow ? AppTheme.scOrange.opacity(0.5) : AppTheme.border, lineWidth: 1))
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
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    ArtworkView(url: playlist.artworkUrl, size: 170, cornerRadius: 14)
                    Text(playlist.title).font(.title3.weight(.bold)).multilineTextAlignment(.center)
                    Text("\(playlist.subtitle) · \(tracks.count) трек.").font(.caption).foregroundColor(.gray)

                    HStack(spacing: 10) {
                        Button("▶ По порядку") {
                            audio.playCollection(tracks, startIndex: 0, title: playlist.title, forceOrder: true)
                            dismiss()
                        }
                        .font(.caption.weight(.bold))
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                        .background(AppTheme.scOrange).foregroundColor(.white).cornerRadius(9)

                        Button("🔀 Перемешать") {
                            audio.playCollection(tracks, title: playlist.title, smartShuffle: true)
                            dismiss()
                        }
                        .font(.caption.weight(.bold))
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                        .background(AppTheme.elev).foregroundColor(.white).cornerRadius(9)
                    }

                    if isLoading && tracks.isEmpty {
                        ProgressView().tint(AppTheme.scOrange).padding(.top, 20)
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
                    Button("Закрыть") { dismiss() }.foregroundColor(AppTheme.scOrange)
                }
            }
        }
    }
}
