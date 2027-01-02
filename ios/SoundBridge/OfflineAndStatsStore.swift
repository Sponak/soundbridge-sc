import Foundation
import UIKit

// MARK: - Permanent Offline Cache (Documents/SoundBridgeOffline — works with zero internet & no VPN!)

@MainActor
final class OfflineStore: ObservableObject {
    static let shared = OfflineStore()

    @Published var entries: [OfflineEntry] = []
    @Published var offlineIds: Set<String> = []
    @Published var downloadingIds: Set<String> = []
    @Published var batchDownloading: Bool = false
    @Published var batchProgressText: String = ""

    private let baseDir: URL
    private let indexURL: URL

    var totalBytes: Int64 {
        entries.reduce(0) { $0 + $1.fileSizeBytes }
    }

    var offlineTracks: [SCTrack] {
        entries.map { $0.track }
    }

    private init() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        baseDir = docs.appendingPathComponent("SoundBridgeOffline", isDirectory: true)
        indexURL = baseDir.appendingPathComponent("index.json")
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        loadIndex()
    }

    private func loadIndex() {
        guard let data = try? Data(contentsOf: indexURL),
              let decoded = try? JSONDecoder().decode([OfflineEntry].self, from: data) else {
            entries = []
            offlineIds = []
            return
        }
        // Keep only entries whose audio file still exists on disk
        let valid = decoded.filter { FileManager.default.fileExists(atPath: baseDir.appendingPathComponent($0.audioFileName).path) }
        entries = valid.sorted { $0.savedAt > $1.savedAt }
        offlineIds = Set(entries.map { $0.scId })
    }

    private func saveIndex() {
        if let data = try? JSONEncoder().encode(entries) {
            try? data.write(to: indexURL, options: .atomic)
        }
    }

    func isOffline(_ scId: String) -> Bool {
        !scId.isEmpty && offlineIds.contains(scId)
    }

    func audioURL(for scId: String) -> URL? {
        guard let entry = entries.first(where: { $0.scId == scId }) else { return nil }
        let url = baseDir.appendingPathComponent(entry.audioFileName)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    func artworkURL(for scId: String) -> URL? {
        guard let entry = entries.first(where: { $0.scId == scId }),
              let name = entry.artworkFileName else { return nil }
        let url = baseDir.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    func downloadTrack(_ track: SCTrack) async -> Bool {
        guard track.source == .soundcloud, !track.scId.isEmpty else { return false }
        let scId = track.scId
        if offlineIds.contains(scId) { return true }
        if downloadingIds.contains(scId) { return false }

        downloadingIds.insert(scId)
        defer { downloadingIds.remove(scId) }

        do {
            let (tempFile, ext) = try await SoundCloudAPI.shared.downloadAudioForOffline(track: track)
            let audioName = "track_\(scId).\(ext)"
            let destAudio = baseDir.appendingPathComponent(audioName)
            if FileManager.default.fileExists(atPath: destAudio.path) {
                try? FileManager.default.removeItem(at: destAudio)
            }
            try FileManager.default.copyItem(at: tempFile, to: destAudio)

            var artName: String? = nil
            if let artStr = track.artworkUrl, let artUrl = URL(string: artStr) {
                if let (adata, _) = try? await URLSession.shared.data(from: artUrl), adata.count > 500 {
                    let fn = "art_\(scId).jpg"
                    let destArt = baseDir.appendingPathComponent(fn)
                    if (try? adata.write(to: destArt, options: .atomic)) != nil {
                        artName = fn
                    }
                }
            }

            let attrs = try? FileManager.default.attributesOfItem(atPath: destAudio.path)
            let size = (attrs?[.size] as? Int64) ?? 0

            let entry = OfflineEntry(
                scId: scId,
                track: track,
                audioFileName: audioName,
                artworkFileName: artName,
                fileSizeBytes: size,
                savedAt: Date()
            )
            entries.removeAll { $0.scId == scId }
            entries.insert(entry, at: 0)
            offlineIds.insert(scId)
            saveIndex()
            return true
        } catch {
            return false
        }
    }

    func downloadCollection(_ tracks: [SCTrack]) {
        guard !batchDownloading else { return }
        let pending = tracks.filter { $0.source == .soundcloud && !$0.scId.isEmpty && !offlineIds.contains($0.scId) }
        guard !pending.isEmpty else {
            AudioEngineManager.shared.showToast("Все треки уже сохранены офлайн ✅")
            return
        }
        batchDownloading = true
        Task {
            var okCount = 0
            for (idx, tr) in pending.enumerated() {
                if !batchDownloading { break }
                batchProgressText = "Скачивание \(idx + 1) / \(pending.count): \(tr.title)"
                if await downloadTrack(tr) {
                    okCount += 1
                }
            }
            batchDownloading = false
            batchProgressText = ""
            AudioEngineManager.shared.showToast("Офлайн: сохранено \(okCount) из \(pending.count) треков 📥")
        }
    }

    func cancelBatchDownload() {
        batchDownloading = false
        batchProgressText = ""
    }

    func removeTrack(scId: String) {
        if let entry = entries.first(where: { $0.scId == scId }) {
            try? FileManager.default.removeItem(at: baseDir.appendingPathComponent(entry.audioFileName))
            if let art = entry.artworkFileName {
                try? FileManager.default.removeItem(at: baseDir.appendingPathComponent(art))
            }
        }
        entries.removeAll { $0.scId == scId }
        offlineIds.remove(scId)
        saveIndex()
    }

    func clearAll() {
        for e in entries {
            try? FileManager.default.removeItem(at: baseDir.appendingPathComponent(e.audioFileName))
            if let art = e.artworkFileName {
                try? FileManager.default.removeItem(at: baseDir.appendingPathComponent(art))
            }
        }
        entries = []
        offlineIds = []
        saveIndex()
    }
}

// MARK: - Local Listening Stats (Mini-Wrapped) & Recent History

@MainActor
final class StatsStore: ObservableObject {
    static let shared = StatsStore()

    @Published var data = ListeningStatsData()

    private let fileURL: URL

    private init() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        fileURL = docs.appendingPathComponent("sb_stats_v1.json")
        if let raw = try? Data(contentsOf: fileURL),
           let decoded = try? JSONDecoder().decode(ListeningStatsData.self, from: raw) {
            data = decoded
        }
    }

    private func persist() {
        if let raw = try? JSONEncoder().encode(data) {
            try? raw.write(to: fileURL, options: .atomic)
        }
    }

    func recordPlay(_ track: SCTrack) {
        data.totalPlays += 1
        let artistKey = track.artist.trimmingCharacters(in: .whitespacesAndNewlines)
        if !artistKey.isEmpty {
            data.artistPlays[artistKey, default: 0] += 1
        }
        let key = track.canonicalKey
        var existing = data.trackStats[key] ?? TrackStatEntry(
            scId: key,
            title: track.title,
            artist: track.artist,
            artworkUrl: track.artworkUrl,
            playCount: 0
        )
        existing.playCount += 1
        data.trackStats[key] = existing

        data.recentHistory.removeAll { $0.track.canonicalKey == key }
        data.recentHistory.insert(RecentHistoryItem(id: UUID().uuidString, track: track, playedAt: Date()), at: 0)
        if data.recentHistory.count > 80 {
            data.recentHistory = Array(data.recentHistory.prefix(80))
        }
        persist()
    }

    func addListeningSeconds(_ delta: Double) {
        guard delta > 0 && delta < 30 else { return }
        data.totalSeconds += delta
        if Int(data.totalSeconds) % 15 == 0 {
            persist()
        }
    }

    func topArtists(limit: Int = 8) -> [(artist: String, count: Int)] {
        data.artistPlays
            .sorted { $0.value > $1.value }
            .prefix(limit)
            .map { ($0.key, $0.value) }
    }

    func topTracks(limit: Int = 10) -> [TrackStatEntry] {
        data.trackStats.values
            .sorted { $0.playCount > $1.playCount }
            .prefix(limit)
            .map { $0 }
    }

    func clearHistory() {
        data.recentHistory = []
        persist()
    }

    func resetAll() {
        data = ListeningStatsData()
        persist()
    }
}

