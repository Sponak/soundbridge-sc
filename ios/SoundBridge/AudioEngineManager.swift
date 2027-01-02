import Foundation
import AVFoundation
import Accelerate
import MediaPlayer
import UIKit
import SwiftUI

@MainActor
final class AudioEngineManager: ObservableObject {
    static let shared = AudioEngineManager()

    // Playback & Queue State
    @Published var queue: [SCTrack] = []
    @Published var currentIndex: Int = -1
    @Published var queueTitle: String = ""
    @Published var isPlaying: Bool = false
    @Published var isLoadingTrack: Bool = false
    @Published var position: Double = 0
    @Published var duration: Double = 0
    @Published var shuffleEnabled: Bool = true
    @Published var repeatMode: RepeatMode = .off
    @Published var toastMessage: String? = nil

    // Infinite Waves State
    @Published var waveMode: WaveMode = .discovery {
        didSet { UserDefaults.standard.set(waveMode.rawValue, forKey: "sb_wave_mode") }
    }
    @Published var waveMood: WaveMood = .all {
        didSet { UserDefaults.standard.set(waveMood.rawValue, forKey: "sb_wave_mood") }
    }
    @Published var activeWaveKind: ActiveWaveKind = .none
    @Published var isStartingWave: Bool = false

    // Accent Color (synced across whole iOS UI)
    @Published var accentHex: String = "#ff5500" {
        didSet { UserDefaults.standard.set(accentHex, forKey: "sb_accent_hex") }
    }
    var accentColor: Color { Color(hex: accentHex) }

    // Sleep Timer
    @Published var sleepTimerEnd: Date? = nil
    @Published var sleepMinutesRemaining: Int = 0

    // Fallback WebView track for honest SoundCloud like when API returns 403/DataDome
    @Published var pendingLikeWebTrack: SCTrack? = nil

    // Output mode: iPhone native vs PC SoundBridge Remote
    @Published var outputTarget: OutputTarget = .iphone {
        didSet { UserDefaults.standard.set(outputTarget.rawValue, forKey: "sb_output_target") }
    }
    @Published var pcHost: String = "http://192.168.1.100:3456" {
        didSet { UserDefaults.standard.set(pcHost, forKey: "sb_pc_host") }
    }

    // Account & Library State
    @Published var scUser: SCUser? = nil
    @Published var likes: [SCTrack] = []
    @Published var likedIds: Set<String> = []
    @Published var playlists: [SCPlaylist] = []
    @Published var streamFeed: [SCTrack] = []
    @Published var recShelves: [RecShelf] = []
    @Published var waveTracks: [SCTrack] = []
    @Published var localFiles: [SCTrack] = []
    @Published var isLoadingFeeds: Bool = false
    @Published var feedError: String? = nil
    @Published var sessionExpired: Bool = false

    // 10-Band Equalizer & Local Auto-AI State
    static let eqFreqs: [Float] = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    static let eqLabels: [String] = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"]
    @Published var eqEnabled: Bool = false
    @Published var eqPreset: EQPresetKey = .auto
    @Published var eqBands: [Float] = Array(repeating: 0, count: 10)
    @Published var aiSummary: String = "Эквалайзер выключен. Включи его для пресетов или Авто ИИ."
    @Published var aiZoneSub: Double = 0.15
    @Published var aiZoneLow: Double = 0.15
    @Published var aiZoneMid: Double = 0.15
    @Published var aiZoneHigh: Double = 0.15

    // Native Audio FX State (Slowed + Reverb, Nightcore, Hall, Underwater, Lo-Fi, Speed & Pitch)
    @Published var fxPreset: FXPresetKey = .none
    @Published var playbackSpeed: Float = 1.0
    @Published var pitchCents: Float = 0.0

    var currentTrack: SCTrack? {
        guard currentIndex >= 0 && currentIndex < queue.count else { return nil }
        return queue[currentIndex]
    }

    // Private audio engine objects: playerNode -> timePitchNode -> eqNode -> reverbNode -> mainMixerNode
    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let timePitchNode = AVAudioUnitTimePitch()
    private let eqNode = AVAudioUnitEQ(numberOfBands: 10)
    private let reverbNode = AVAudioUnitReverb()
    private var currentAudioFile: AVAudioFile?
    private var fileSampleRate: Double = 44100
    private var fileLengthFrames: AVAudioFramePosition = 0
    private var seekFrameOffset: AVAudioFramePosition = 0
    private var engineConfigured = false
    private var usingAVPlayer = false
    private var avPlayer: AVPlayer?
    private var avEndObserver: Any?
    private var avFailObserver: Any?
    private var lastEngineFormat: AVAudioFormat?
    private var playbackGen: UInt64 = 0
    private var wasPlayingBeforeInterruption = false

    private var originalQueueOrder: [SCTrack] = []
    private var loadTask: Task<Void, Never>?
    private var progressTimer: Timer?
    private var markedCurrentPlayed = false
    private var consecutiveSkips = 0
    private var cachedArtworkImage: UIImage?
    private var cachedArtworkTrackId: String?
    private var isExtendingWave = false
    private var prefetchedTrackId: String?

    // Auto-AI spectrum tracking
    private var aiBaseBands: [Float] = Array(repeating: 0, count: 10)
    private var aiBaseLabel: String = "Адаптивный профиль"
    private var aiSampleCount: Int = 0
    private var aiAvgSub: Float = 0
    private var aiAvgLow: Float = 0
    private var aiAvgMid: Float = 0
    private var aiAvgHigh: Float = 0
    private var aiLastUpdate: Date = .distantPast

