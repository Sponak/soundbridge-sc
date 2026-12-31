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

    // Output mode: iPhone native vs PC SoundBridge Remote
    @Published var outputTarget: OutputTarget = .iphone {
        didSet { UserDefaults.standard.set(outputTarget.rawValue, forKey: "sb_output_target") }
    }
    @Published var pcHost: String = "http://192.168.31.29:3456" {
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

    // 10-Band Equalizer & Local Auto-AI State
    static let eqFreqs: [Float] = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    static let eqLabels: [String] = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"]
    @Published var eqEnabled: Bool = true
    @Published var eqPreset: EQPresetKey = .auto
    @Published var eqBands: [Float] = Array(repeating: 0, count: 10)
    @Published var aiSummary: String = "Включи трек — ИИ подстроит эквалайзер автоматически."
    @Published var aiZoneSub: Double = 0.15
    @Published var aiZoneLow: Double = 0.15
    @Published var aiZoneMid: Double = 0.15
    @Published var aiZoneHigh: Double = 0.15

    var currentTrack: SCTrack? {
        guard currentIndex >= 0 && currentIndex < queue.count else { return nil }
        return queue[currentIndex]
    }

    // Private audio engine objects
    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let eqNode = AVAudioUnitEQ(numberOfBands: 10)
    private var currentAudioFile: AVAudioFile?
    private var fileSampleRate: Double = 44100
    private var fileLengthFrames: AVAudioFramePosition = 0
    private var seekFrameOffset: AVAudioFramePosition = 0
    private var engineConfigured = false
    private var usingAVPlayer = false
    private var avPlayer: AVPlayer?
    private var avEndObserver: Any?

    private var originalQueueOrder: [SCTrack] = []
    private var loadTask: Task<Void, Never>?
    private var progressTimer: Timer?
    private var markedCurrentPlayed = false
    private var consecutiveSkips = 0
    private var cachedArtworkImage: UIImage?
    private var cachedArtworkTrackId: String?

    // Auto-AI spectrum tracking
    private var aiBaseBands: [Float] = Array(repeating: 0, count: 10)
    private var aiBaseLabel: String = "Адаптивный профиль"
    private var aiSampleCount: Int = 0
    private var aiAvgSub: Float = 0
    private var aiAvgLow: Float = 0
    private var aiAvgMid: Float = 0
    private var aiAvgHigh: Float = 0
    private var aiLastUpdate: Date = .distantPast

    private init() {
        if let savedTarget = UserDefaults.standard.string(forKey: "sb_output_target"),
           let t = OutputTarget(rawValue: savedTarget) { outputTarget = t }
        if let savedHost = UserDefaults.standard.string(forKey: "sb_pc_host"), !savedHost.isEmpty {
            pcHost = savedHost
        }
        loadSavedEQ()
        setupAudioSession()
        setupEngine()
        setupRemoteCommands()
        loadLocalFiles()
        startProgressTimer()

        Task {
            await refreshAccountAndFeeds()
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

    // MARK: - Audio Session, Engine & Lock Screen

    private func setupAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            print("AVAudioSession error:", error)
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

        engine.attach(playerNode)
        engine.attach(eqNode)
        engine.connect(playerNode, to: eqNode, format: nil)
        engine.connect(eqNode, to: engine.mainMixerNode, format: nil)
        applyEQToNode()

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
            MPMediaItemPropertyPlaybackDuration: duration > 0 ? duration : track.durationSec,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
        ]
        if let img = cachedArtworkImage, cachedArtworkTrackId == track.uid {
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
        scUser = await SoundCloudAPI.shared.getMe(force: false)
        async let recsTask = SoundCloudAPI.shared.getRecommendations()
        if scUser != nil {
            if let loadedLikes = try? await SoundCloudAPI.shared.getMyLikes(force: false) {
                likes = loadedLikes
                likedIds = Set(loadedLikes.map { $0.scId })
            }
            playlists = await SoundCloudAPI.shared.getMyPlaylists()
            streamFeed = await SoundCloudAPI.shared.getMyStream()
        }
        let recs = await recsTask
        recShelves = recs.shelves
        waveTracks = recs.waveTracks
    }

    func handleLoginToken(_ token: String) async {
        SoundCloudAPI.shared.oauthToken = token
        scUser = await SoundCloudAPI.shared.getMe(force: true)
        if let u = scUser {
            showToast("Добро пожаловать, \(u.username)! ☁️")
            await refreshAccountAndFeeds()
        }
    }

    func logout() {
        SoundCloudAPI.shared.oauthToken = nil
        scUser = nil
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
            showToast("Ошибка лайка: \(error.localizedDescription)")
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
        loadCurrentTrack(autoplay: true)
    }

    func addToQueue(_ track: SCTrack, playNow: Bool = false) {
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
            loadCurrentTrack(autoplay: true)
        } else if playNow {
            let ins = currentIndex + 1
            queue.insert(copy, at: ins)
            currentIndex = ins
            loadCurrentTrack(autoplay: true)
        } else {
            queue.append(copy)
            showToast("В очереди: \(track.title)")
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
    }

    func removeTrack(at index: Int) {
        guard index >= 0 && index < queue.count else { return }
        let removingCur = (index == currentIndex)
        queue.remove(at: index)
        if queue.isEmpty {
            stopAllPlayback()
            currentIndex = -1
        } else if index < currentIndex {
            currentIndex -= 1
        } else if removingCur {
            if currentIndex >= queue.count { currentIndex = 0 }
            loadCurrentTrack(autoplay: isPlaying)
        }
    }

    func clearQueue() {
        stopAllPlayback()
        queue = []
        originalQueueOrder = []
        queueTitle = ""
        currentIndex = -1
    }

    func playIndex(_ index: Int) {
        guard index >= 0 && index < queue.count else { return }
        consecutiveSkips = 0
        currentIndex = index
        loadCurrentTrack(autoplay: true)
    }

    // MARK: - Playback Transport (Strict Queue Order!)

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
        if usingAVPlayer {
            avPlayer?.play()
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

    // MARK: - Track Loading (AVAudioEngine + 10-Band EQ + AVPlayer Fallback)

    private func stopAllPlayback() {
        loadTask?.cancel()
        playerNode.stop()
        currentAudioFile = nil
        if let obs = avEndObserver {
            NotificationCenter.default.removeObserver(obs)
            avEndObserver = nil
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
        loadTask?.cancel()
        playerNode.stop()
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

        let expectedUid = track.uid
        loadTask = Task {
            do {
                if track.source == .local, let fn = track.localFileName {
                    let fileUrl = localAudioDir().appendingPathComponent(fn)
                    try startLocalEngineFile(fileUrl, autoplay: autoplay)
                    isLoadingTrack = false
                    consecutiveSkips = 0
                    return
                }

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
                        isLoadingTrack = false
                        consecutiveSkips = 0
                    } catch {
                        // Fallback to AVPlayer on the local file
                        startAVPlayer(url: localUrl, autoplay: autoplay)
                        isLoadingTrack = false
                        consecutiveSkips = 0
                    }

                case .hlsStreamURL(let streamUrl):
                    startAVPlayer(url: streamUrl, autoplay: autoplay)
                    isLoadingTrack = false
                    consecutiveSkips = 0
                }
            } catch {
                guard !Task.isCancelled, self.currentTrack?.uid == expectedUid else { return }
                isLoadingTrack = false
                showToast("Ошибка трека: \(error.localizedDescription)")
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

        // Reconnect playerNode with this file's native format so pitch/speed are always exact
        engine.disconnectNodeOutput(playerNode)
        engine.connect(playerNode, to: eqNode, format: file.processingFormat)
        applyEQToNode()

        if !engine.isRunning { try engine.start() }
        scheduleFileFromFrame(file, startFrame: 0, autoPlay: autoplay)
    }

    private func scheduleFileFromFrame(_ file: AVAudioFile, startFrame: AVAudioFramePosition, autoPlay: Bool) {
        playerNode.stop()
        seekFrameOffset = startFrame
        let remaining = AVAudioFrameCount(max(0, fileLengthFrames - startFrame))
        guard remaining > 0 else { return }

        let scheduledUid = currentTrack?.uid
        playerNode.scheduleSegment(file, startingFrame: startFrame, frameCount: remaining, at: nil) { [weak self] in
            Task { @MainActor in
                guard let self, !self.usingAVPlayer, self.currentTrack?.uid == scheduledUid, self.isPlaying else { return }
                if self.position >= max(1, self.duration - 1.5) {
                    self.nextTrack(manual: false)
                }
            }
        }

        if autoPlay {
            playerNode.play()
            isPlaying = true
        } else {
            isPlaying = false
        }
        updateNowPlayingInfo()
    }

    private func startAVPlayer(url: URL, autoplay: Bool) {
        usingAVPlayer = true
        let item = AVPlayerItem(url: url)
        let player = AVPlayer(playerItem: item)
        avPlayer = player
        if let obs = avEndObserver { NotificationCenter.default.removeObserver(obs) }
        avEndObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.nextTrack(manual: false) }
        }
        if autoplay {
            player.play()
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
        guard isPlaying && !isLoadingTrack else { return }
        if usingAVPlayer, let p = avPlayer {
            let cur = p.currentTime().seconds
            if cur.isFinite && cur >= 0 { position = cur }
            if let d = p.currentItem?.duration.seconds, d.isFinite && d > 0 { duration = d }
        } else if let nodeTime = playerNode.lastRenderTime,
                  let playerTime = playerNode.playerTime(forNodeTime: nodeTime),
                  fileSampleRate > 0 {
            let curFrames = Double(seekFrameOffset) + Double(playerTime.sampleTime)
            position = max(0, min(duration, curFrames / fileSampleRate))
        }

        if let cur = currentTrack, !markedCurrentPlayed {
            let threshold = duration > 0 ? min(15, duration * 0.3) : 15
            if position >= threshold {
                markedCurrentPlayed = true
                SmartShuffleStore.shared.markPlayed(cur)
            }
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
        let active = eqEnabled
        var maxBoost: Float = 0
        for i in 0..<10 {
            let g = active ? max(-12, min(12, eqBands[i])) : 0
            eqNode.bands[i].gain = g
            if g > maxBoost { maxBoost = g }
        }
        // Soft headroom protection prevents headphone clipping when bass/highs are boosted
        eqNode.globalGain = active ? max(-6.0, -(maxBoost * 0.38)) : 0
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
        applyEQToNode()
        persistEQ()
    }

    func resetEQ() {
        eqEnabled = true
        eqPreset = .flat
        eqBands = Array(repeating: 0, count: 10)
        applyEQToNode()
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
