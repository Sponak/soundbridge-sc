import Foundation
import SwiftUI
import UIKit

enum TrackSource: String, Codable {
    case soundcloud
    case local
}

struct SCTrack: Identifiable, Codable, Equatable, Hashable {
    var uid: String
    var source: TrackSource
    var scId: String
    var title: String
    var artist: String
    var durationMs: Int
    var artworkUrl: String?
    var permalinkUrl: String
    var genre: String
    var playbackCount: Int
    var likesCount: Int
    var liked: Bool
    var policy: String?
    var localFileName: String?
    var repostedBy: String?

    var id: String { uid }

    var canonicalKey: String {
        if source == .soundcloud && !scId.isEmpty { return "sc:\(scId)" }
        if source == .local, let fn = localFileName { return "local:\(fn)" }
        return uid
    }

    var durationSec: Double {
        Double(durationMs) / 1000.0
    }
}

struct SCUser: Codable, Equatable {
    var id: Int
    var username: String
    var fullName: String
    var avatarUrl: String?
    var likesCount: Int
}

struct SCPlaylist: Identifiable, Hashable {
    var id: String
    var title: String
    var subtitle: String
    var artworkUrl: String?
    var permalinkUrl: String
    var trackCount: Int
    var embeddedTracks: [SCTrack]
    var rawTrackIds: [Int]
}

struct RecShelf: Identifiable {
    var id: String { title }
    var title: String
    var description: String
    var items: [SCPlaylist]
}

enum RepeatMode: String, Codable {
    case off
    case all
    case one

    mutating func cycle() {
        switch self {
        case .off: self = .all
        case .all: self = .one
        case .one: self = .off
        }
    }
}

enum OutputTarget: String, Codable {
    case iphone
    case pcRemote
}

enum WaveMode: String, CaseIterable, Codable, Identifiable {
    case discovery
    case mix

    var id: String { rawValue }
    var title: String {
        switch self {
        case .discovery: return "✨ Открытия"
        case .mix: return "🔥 Микс с лайками"
        }
    }
}

enum WaveMood: String, CaseIterable, Codable, Identifiable {
    case all, chill, energy, night, rap, rock

    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: return "🎧 Всё"
        case .chill: return "🌙 Чилл"
        case .energy: return "⚡ Энергия"
        case .night: return "🌃 Ночь"
        case .rap: return "🎤 Рэп"
        case .rock: return "🎸 Рок"
        }
    }

    var keywords: [String] {
        switch self {
        case .all: return []
        case .chill: return ["chill", "lofi", "lo-fi", "ambient", "soft", "acoustic", "calm", "indie", "relax", "sad"]
        case .energy: return ["phonk", "dnb", "drum", "house", "techno", "edm", "hyperpop", "trap", "bass", "hard", "gym", "workout"]
        case .night: return ["night", "dark", "wave", "synth", "slowed", "reverb", "drift", "deep", "ambient", "witch"]
        case .rap: return ["rap", "hip-hop", "hiphop", "trap", "drill", "underground", "cloud", "рэп", "хип-хоп"]
        case .rock: return ["rock", "metal", "punk", "alt", "grunge", "guitar", "post-punk", "инди", "рок"]
        }
    }
}

enum ActiveWaveKind: Equatable {
    case none
    case myWave
    case trackWave(SCTrack)
}

enum FXPresetKey: String, CaseIterable, Codable, Identifiable {
    case none, slowed, nightcore, hall, underwater, lofi

    var id: String { rawValue }

    var title: String {
        switch self {
        case .none: return "⚪ Обычный"
        case .slowed: return "🌊 Slowed + Reverb"
        case .nightcore: return "⚡ Nightcore"
        case .hall: return "🏛 Концертный зал"
        case .underwater: return "🫧 Underwater"
        case .lofi: return "📻 Радио Lo-Fi"
        }
    }

    var shortTitle: String {
        switch self {
        case .none: return "Обычный"
        case .slowed: return "Slowed"
        case .nightcore: return "Nightcore"
        case .hall: return "Зал"
        case .underwater: return "Underwater"
        case .lofi: return "Lo-Fi"
        }
    }
}

enum EQPresetKey: String, CaseIterable, Codable, Identifiable {
    case auto, flat, bass, phonk, hiphop, electronic, rock, vocal, chill, club, custom

    var id: String { rawValue }

    var title: String {
        switch self {
        case .auto: return "✨ Авто ИИ (под каждую песню)"
        case .flat: return "⚪ Ровный (Flat)"
        case .bass: return "🔥 Bass Boost"
        case .phonk: return "⚡ Phonk / 808"
        case .hiphop: return "🎤 Рэп / Хип-Хоп"
        case .electronic: return "🎛 Электроника / DnB"
        case .rock: return "🎸 Рок / Метал"
        case .vocal: return "🎙 Чистый вокал"
        case .chill: return "🌙 Ночной / Lo-Fi"
        case .club: return "🪩 Клуб / Объём"
        case .custom: return "🎚 Своя настройка"
        }
    }