// MARK: - In-App Updater (TrollStore 1-Tap + SideStore + Direct IPA)

@MainActor
final class AppUpdater: ObservableObject {
    static let shared = AppUpdater()

    @Published var status = UpdateStatus()
    @Published var isChecking = false
    @Published var lastCheckMessage: String = ""

    private let ipaURL = "https://github.com/Sponak/soundbridge-sc/releases/download/ios-latest/SoundBridge.ipa"

    var installedBuildCommit: String {
        (Bundle.main.object(forInfoDictionaryKey: "SBBuildCommit") as? String) ?? ""
    }

    var installedVersion: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "2.0.0"
    }

    var canOpenTrollStore: Bool {
        guard let url = URL(string: "apple-magnifier://") else { return false }
        return UIApplication.shared.canOpenURL(url)
    }

    var canOpenSideStore: Bool {
        guard let url = URL(string: "sidestore://") else { return false }
        return UIApplication.shared.canOpenURL(url)
    }

    private init() {}

    func checkForUpdates(manual: Bool = false) async {
        guard !isChecking else { return }
        isChecking = true
        defer { isChecking = false }

        guard let url = URL(string: "https://api.github.com/repos/Sponak/soundbridge-sc/releases/tags/ios-latest") else { return }
        var req = URLRequest(url: url)
        req.setValue("SoundBridge-iOS/2.0", forHTTPHeaderField: "User-Agent")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.cachePolicy = .reloadIgnoringLocalCacheData

        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200,
                  let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                if manual { lastCheckMessage = "Не удалось проверить GitHub Releases" }
                return
            }

            let publishedAt = (json["published_at"] as? String) ?? ""
            let body = (json["body"] as? String) ?? ""
            let remoteCommit = extractCommit(from: body)

            var downloadUrl = ipaURL
            if let assets = json["assets"] as? [[String: Any]],
               let ipaAsset = assets.first(where: { (($0["name"] as? String) ?? "").hasSuffix(".ipa") }),
               let bUrl = ipaAsset["browser_download_url"] as? String {
                downloadUrl = bUrl
            }

            let localCommit = installedBuildCommit.trimmingCharacters(in: .whitespacesAndNewlines)
            let isNewer: Bool
            if !remoteCommit.isEmpty && !localCommit.isEmpty && localCommit != "dev" {
                isNewer = remoteCommit.lowercased() != localCommit.lowercased()
            } else {
                let seenPub = UserDefaults.standard.string(forKey: "sb_ios_seen_release_ts") ?? ""
                isNewer = !publishedAt.isEmpty && !seenPub.isEmpty && publishedAt != seenPub
                if seenPub.isEmpty && !publishedAt.isEmpty {
                    UserDefaults.standard.set(publishedAt, forKey: "sb_ios_seen_release_ts")
                }
            }

            status = UpdateStatus(
                available: isNewer,
                remoteCommit: remoteCommit,
                publishedAt: publishedAt,
                releaseNotes: body,
                ipaDownloadUrl: downloadUrl
            )
            if manual {
                lastCheckMessage = isNewer
                    ? "Доступна новая сборка SoundBridge!"
                    : "Установлена последняя версия ✅"
            }
        } catch {
            if manual { lastCheckMessage = "Ошибка сети при проверке обновлений" }
        }
    }

    private func extractCommit(from text: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: "build:([0-9a-fA-F]{7,12})"),
              let m = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let r = Range(m.range(at: 1), in: text) else { return "" }
        return String(text[r])
    }

    func installViaTrollStore() {
        let target = status.ipaDownloadUrl.isEmpty ? ipaURL : status.ipaDownloadUrl
        guard let encoded = target.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "apple-magnifier://install?url=\(encoded)") else { return }
        if !status.publishedAt.isEmpty {
            UserDefaults.standard.set(status.publishedAt, forKey: "sb_ios_seen_release_ts")
        }
        UIApplication.shared.open(url)
    }

    func installViaSideStore() {
        let target = status.ipaDownloadUrl.isEmpty ? ipaURL : status.ipaDownloadUrl
        guard let encoded = target.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "sidestore://install?url=\(encoded)") else { return }
        if !status.publishedAt.isEmpty {
            UserDefaults.standard.set(status.publishedAt, forKey: "sb_ios_seen_release_ts")
        }
        UIApplication.shared.open(url)
    }

    func openDirectIPADownload() {
        let target = status.ipaDownloadUrl.isEmpty ? ipaURL : status.ipaDownloadUrl
        guard let url = URL(string: target) else { return }
        if !status.publishedAt.isEmpty {
            UserDefaults.standard.set(status.publishedAt, forKey: "sb_ios_seen_release_ts")
        }
        UIApplication.shared.open(url)
    }
}