    private var sessionFileURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("sb_last_session.json")
    }

    private init() {
        let d = UserDefaults.standard
        if let savedTarget = d.string(forKey: "sb_output_target"),
           let t = OutputTarget(rawValue: savedTarget) { outputTarget = t }
        if let savedHost = d.string(forKey: "sb_pc_host"), !savedHost.isEmpty {
            pcHost = savedHost
        }
        if let wm = d.string(forKey: "sb_wave_mode"), let m = WaveMode(rawValue: wm) { waveMode = m }
        if let md = d.string(forKey: "sb_wave_mood"), let m = WaveMood(rawValue: md) { waveMood = m }
        if let hex = d.string(forKey: "sb_accent_hex"), hex.count == 7 { accentHex = hex }

        loadSavedEQ()
        setupAudioSession()
        setupEngine()
        setupRemoteCommands()
        loadLocalFiles()
        restoreLastSession()
        startProgressTimer()

        Task {
            await refreshAccountAndFeeds()
            await AppUpdater.shared.checkForUpdates(manual: false)
        }
    }

    // MARK: - Toast Helper

    func showToast(_ msg: String) {
        toastMessage = msg
        Task {
            try? await Task.sleep(nanoseconds: 2_800_000_000)
            if self.toastMessage == msg { self.toastMessage = nil }
        }
    }

    // MARK: - Session Persistence (Restores Last Track Paused)

    func persistSession() {
        guard !queue.isEmpty && currentIndex >= 0 else {
            try? FileManager.default.removeItem(at: sessionFileURL)
            return
        }
        let limited = Array(queue.prefix(160))
        let safeIdx = min(currentIndex, max(0, limited.count - 1))
        let sess = SavedSession(queue: limited, currentIndex: safeIdx, queueTitle: queueTitle)
        if let data = try? JSONEncoder().encode(sess) {
            try? data.write(to: sessionFileURL, options: .atomic)
        }
    }

    private func restoreLastSession() {
        guard let data = try? Data(contentsOf: sessionFileURL),
              let sess = try? JSONDecoder().decode(SavedSession.self, from: data),
              !sess.queue.isEmpty,
              sess.currentIndex >= 0 && sess.currentIndex < sess.queue.count else { return }
        queue = sess.queue
        originalQueueOrder = sess.queue
        currentIndex = sess.currentIndex
        queueTitle = sess.queueTitle
        duration = sess.queue[sess.currentIndex].durationSec
    }

    // MARK: - Audio Session, Engine & Lock Screen

    private func setupAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            print("AVAudioSession error:", error)
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notif in
            guard let info = notif.userInfo,
                  let typeVal = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeVal) else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                if type == .began {
                    self.wasPlayingBeforeInterruption = self.isPlaying
                    if self.isPlaying { self.pause() }
                } else if type == .ended {
                    let optVal = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                    let opts = AVAudioSession.InterruptionOptions(rawValue: optVal)
                    if self.wasPlayingBeforeInterruption && opts.contains(.shouldResume) {
                        try? AVAudioSession.sharedInstance().setActive(true)
                        self.play()
                    }
                    self.wasPlayingBeforeInterruption = false
                }
            }
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notif in
            guard let info = notif.userInfo,
                  let reasonVal = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: reasonVal) else { return }
            if reason == .oldDeviceUnavailable {
                Task { @MainActor [weak self] in
                    if self?.isPlaying == true { self?.pause() }
                }
            }
        }
    }

    private func setupEngine() {
        guard !engineConfigured else { return }
        engineConfigured = true

        for i in 0..<10 {
            let band = eqNode.bands[i]
            band.filterType = (i == 0) ? .lowShelf : (i == 9 ? .highShelf : .parametric)
            band.frequency = Self.eqFreqs[i]
            band.bandwidth = 1.15
            band.gain = 0
            band.bypass = false
        }

        reverbNode.loadFactoryPreset(.largeHall2)
        reverbNode.wetDryMix = 0

        engine.attach(playerNode)
        engine.attach(timePitchNode)
        engine.attach(eqNode)
        engine.attach(reverbNode)

        engine.connect(playerNode, to: timePitchNode, format: nil)
        engine.connect(timePitchNode, to: eqNode, format: nil)
        engine.connect(eqNode, to: reverbNode, format: nil)
        engine.connect(reverbNode, to: engine.mainMixerNode, format: nil)

        applyEQToNode()
        applyFXToNode()

        // Install real-time FFT tap on mainMixerNode for Auto-AI EQ!
        let mixerFormat = engine.mainMixerNode.outputFormat(forBus: 0)
        if mixerFormat.sampleRate > 0 && mixerFormat.channelCount > 0 {
            engine.mainMixerNode.installTap(onBus: 0, bufferSize: 1024, format: mixerFormat) { [weak self] buffer, _ in
                self?.processAudioBufferForAI(buffer: buffer, sampleRate: Float(mixerFormat.sampleRate))
            }
        }
    }

    private func setupRemoteCommands() {
        let cmd = MPRemoteCommandCenter.shared()
        cmd.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.play() }
            return .success
        }
        cmd.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }
        cmd.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.togglePlayPause() }
            return .success
        }
        cmd.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.nextTrack(manual: true) }
            return .success
        }
        cmd.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.prevTrack() }
            return .success
        }
        cmd.changePlaybackPositionCommand.addTarget { [weak self] ev in
            guard let posEv = ev as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            Task { @MainActor in self?.seek(to: posEv.positionTime) }
            return .success
        }
    }

    private func updateNowPlayingInfo() {
        guard let track = currentTrack else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title,
            MPMediaItemPropertyArtist: track.artist,
            MPMediaItemPropertyAlbumTitle: queueTitle.isEmpty ? "SoundBridge" : queueTitle,
            MPMediaItemPropertyPlaybackDuration: duration > 0 ? duration : track.durationSec,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Double(playbackSpeed) : 0.0,
        ]
        if let img = cachedArtworkImage, cachedArtworkTrackId == track.uid {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        } else if !track.scId.isEmpty,
                  let localArt = OfflineStore.shared.artworkURL(for: track.scId),
                  let data = try? Data(contentsOf: localArt),
                  let img = UIImage(data: data) {
            cachedArtworkImage = img
            cachedArtworkTrackId = track.uid
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        } else if let artStr = track.artworkUrl, let artUrl = URL(string: artStr) {
            let uid = track.uid
            Task {
                if let (data, _) = try? await URLSession.shared.data(from: artUrl),
                   let img = UIImage(data: data) {
                    self.cachedArtworkImage = img
                    self.cachedArtworkTrackId = uid
                    self.updateNowPlayingInfo()
                }
            }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    // MARK: - Account & Data Loading

    func refreshAccountAndFeeds() async {
        isLoadingFeeds = true
        feedError = nil
        defer { isLoadingFeeds = false }

        if let cached = SoundCloudAPI.shared.cachedUser {
            scUser = cached
        }

        // 1. Warm up client_id ONCE so parallel requests don't race or fail silently
        do {
            _ = try await SoundCloudAPI.shared.getClientId(force: false)
        } catch {
            feedError = error.localizedDescription
            return
        }

        // 2. Verify logged-in user (keeps cachedUser on transient network glitches, detects 401 session expiry)
        if SoundCloudAPI.shared.oauthToken != nil {
            scUser = await SoundCloudAPI.shared.getMe(force: true)
            sessionExpired = SoundCloudAPI.shared.sessionExpired
        } else {
            scUser = nil
            sessionExpired = false
        }

        // 3. Load recs, likes, playlists & feed in parallel — each updates UI immediately as it completes!
        let hasValidSession = (scUser != nil && !sessionExpired)
        let knownLikes = self.likes

        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                let recs = await SoundCloudAPI.shared.getRecommendations(knownLikes: knownLikes)
                await MainActor.run {
                    self.recShelves = recs.shelves
                    self.waveTracks = recs.waveTracks
                    if SoundCloudAPI.shared.sessionExpired {
                        self.sessionExpired = true
                    }
                }
            }

            if hasValidSession {
                group.addTask {
                    do {
                        let loadedLikes = try await SoundCloudAPI.shared.getMyLikes(force: false)
                        await MainActor.run {
                            self.likes = loadedLikes
                            self.likedIds = Set(loadedLikes.map { $0.scId })
                        }
                    } catch {
                        await MainActor.run {
                            if SoundCloudAPI.shared.sessionExpired {
                                self.sessionExpired = true
                            }
                        }
                    }
                }
                group.addTask {
                    let loadedPlaylists = await SoundCloudAPI.shared.getMyPlaylists()
                    await MainActor.run {
                        self.playlists = loadedPlaylists
                    }
                }
                group.addTask {
                    let loadedFeed = await SoundCloudAPI.shared.getMyStream()
                    await MainActor.run {
                        self.streamFeed = loadedFeed
                    }
                }
            }
        }

        if SoundCloudAPI.shared.sessionExpired {
            sessionExpired = true
        }
        if recShelves.isEmpty && likes.isEmpty && streamFeed.isEmpty && !sessionExpired {
            feedError = "Не удалось загрузить данные SoundCloud (проверь интернет или VPN)"
        }
    }

    func refreshLikesAfterWebView() async {
        if let loadedLikes = try? await SoundCloudAPI.shared.getMyLikes(force: true) {
            likes = loadedLikes
            likedIds = Set(loadedLikes.map { $0.scId })
        }
    }

    func handleLoginToken(_ token: String) async {
        SoundCloudAPI.shared.oauthToken = token
        sessionExpired = false
        feedError = nil
        scUser = await SoundCloudAPI.shared.getMe(force: true)
        if let u = scUser {
            showToast("Добро пожаловать, \(u.username)! ☁️")
            await refreshAccountAndFeeds()
        } else {
            showToast("Токен недействителен — попробуй войти заново")
        }
    }

    func logout() {
        SoundCloudAPI.shared.oauthToken = nil
        scUser = nil
        sessionExpired = false
        likes = []
        likedIds = []
        playlists = []
        streamFeed = []
        waveTracks = []
        showToast("Вышел из SoundCloud")
        Task {
            let recs = await SoundCloudAPI.shared.getRecommendations()
            recShelves = recs.shelves
        }
    }

    func toggleLike(_ track: SCTrack) async {
        guard track.source == .soundcloud, !track.scId.isEmpty else { return }
        guard scUser != nil else {
            showToast("Сначала войди в аккаунт SoundCloud")
            return
        }
        let nextLiked = !likedIds.contains(track.scId)
        do {
            try await SoundCloudAPI.shared.toggleLike(trackId: track.scId, liked: nextLiked)
            if nextLiked { likedIds.insert(track.scId) } else { likedIds.remove(track.scId) }
            showToast(nextLiked ? "♥ Добавлено в любимые" : "Убрано из любимых")
        } catch {
            // Honest fallback: SoundCloud api-v2 often returns 403/DataDome on likes -> open real track page in logged-in WebView!
            if !track.permalinkUrl.isEmpty {
                pendingLikeWebTrack = track
                showToast("Нажми ♥ на странице SoundCloud — синхронизируется само")
            } else {
                showToast("Ошибка лайка: \(error.localizedDescription)")
            }
        }
    }

    // MARK: - Infinite My Wave & Track Wave

    func startMyWave() {
        guard !isStartingWave else { return }
        isStartingWave = true
        showToast("🌊 Запускаю Мою волну...")
        let known = self.likes
        Task {
            defer { isStartingWave = false }
            do {
                let tracks = try await SoundCloudAPI.shared.generateMyWave(mode: waveMode, mood: waveMood, knownLikes: known)
                guard !tracks.isEmpty else {
                    showToast("Не удалось собрать волну — проверь связь")
                    return
                }
                activeWaveKind = .myWave
                replaceQueueAndPlay(tracks, startIndex: 0, title: "🌊 Моя волна (\(waveMood.title))", forceShuffle: false)
                showToast("🌊 Моя волна: \(tracks.count) треков")
            } catch {
                showToast("Ошибка волны: \(error.localizedDescription)")
            }
        }
    }

    func startTrackWave(_ track: SCTrack) {
        guard track.source == .soundcloud && !track.scId.isEmpty else {
            showToast("Волна по треку работает для треков SoundCloud")
            return
        }
        showToast("🌊 Волна по треку: \(track.title)")
        Task {
            let tracks = await SoundCloudAPI.shared.generateTrackWave(seed: track, includeSeed: true)
            guard !tracks.isEmpty else {
                showToast("Не удалось найти похожие треки")
                return
            }
            activeWaveKind = .trackWave(track)
            replaceQueueAndPlay(tracks, startIndex: 0, title: "🌊 Волна: \(track.title)", forceShuffle: false)
        }
    }

    private func extendWaveIfNeeded() {
        guard activeWaveKind != .none, !isExtendingWave else { return }
        let remaining = queue.count - 1 - currentIndex
        guard remaining <= 5 else { return }

        isExtendingWave = true
        let kind = activeWaveKind
        let existingIds = Set(queue.map { $0.scId })
        let wMode = waveMode
        let wMood = waveMood
        let known = self.likes

        Task {
            defer { isExtendingWave = false }
            var more: [SCTrack] = []
            switch kind {
            case .none: return
            case .myWave:
                more = (try? await SoundCloudAPI.shared.generateMyWave(mode: wMode, mood: wMood, knownLikes: known, excludeIds: existingIds)) ?? []
            case .trackWave(let seed):
                let anchor = queue.last ?? seed
                more = await SoundCloudAPI.shared.generateTrackWave(seed: anchor, includeSeed: false, excludeIds: existingIds)
            }

            guard activeWaveKind == kind, !more.isEmpty else { return }
            let fresh = more.map { t -> SCTrack in
                var copy = t
                copy.uid = "sc-\(t.scId)-\(UUID().uuidString.prefix(6))"
                return copy
            }
            queue.append(contentsOf: fresh)
            originalQueueOrder.append(contentsOf: fresh)

            // Trim queue head beyond 220 tracks to keep RAM lean
            if queue.count > 220 && currentIndex > 60 {
                let cut = currentIndex - 20
                queue.removeFirst(cut)
                currentIndex -= cut
            }
            persistSession()
        }
    }

    // MARK: - Strict Queue & Smart Shuffle

    func playLikesSmartShuffle(includePlayed: Bool) {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteSmartShuffle(includePlayed: includePlayed) }
            return
        }
        guard !likes.isEmpty else {
            showToast("Любимые треки ещё не загружены")
            return
        }
        consecutiveSkips = 0
        activeWaveKind = .none
        if includePlayed {
            let shuffled = SmartShuffleStore.shared.fisherYates(likes)
            replaceQueueAndPlay(shuffled, startIndex: 0, title: "Все любимые (Умная перемешка)", forceShuffle: true)
            showToast("Перемешано ВСЕХ любимых: \(shuffled.count) 🔀")
        } else {
            let built = SmartShuffleStore.shared.buildUnplayedOnlyShuffle(likes)
            replaceQueueAndPlay(built.tracks, startIndex: 0, title: "Новые любимые (Умная перемешка)", forceShuffle: true)
            showToast(built.cycleReset
                      ? "Новый круг! Перемешано: \(built.tracks.count) 🔀"
                      : "Только новые: \(built.tracks.count) из \(likes.count) ✨")
        }
    }

    func playCollection(_ tracks: [SCTrack], startIndex: Int = 0, title: String, forceOrder: Bool = false, smartShuffle: Bool = false) {
        guard !tracks.isEmpty else { return }
        if outputTarget == .pcRemote {
            Task { await sendPCRemotePlayTrack(tracks[max(0, min(startIndex, tracks.count - 1))]) }
            return
        }
        consecutiveSkips = 0
        activeWaveKind = .none
        if smartShuffle {
            let shuffled = SmartShuffleStore.shared.fisherYates(tracks)
            replaceQueueAndPlay(shuffled, startIndex: 0, title: title, forceShuffle: true)
        } else {
            replaceQueueAndPlay(tracks, startIndex: startIndex, title: title, forceShuffle: forceOrder ? false : nil)
        }
    }

    private func replaceQueueAndPlay(_ tracks: [SCTrack], startIndex: Int, title: String, forceShuffle: Bool?) {
        let fresh = tracks.map { t -> SCTrack in
            var copy = t
            copy.uid = "\(t.source.rawValue)-\(t.scId)-\(UUID().uuidString.prefix(6))"
            return copy
        }
        originalQueueOrder = fresh
        queueTitle = title

        let safeStart = max(0, min(startIndex, fresh.count - 1))
        if let explicit = forceShuffle {
            shuffleEnabled = explicit
            queue = fresh
            currentIndex = safeStart
        } else if shuffleEnabled && fresh.count > 1 {
            let picked = fresh[safeStart]
            let rest = fresh.enumerated().filter { $0.offset != safeStart }.map { $0.element }
            queue = [picked] + SmartShuffleStore.shared.fisherYates(rest)
            currentIndex = 0
        } else {
            queue = fresh
            currentIndex = safeStart
        }
        persistSession()
        loadCurrentTrack(autoplay: true)
    }

    func addToQueue(_ track: SCTrack, playNow: Bool = false, playNext: Bool = false) {
        if outputTarget == .pcRemote {
            Task { await sendPCRemotePlayTrack(track) }
            return
        }
        var copy = track
        copy.uid = "\(track.source.rawValue)-\(track.scId)-\(UUID().uuidString.prefix(6))"
        if queue.isEmpty || currentIndex < 0 {
            queue = [copy]
            originalQueueOrder = [copy]
            currentIndex = 0
            persistSession()
            loadCurrentTrack(autoplay: true)
        } else if playNow {
            let ins = currentIndex + 1
            queue.insert(copy, at: ins)
            originalQueueOrder.append(copy)
            currentIndex = ins
            persistSession()
            loadCurrentTrack(autoplay: true)
        } else if playNext {
            let ins = min(currentIndex + 1, queue.count)
            queue.insert(copy, at: ins)
            originalQueueOrder.append(copy)
            persistSession()
            showToast("Следующим: \(track.title)")
        } else {
            queue.append(copy)
            originalQueueOrder.append(copy)
            persistSession()
            showToast("В конец очереди: \(track.title)")
        }
    }

    func toggleShuffle() {
        shuffleEnabled.toggle()
        guard queue.count > 1 else { return }
        let cur = currentTrack
        if shuffleEnabled {
            originalQueueOrder = queue
            if currentIndex >= 0 {
                let prefix = Array(queue[0...currentIndex])
                let upcoming = currentIndex + 1 < queue.count ? SmartShuffleStore.shared.fisherYates(Array(queue[(currentIndex + 1)...])) : []
                queue = prefix + upcoming
            } else {
                queue = SmartShuffleStore.shared.fisherYates(queue)
            }
        } else if !originalQueueOrder.isEmpty {
            let existing = Set(queue.map { $0.uid })
            var restored = originalQueueOrder.filter { existing.contains($0.uid) }
            let restoredSet = Set(restored.map { $0.uid })
            for t in queue where !restoredSet.contains(t.uid) { restored.append(t) }
            queue = restored
            if let cur, let idx = queue.firstIndex(where: { $0.uid == cur.uid }) {
                currentIndex = idx
            }
        }
        persistSession()
    }

    func removeTrack(at index: Int) {
        guard index >= 0 && index < queue.count else { return }
        let removedUid = queue[index].uid
        let removingCur = (index == currentIndex)
        queue.remove(at: index)
        originalQueueOrder.removeAll { $0.uid == removedUid }
        if queue.isEmpty {
            stopAllPlayback()
            currentIndex = -1
        } else if index < currentIndex {
            currentIndex -= 1
        } else if removingCur {
            if currentIndex >= queue.count { currentIndex = 0 }
            loadCurrentTrack(autoplay: isPlaying)
        }
        persistSession()
    }

    func clearQueue() {
        stopAllPlayback()
        queue = []
        originalQueueOrder = []
        queueTitle = ""
        currentIndex = -1
        activeWaveKind = .none
        persistSession()
    }

    func playIndex(_ index: Int) {
        guard index >= 0 && index < queue.count else { return }
        consecutiveSkips = 0
        currentIndex = index
        persistSession()
        loadCurrentTrack(autoplay: true)
    }

    // MARK: - Sleep Timer

    func setSleepTimer(minutes: Int) {
        if minutes <= 0 {
            sleepTimerEnd = nil
            sleepMinutesRemaining = 0
            showToast("Таймер сна выключен")
            return
        }
        sleepTimerEnd = Date().addingTimeInterval(Double(minutes * 60))
        sleepMinutesRemaining = minutes
        showToast("😴 Таймер сна: \(minutes) мин")
    }

    func cycleSleepTimer() {
        let steps = [0, 15, 30, 45, 60]
        let cur = sleepMinutesRemaining
        let next = steps.first { $0 > cur } ?? 0
        setSleepTimer(minutes: next)
    }

    // MARK: - Playback Transport

    func togglePlayPause() {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteControl("toggle") }
            return
        }
        if isPlaying { pause() } else { play() }
    }

    func play() {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteControl("play") }
            return
        }
        guard !queue.isEmpty else { return }
        if currentIndex < 0 {
            currentIndex = 0
            loadCurrentTrack(autoplay: true)
            return
        }
        if !usingAVPlayer && currentAudioFile == nil {
            loadCurrentTrack(autoplay: true)
            return
        }
        if usingAVPlayer {
            avPlayer?.rate = playbackSpeed
            isPlaying = true
        } else {
            do {
                if !engine.isRunning { try engine.start() }
                playerNode.play()
                isPlaying = true
            } catch {
                showToast("Ошибка аудиодвижка")
            }
        }
        updateNowPlayingInfo()
    }

    func pause() {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteControl("pause") }
            return
        }
        if usingAVPlayer {
            avPlayer?.pause()
        } else {
            playerNode.pause()
        }
        isPlaying = false
        updateNowPlayingInfo()
    }

    func nextTrack(manual: Bool = false) {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteControl("next") }
            return
        }
        if manual { consecutiveSkips = 0 }
        guard !queue.isEmpty else { return }

        if let cur = currentTrack, (!manual || position >= 8) {
            SmartShuffleStore.shared.markPlayed(cur)
        }
        if !manual && repeatMode == .one && currentIndex >= 0 {
            seek(to: 0)
            play()
            return
        }

        var nextIdx = currentIndex + 1
        if nextIdx >= queue.count {
            if repeatMode == .all || manual {
                if shuffleEnabled && queue.count > 1 {
                    var reshuffled = SmartShuffleStore.shared.fisherYates(queue)
                    if let cur = currentTrack, reshuffled.first?.uid == cur.uid && reshuffled.count > 1 {
                        reshuffled.swapAt(0, 1)
                    }
                    queue = reshuffled
                }
                nextIdx = 0
            } else {
                pause()
                position = 0
                showToast("Все треки в очереди прослушаны!")
                return
            }
        }
        currentIndex = nextIdx
        persistSession()
        loadCurrentTrack(autoplay: true)
    }

    func prevTrack() {
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteControl("prev") }
            return
        }
        consecutiveSkips = 0
        guard !queue.isEmpty else { return }
        if position > 4 {
            seek(to: 0)
            return
        }
        let prevIdx = currentIndex <= 0 ? queue.count - 1 : currentIndex - 1
        currentIndex = prevIdx
        persistSession()
        loadCurrentTrack(autoplay: true)
    }

    func seek(to seconds: Double) {
        let clamped = max(0, min(duration > 0 ? duration : seconds, seconds))
        position = clamped
        if usingAVPlayer {
            avPlayer?.seek(to: CMTime(seconds: clamped, preferredTimescale: 600))
        } else if let file = currentAudioFile {
            let targetFrame = AVAudioFramePosition(clamped * fileSampleRate)
            scheduleFileFromFrame(file, startFrame: min(targetFrame, max(0, fileLengthFrames - 1024)), autoPlay: isPlaying)
        }
        updateNowPlayingInfo()
    }

    // MARK: - Track Loading (Offline First -> Local -> SoundCloud + Prefetch)

    private func prefetchNextTrack() {
        let nextIdx = currentIndex + 1
        guard nextIdx >= 0 && nextIdx < queue.count else { return }
        let next = queue[nextIdx]
        guard next.source == .soundcloud && !next.scId.isEmpty else { return }
        guard !OfflineStore.shared.isOffline(next.scId) else { return }
        guard prefetchedTrackId != next.scId else { return }
        prefetchedTrackId = next.scId
        Task.detached(priority: .utility) {
            _ = try? await SoundCloudAPI.shared.resolvePlayableAudio(for: next)
        }
    }

    private func stopAllPlayback() {
        playbackGen &+= 1
        loadTask?.cancel()
        playerNode.stop()
        currentAudioFile = nil
        if let obs = avEndObserver {
            NotificationCenter.default.removeObserver(obs)
            avEndObserver = nil
        }
        if let fobs = avFailObserver {
            NotificationCenter.default.removeObserver(fobs)
            avFailObserver = nil
        }
        avPlayer?.pause()
        avPlayer = nil
        usingAVPlayer = false
        isPlaying = false
        isLoadingTrack = false
        position = 0
        duration = 0
        updateNowPlayingInfo()
    }

    private func loadCurrentTrack(autoplay: Bool) {
        playbackGen &+= 1
        loadTask?.cancel()
        playerNode.stop()
        currentAudioFile = nil
        if let obs = avEndObserver {
            NotificationCenter.default.removeObserver(obs)
            avEndObserver = nil
        }
        if let fobs = avFailObserver {
            NotificationCenter.default.removeObserver(fobs)
            avFailObserver = nil
        }
        avPlayer?.pause()
        avPlayer = nil
        usingAVPlayer = false
        markedCurrentPlayed = false
        position = 0

        guard let track = currentTrack else {
            stopAllPlayback()
            return
        }

        duration = track.durationSec
        isLoadingTrack = true
        resetAIForTrack(track)
        updateNowPlayingInfo()
        extendWaveIfNeeded()

        let expectedUid = track.uid
        loadTask = Task {
            do {
                if track.source == .local, let fn = track.localFileName {
                    let fileUrl = localAudioDir().appendingPathComponent(fn)
                    try startLocalEngineFile(fileUrl, autoplay: autoplay)
                    isLoadingTrack = false
                    consecutiveSkips = 0
                    StatsStore.shared.recordPlay(track)
                    return
                }

                // 1. Instant Offline Playback (works with zero internet & no VPN!)
                if !track.scId.isEmpty, let offlineUrl = OfflineStore.shared.audioURL(for: track.scId) {
                    do {
                        try startLocalEngineFile(offlineUrl, autoplay: autoplay)
                    } catch {
                        startAVPlayer(url: offlineUrl, autoplay: autoplay)
                    }
                    isLoadingTrack = false
                    consecutiveSkips = 0
                    StatsStore.shared.recordPlay(track)
                    prefetchNextTrack()
                    return
                }

                // 2. Online SoundCloud stream resolution
                let resolved = try await SoundCloudAPI.shared.resolvePlayableAudio(for: track)
                guard !Task.isCancelled, self.currentTrack?.uid == expectedUid else { return }

                switch resolved {
                case .blocked(let reason):
                    isLoadingTrack = false
                    consecutiveSkips += 1
                    showToast("⛔ «\(track.title)»: \(reason) — пропускаю")
                    if consecutiveSkips <= 5 && queue.count > 1 {
                        try? await Task.sleep(nanoseconds: 450_000_000)
                        if !Task.isCancelled && self.currentTrack?.uid == expectedUid {
                            nextTrack(manual: false)
                        }
                    }

                case .localAudioFile(let localUrl):
                    do {
                        try startLocalEngineFile(localUrl, autoplay: autoplay)
                    } catch {
                        startAVPlayer(url: localUrl, autoplay: autoplay)
                    }
                    isLoadingTrack = false
                    consecutiveSkips = 0
                    StatsStore.shared.recordPlay(track)
                    prefetchNextTrack()

                case .hlsStreamURL(let streamUrl):
                    startAVPlayer(url: streamUrl, autoplay: autoplay)
                    isLoadingTrack = false
                    consecutiveSkips = 0
                    StatsStore.shared.recordPlay(track)
                    prefetchNextTrack()
                }
            } catch {
                guard !Task.isCancelled, self.currentTrack?.uid == expectedUid else { return }
                isLoadingTrack = false
                consecutiveSkips += 1
                showToast("Ошибка трека: \(error.localizedDescription)")
                if consecutiveSkips <= 3 && queue.count > 1 {
                    try? await Task.sleep(nanoseconds: 700_000_000)
                    if !Task.isCancelled && self.currentTrack?.uid == expectedUid {
                        nextTrack(manual: false)
                    }
                }
            }
        }
    }

    private func startLocalEngineFile(_ url: URL, autoplay: Bool) throws {
        let file = try AVAudioFile(forReading: url)
        currentAudioFile = file
        fileSampleRate = file.processingFormat.sampleRate
        fileLengthFrames = file.length
        duration = Double(fileLengthFrames) / max(1, fileSampleRate)
        usingAVPlayer = false

        try? AVAudioSession.sharedInstance().setActive(true)
        playerNode.stop()

        let formatChanged = lastEngineFormat == nil
            || lastEngineFormat?.sampleRate != file.processingFormat.sampleRate
            || lastEngineFormat?.channelCount != file.processingFormat.channelCount

        if formatChanged {
            if engine.isRunning {
                engine.stop()
            }
            engine.disconnectNodeOutput(playerNode)
            engine.disconnectNodeOutput(timePitchNode)
            engine.disconnectNodeOutput(eqNode)
            engine.disconnectNodeOutput(reverbNode)
            engine.connect(playerNode, to: timePitchNode, format: file.processingFormat)
            engine.connect(timePitchNode, to: eqNode, format: file.processingFormat)
            engine.connect(eqNode, to: reverbNode, format: file.processingFormat)
            engine.connect(reverbNode, to: engine.mainMixerNode, format: file.processingFormat)
            lastEngineFormat = file.processingFormat
        }

        applyEQToNode()
        applyFXToNode()

        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
        scheduleFileFromFrame(file, startFrame: 0, autoPlay: autoplay)
    }

    private func scheduleFileFromFrame(_ file: AVAudioFile, startFrame: AVAudioFramePosition, autoPlay: Bool) {
        playbackGen &+= 1
        let expectedGen = playbackGen
        playerNode.stop()
        seekFrameOffset = startFrame
        let remaining = AVAudioFrameCount(max(0, fileLengthFrames - startFrame))
        guard remaining > 0 else {
            nextTrack(manual: false)
            return
        }

        playerNode.scheduleSegment(
            file,
            startingFrame: startFrame,
            frameCount: remaining,
            at: nil,
            completionCallbackType: .dataPlayedBack
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.playbackGen == expectedGen, !self.usingAVPlayer, self.isPlaying else { return }
                self.nextTrack(manual: false)
            }
        }

        if autoPlay {
            if !engine.isRunning {
                try? engine.start()
            }
            playerNode.play()
            isPlaying = true
        } else {
            isPlaying = false
        }
        updateNowPlayingInfo()
    }

    private func startAVPlayer(url: URL, autoplay: Bool) {
        playbackGen &+= 1
        let expectedGen = playbackGen
        usingAVPlayer = true
        try? AVAudioSession.sharedInstance().setActive(true)
        let item = AVPlayerItem(url: url)
        let player = AVPlayer(playerItem: item)
        avPlayer = player
        if let obs = avEndObserver { NotificationCenter.default.removeObserver(obs) }
        if let fobs = avFailObserver { NotificationCenter.default.removeObserver(fobs) }
        avEndObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.playbackGen == expectedGen else { return }
                self.nextTrack(manual: false)
            }
        }
        avFailObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.playbackGen == expectedGen else { return }
                self.nextTrack(manual: false)
            }
        }
        if autoplay {
            player.rate = playbackSpeed
            isPlaying = true
        }
        updateNowPlayingInfo()
    }

    private func startProgressTimer() {
        progressTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tickProgress() }
        }
    }

    private func tickProgress() {
        // Sleep timer countdown
        if let end = sleepTimerEnd {
            let left = end.timeIntervalSinceNow
            if left <= 0 {
                sleepTimerEnd = nil
                sleepMinutesRemaining = 0
                if isPlaying { pause() }
                showToast("😴 Таймер сна остановил музыку")
            } else {
                sleepMinutesRemaining = max(1, Int(ceil(left / 60.0)))
            }
        }

        guard isPlaying && !isLoadingTrack else { return }
        StatsStore.shared.addListeningSeconds(0.4)

        if usingAVPlayer, let p = avPlayer {
            let cur = p.currentTime().seconds
            if cur.isFinite && cur >= 0 { position = cur }
            if let d = p.currentItem?.duration.seconds, d.isFinite && d > 0 { duration = d }
        } else if let nodeTime = playerNode.lastRenderTime,
                  let playerTime = playerNode.playerTime(forNodeTime: nodeTime),
                  fileSampleRate > 0 {
            let curFrames = Double(seekFrameOffset) + Double(playerTime.sampleTime)
            position = max(0, min(duration, curFrames / fileSampleRate))
            if duration > 1.5 && position >= duration - 0.12 && !playerNode.isPlaying {
                nextTrack(manual: false)
                return
            }
        }

        if let cur = currentTrack, !markedCurrentPlayed {
            let threshold = duration > 0 ? min(15, duration * 0.3) : 15
            if position >= threshold {
                markedCurrentPlayed = true
                SmartShuffleStore.shared.markPlayed(cur)
            }
        }
    }

    // MARK: - Native Audio FX (Slowed + Reverb, Nightcore, Hall, Underwater, Lo-Fi, Speed & Pitch)

    func selectFXPreset(_ preset: FXPresetKey) {
        fxPreset = preset
        switch preset {
        case .none:
            playbackSpeed = 1.0
            pitchCents = 0
        case .slowed:
            playbackSpeed = 0.84
            pitchCents = -260
        case .nightcore:
            playbackSpeed = 1.22
            pitchCents = 300
        case .hall:
            playbackSpeed = 1.0
            pitchCents = 0
        case .underwater:
            playbackSpeed = 0.96
            pitchCents = 0
        case .lofi:
            playbackSpeed = 0.97
            pitchCents = 0
        }
        applyFXToNode()
        applyEQToNode()
        updateNowPlayingInfo()
    }

    func setSpeed(_ speed: Float) {
        playbackSpeed = max(0.5, min(2.0, speed))
        if fxPreset == .slowed || fxPreset == .nightcore { fxPreset = .none }
        applyFXToNode()
        updateNowPlayingInfo()
    }

    func setPitch(_ cents: Float) {
        pitchCents = max(-600, min(600, cents))
        if fxPreset == .slowed || fxPreset == .nightcore { fxPreset = .none }
        applyFXToNode()
    }

    func applyFXToNode() {
        timePitchNode.rate = max(0.5, min(2.0, playbackSpeed))
        timePitchNode.pitch = max(-600, min(600, pitchCents))

        switch fxPreset {
        case .none, .nightcore:
            reverbNode.wetDryMix = 0
        case .slowed:
            reverbNode.loadFactoryPreset(.largeHall2)
            reverbNode.wetDryMix = 36
        case .hall:
            reverbNode.loadFactoryPreset(.cathedral)
            reverbNode.wetDryMix = 42
        case .underwater:
            reverbNode.loadFactoryPreset(.mediumRoom)
            reverbNode.wetDryMix = 24
        case .lofi:
            reverbNode.loadFactoryPreset(.smallRoom)
            reverbNode.wetDryMix = 14
        }

        if usingAVPlayer, isPlaying {
            avPlayer?.rate = playbackSpeed
        }
    }

    // MARK: - 10-Band EQ & Real-Time Local Auto-AI

    private func loadSavedEQ() {
        let d = UserDefaults.standard
        if d.object(forKey: "sb_eq_enabled") != nil { eqEnabled = d.bool(forKey: "sb_eq_enabled") }
        if let raw = d.string(forKey: "sb_eq_preset"), let p = EQPresetKey(rawValue: raw) { eqPreset = p }
        if let saved = d.array(forKey: "sb_eq_bands") as? [Double], saved.count == 10 {
            eqBands = saved.map { Float($0) }
        }
    }

    private func persistEQ() {
        let d = UserDefaults.standard
        d.set(eqEnabled, forKey: "sb_eq_enabled")
        d.set(eqPreset.rawValue, forKey: "sb_eq_preset")
        d.set(eqBands.map { Double($0) }, forKey: "sb_eq_bands")
    }

    func applyEQToNode() {
        let fxShaping: [Float]
        switch fxPreset {
        case .underwater:
            fxShaping = [3, 2, 1, -2, -6, -11, -12, -12, -12, -12]
        case .lofi:
            fxShaping = [-10, -7, -2, 2, 4, 4, 1, -5, -9, -12]
        default:
            fxShaping = Array(repeating: 0, count: 10)
        }

        let active = eqEnabled
        var maxBoost: Float = 0
        for i in 0..<10 {
            let base = active ? eqBands[i] : 0
            let g = max(-12, min(12, base + fxShaping[i]))
            eqNode.bands[i].gain = g
            if g > maxBoost { maxBoost = g }
        }
        eqNode.globalGain = (active || fxPreset != .none) ? max(-6.0, -(maxBoost * 0.38)) : 0
    }

    func selectEQPreset(_ preset: EQPresetKey) {
        eqEnabled = true
        eqPreset = preset
        if preset == .auto {
            resetAIForTrack(currentTrack)
        } else if preset != .custom {
            eqBands = preset.defaultBands
            applyEQToNode()
            aiSummary = "Выбран пресет: \(preset.title)"
        }
        persistEQ()
        if outputTarget == .pcRemote {
            Task { await sendPCRemoteEQ(enabled: preset != .flat, preset: preset.rawValue) }
        }
    }

    func setEQBand(_ index: Int, gain: Float) {
        guard index >= 0 && index < 10 else { return }
        eqEnabled = true
        eqPreset = .custom
        eqBands[index] = max(-12, min(12, gain))
        applyEQToNode()
        persistEQ()
    }

    func toggleEQEnabled(_ enabled: Bool) {
        eqEnabled = enabled
        if !enabled {
            aiSummary = "Эквалайзер выключен."
        } else if eqPreset == .auto {
            resetAIForTrack(currentTrack)
        }
        applyEQToNode()
        persistEQ()
    }

    func resetEQ() {
        eqEnabled = false
        eqPreset = .flat
        eqBands = Array(repeating: 0, count: 10)
        fxPreset = .none
        playbackSpeed = 1.0
        pitchCents = 0
        applyEQToNode()
        applyFXToNode()
        persistEQ()
    }

    private func classifyTrackForAI(_ track: SCTrack) -> (label: String, bands: [Float]) {
        let text = "\(track.genre) \(track.title) \(track.artist)".lowercased()
        if text.contains("bass boost") || text.contains("earrape") {
            return ("Bass Boosted (защита чистоты)", [1, 1, 0, -3, -1, 1, 2, 3, 3, 2])
        }
        if text.contains("slowed") || text.contains("reverb") {
            return ("Slowed + Reverb (воздух и чистота)", [3, 2, 0, -3, -2, 1, 2, 4, 5, 4])
        }
        if text.contains("sped up") || text.contains("nightcore") {
            return ("Sped Up (мягкие верха + плотный низ)", [4, 4, 2, 0, 0, 0, -1, -2, -2, -1])
        }
        if text.contains("phonk") || text.contains("brazilian") || text.contains("drift") {
            return ("Phonk / 808 (ударный низ + панч)", [6, 5, 2, -2, -1, 1, 3, 3, 2, 2])
        }
        if text.contains("plugg") || text.contains("trap") || text.contains("drill") || text.contains("rap") || text.contains("hip") || text.contains("рэп") {
            return ("Рэп / Trap / Plugg (глубокий 808 + вокал)", [5, 4, 2, -1, -1, 2, 3, 2, 2, 1])
        }
        if text.contains("dnb") || text.contains("drum") || text.contains("house") || text.contains("techno") || text.contains("electronic") || text.contains("edm") || text.contains("hyperpop") {
            return ("Электроника / Клуб (драйв + верха)", [5, 4, 2, -1, -2, 0, 2, 4, 4, 4])
        }
        if text.contains("rock") || text.contains("metal") || text.contains("punk") || text.contains("рок") || text.contains("indie") {
            return ("Рок / Инди (гитары + чёткость)", [3, 2, 1, -1, -1, 1, 3, 4, 3, 2])
        }
        if text.contains("lofi") || text.contains("lo-fi") || text.contains("chill") || text.contains("ambient") || text.contains("acoustic") {
            return ("Lo-Fi / Chill (тёплая мягкость)", [2, 2, 1, 1, 0, 1, 0, -1, -1, 1])
        }
        if text.contains("pop") || text.contains("vocal") || text.contains("r&b") || text.contains("поп") {
            return ("Поп / Вокал (чистый голос + баланс)", [2, 2, 1, 0, 1, 3, 3, 2, 2, 2])
        }
        return ("Адаптивный профиль", [3, 2, 1, -1, 0, 1, 2, 2, 2, 2])
    }

    private func resetAIForTrack(_ track: SCTrack?) {
        aiSampleCount = 0
        aiAvgSub = 0; aiAvgLow = 0; aiAvgMid = 0; aiAvgHigh = 0
        aiLastUpdate = .distantPast
        guard let track else {
            aiBaseLabel = "Ожидание трека..."
            aiBaseBands = Array(repeating: 0, count: 10)
            return
        }
        let cls = classifyTrackForAI(track)
        aiBaseLabel = cls.label
        aiBaseBands = cls.bands
        if eqEnabled && eqPreset == .auto {
            eqBands = aiBaseBands
            aiSummary = "\(aiBaseLabel) · слушаю спектр..."
            applyEQToNode()
        }
    }

    nonisolated private func processAudioBufferForAI(buffer: AVAudioPCMBuffer, sampleRate: Float) {
        guard let channelData = buffer.floatChannelData?[0] else { return }
        let frameCount = Int(buffer.frameLength)
        guard frameCount >= 512 else { return }

        let n = 512
        let log2n = vDSP_Length(log2(Float(n)))
        guard let fftSetup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2)) else { return }
        defer { vDSP_destroy_fftsetup(fftSetup) }

        var windowed = [Float](repeating: 0, count: n)
        var window = [Float](repeating: 0, count: n)
        vDSP_hann_window(&window, vDSP_Length(n), Int32(vDSP_HANN_NORM))
        vDSP_vmul(channelData, 1, window, 1, &windowed, 1, vDSP_Length(n))

        var real = [Float](repeating: 0, count: n / 2)
        var imag = [Float](repeating: 0, count: n / 2)
        var mags = [Float](repeating: 0, count: n / 2)

        real.withUnsafeMutableBufferPointer { rPtr in
            imag.withUnsafeMutableBufferPointer { iPtr in
                var split = DSPSplitComplex(realp: rPtr.baseAddress!, imagp: iPtr.baseAddress!)
                windowed.withUnsafeBufferPointer { wPtr in
                    wPtr.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: n / 2) { cPtr in
                        vDSP_ctoz(cPtr, 2, &split, 1, vDSP_Length(n / 2))
                    }
                }
                vDSP_fft_zrip(fftSetup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
                vDSP_zvabs(&split, 1, &mags, 1, vDSP_Length(n / 2))
            }
        }

        let binHz = sampleRate / Float(n)
        func avgBand(_ lo: Float, _ hi: Float) -> Float {
            let i0 = max(1, Int(lo / binHz))
            let i1 = min(mags.count - 1, max(i0, Int(hi / binHz)))
            var sum: Float = 0
            for i in i0...i1 { sum += mags[i] }
            let mean = sum / Float(i1 - i0 + 1)
            return min(1.0, log10f(1.0 + mean * 0.6) / 1.8)
        }

        let sub = avgBand(20, 220)
        let low = avgBand(220, 750)
        let mid = avgBand(750, 3800)
        let high = avgBand(3800, 16000)

        Task { @MainActor [weak self] in
            self?.applySpectrumSample(sub: sub, low: low, mid: mid, high: high)
        }
    }

    private func applySpectrumSample(sub: Float, low: Float, mid: Float, high: Float) {
        aiZoneSub = Double(sub)
        aiZoneLow = Double(low)
        aiZoneMid = Double(mid)
        aiZoneHigh = Double(high)

        guard sub + low + mid + high > 0.2 else { return }
        let alpha: Float = aiSampleCount < 35 ? 0.15 : 0.03
        if aiSampleCount == 0 {
            aiAvgSub = sub; aiAvgLow = low; aiAvgMid = mid; aiAvgHigh = high
        } else {
            aiAvgSub += (sub - aiAvgSub) * alpha
            aiAvgLow += (low - aiAvgLow) * alpha
            aiAvgMid += (mid - aiAvgMid) * alpha
            aiAvgHigh += (high - aiAvgHigh) * alpha
        }
        aiSampleCount += 1

        guard eqEnabled && eqPreset == .auto && aiSampleCount >= 20 else { return }
        guard Date().timeIntervalSince(aiLastUpdate) > 1.0 else { return }
        aiLastUpdate = Date()

        let tot = aiAvgSub + aiAvgLow + aiAvgMid + aiAvgHigh + 0.001
        let dSub = max(-3.5, min(4.0, (0.37 - aiAvgSub / tot) * 18))
        let dMud = max(-3.5, min(1.5, (0.26 - aiAvgLow / tot) * 14))
        let dMid = max(-2.0, min(3.0, (0.22 - aiAvgMid / tot) * 14))
        let dHigh = max(-2.5, min(4.0, (0.15 - aiAvgHigh / tot) * 20))

        let deltas: [Float] = [
            dSub * 0.95, dSub * 0.85, dSub * 0.45 + dMud * 0.3, dMud,
            dMud * 0.65 + dMid * 0.2, dMid * 0.85, dMid * 0.9,
            dHigh * 0.75 + dMid * 0.25, dHigh * 0.95, dHigh * 0.85
        ]

        eqBands = (0..<10).map { i in
            let v = max(-9, min(9, aiBaseBands[i] + deltas[i]))
            return (v * 2).rounded() / 2
        }
        applyEQToNode()

        var notes: [String] = []
        if dSub > 1.0 { notes.append("+саб-бас") } else if dSub < -1.0 { notes.append("сглажен бас") }
        if dMud < -0.9 { notes.append("убрана мутность") }
        if dMid > 0.9 { notes.append("+вокал") }
        if dHigh > 1.0 { notes.append("+воздух верхов") } else if dHigh < -0.9 { notes.append("мягкие верха") }
        aiSummary = notes.isEmpty ? "\(aiBaseLabel) · оптимальный баланс" : "\(aiBaseLabel) · ИИ: \(notes.joined(separator: ", "))"
    }

    // MARK: - Local iPhone Audio Files

    private func localAudioDir() -> URL {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("LocalAudio", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func loadLocalFiles() {
        let dir = localAudioDir()
        let allowed = Set(["mp3", "m4a", "wav", "flac", "aac", "ogg", "opus"])
        let urls = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        localFiles = urls
            .filter { allowed.contains($0.pathExtension.lowercased()) }
            .map { u in
                let title = u.deletingPathExtension().lastPathComponent.replacingOccurrences(of: "_", with: " ")
                return SCTrack(
                    uid: "local-\(u.lastPathComponent)",
                    source: .local,
                    scId: "",
                    title: title,
                    artist: "С iPhone",
                    durationMs: 0,
                    artworkUrl: nil,
                    permalinkUrl: "",
                    genre: "",
                    playbackCount: 0,
                    likesCount: 0,
                    liked: false,
                    policy: nil,
                    localFileName: u.lastPathComponent,
                    repostedBy: nil
                )
            }
    }

    func importLocalFiles(_ urls: [URL]) {
        let dir = localAudioDir()
        var imported = 0
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let dest = dir.appendingPathComponent(url.lastPathComponent)
            try? FileManager.default.removeItem(at: dest)
            if (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
                imported += 1
            }
        }
        loadLocalFiles()
        if imported > 0 { showToast("Импортировано треков: \(imported) 🎵") }
    }

    func deleteLocalFile(_ track: SCTrack) {
        guard let fn = track.localFileName else { return }
        try? FileManager.default.removeItem(at: localAudioDir().appendingPathComponent(fn))
        loadLocalFiles()
        showToast("Файл удалён")
    }

    // MARK: - PC SoundBridge Remote Control Mode

    private func pcBaseURL() -> String {
        pcHost.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    private func sendPCRemoteSmartShuffle(includePlayed: Bool) async {
        guard let url = URL(string: "\(pcBaseURL())/api/shuffle/play-likes") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["includePlayed": includePlayed])
        if let (_, resp) = try? await URLSession.shared.data(for: req),
           ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200 {
            showToast("🖥 Запущено в наушниках ПК!")
        } else {
            showToast("ПК недоступен по \(pcBaseURL())")
        }
    }

    private func sendPCRemotePlayTrack(_ track: SCTrack) async {
        guard !track.permalinkUrl.isEmpty,
              let url = URL(string: "\(pcBaseURL())/api/sc/resolve") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["url": track.permalinkUrl, "playNow": true])
        if let (_, resp) = try? await URLSession.shared.data(for: req),
           ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200 {
            showToast("🖥 Играет на ПК: \(track.title)")
        } else {
            showToast("ПК недоступен по \(pcBaseURL())")
        }
    }

    private func sendPCRemoteControl(_ action: String) async {
        guard let url = URL(string: "\(pcBaseURL().replacingOccurrences(of: "http", with: "ws"))/ws") else { return }
        let ws = URLSession.shared.webSocketTask(with: url)
        ws.resume()
        let payload = "{\"type\":\"control\",\"action\":\"\(action)\"}"
        try? await ws.send(.string(payload))
        ws.cancel(with: .normalClosure, reason: nil)
    }

    private func sendPCRemoteEQ(enabled: Bool, preset: String) async {
        guard let url = URL(string: "\(pcBaseURL().replacingOccurrences(of: "http", with: "ws"))/ws") else { return }
        let ws = URLSession.shared.webSocketTask(with: url)
        ws.resume()
        let payload = "{\"type\":\"control\",\"action\":\"eq\",\"enabled\":\(enabled ? "true" : "false"),\"preset\":\"\(preset)\"}"
        try? await ws.send(.string(payload))
        ws.cancel(with: .normalClosure, reason: nil)
    }
}
