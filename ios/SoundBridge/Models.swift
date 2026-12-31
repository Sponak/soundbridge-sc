import Foundation
import SwiftUI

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

enum AppTheme {
    static let bg = Color(red: 14/255, green: 14/255, blue: 16/255)
    static let card = Color(red: 24/255, green: 24/255, blue: 27/255)
    static let elev = Color(red: 34/255, green: 34/255, blue: 40/255)
    static let border = Color(red: 46/255, green: 46/255, blue: 54/255)
    static let scOrange = Color(red: 255/255, green: 85/255, blue: 0/255)
    static let btBlue = Color(red: 56/255, green: 189/255, blue: 248/255)
}

func formatDuration(_ seconds: Double) -> String {
    guard seconds.isFinite && seconds >= 0 else { return "0:00" }
    let total = Int(seconds)
    return String(format: "%d:%02d", total / 60, total % 60)
}