    var shortTitle: String {
        switch self {
        case .auto: return "Авто ИИ"
        case .flat: return "Flat"
        case .bass: return "Bass"
        case .phonk: return "Phonk"
        case .hiphop: return "Рэп"
        case .electronic: return "EDM"
        case .rock: return "Рок"
        case .vocal: return "Вокал"
        case .chill: return "Ночной"
        case .club: return "Клуб"
        case .custom: return "Своя"
        }
    }

    var defaultBands: [Float] {
        switch self {
        case .auto, .flat, .custom: return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        case .bass:       return [7, 6, 4, 1, 0, 0, 1, 2, 3, 2]
        case .phonk:      return [8, 7, 3, -2, -1, 1, 3, 4, 3, 2]
        case .hiphop:     return [6, 5, 2, 0, -1, 1, 2, 3, 2, 1]
        case .electronic: return [6, 5, 2, -1, -2, 0, 2, 4, 5, 4]
        case .rock:       return [4, 3, 1, -1, -2, 1, 3, 4, 4, 3]
        case .vocal:      return [-1, 0, 1, 2, 3, 4, 4, 3, 2, 1]
        case .chill:      return [3, 3, 2, 1, 0, -1, -2, -2, -3, -3]
        case .club:       return [6, 5, 3, 0, -1, 1, 2, 4, 5, 5]
        }
    }
}

struct LyricLine: Identifiable, Equatable {
    let id: Int
    let time: Double
    let text: String
}

struct LyricsResult {
    let found: Bool
    let synced: [LyricLine]
    let plain: String
    let trackName: String
    let artistName: String
}

struct OfflineEntry: Identifiable, Codable, Equatable {
    var scId: String
    var track: SCTrack
    var audioFileName: String
    var artworkFileName: String?
    var fileSizeBytes: Int64
    var savedAt: Date

    var id: String { scId }
}

struct RecentHistoryItem: Identifiable, Codable, Equatable {
    var id: String
    var track: SCTrack
    var playedAt: Date
}

struct TrackStatEntry: Identifiable, Codable {
    var scId: String
    var title: String
    var artist: String
    var artworkUrl: String?
    var playCount: Int
    var id: String { scId }
}

struct ListeningStatsData: Codable {
    var totalSeconds: Double = 0
    var totalPlays: Int = 0
    var artistPlays: [String: Int] = [:]
    var trackStats: [String: TrackStatEntry] = [:]
    var recentHistory: [RecentHistoryItem] = []
}

struct SavedSession: Codable {
    var queue: [SCTrack]
    var currentIndex: Int
    var queueTitle: String
}

struct UpdateStatus: Equatable {
    var available: Bool = false
    var remoteCommit: String = ""
    var publishedAt: String = ""
    var releaseNotes: String = ""
    var ipaDownloadUrl: String = "https://github.com/Sponak/soundbridge-sc/releases/download/ios-latest/SoundBridge.ipa"
}

enum AppTheme {
    static let bg = Color(red: 10/255, green: 12/255, blue: 18/255)
    static let card = Color(red: 20/255, green: 23/255, blue: 32/255)
    static let elev = Color(red: 31/255, green: 35/255, blue: 47/255)
    static let border = Color(red: 46/255, green: 50/255, blue: 64/255)
    static let scOrange = Color(red: 255/255, green: 85/255, blue: 0/255)
    static let btBlue = Color(red: 56/255, green: 189/255, blue: 248/255)

    static let accentPresets: [(name: String, hex: String)] = [
        ("SoundCloud", "#ff5500"),
        ("Неон", "#a855f7"),
        ("Океан", "#3b82f6"),
        ("Изумруд", "#22c55e"),
        ("Розовый", "#ec4899"),
        ("Золото", "#f59e0b"),
        ("Бирюза", "#06b6d4"),
        ("Красный", "#ef4444"),
    ]
}

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&int)
        let r, g, b: UInt64
        if cleaned.count == 6 {
            r = (int >> 16) & 0xFF
            g = (int >> 8) & 0xFF
            b = int & 0xFF
        } else {
            r = 255; g = 85; b = 0
        }
        self.init(red: Double(r) / 255.0, green: Double(g) / 255.0, blue: Double(b) / 255.0)
    }

    func toHexString() -> String {
        let ui = UIColor(self)
        var r: CGFloat = 1, g: CGFloat = 0.33, b: CGFloat = 0, a: CGFloat = 1
        ui.getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02x%02x%02x", Int(round(r * 255)), Int(round(g * 255)), Int(round(b * 255)))
    }
}

func formatDuration(_ seconds: Double) -> String {
    guard seconds.isFinite && seconds >= 0 else { return "0:00" }
    let total = Int(seconds)
    return String(format: "%d:%02d", total / 60, total % 60)
}

func formatBytes(_ bytes: Int64) -> String {
    let mb = Double(bytes) / (1024.0 * 1024.0)
    if mb >= 1024 {
        return String(format: "%.2f ГБ", mb / 1024.0)
    }
    return String(format: "%.1f МБ", mb)
}
