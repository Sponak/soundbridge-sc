import Foundation

final class SmartShuffleStore: ObservableObject {
    static let shared = SmartShuffleStore()

    private let key = "soundbridge_played_keys_v1"
    @Published private(set) var playedKeys: Set<String> = []

    private init() {
        if let saved = UserDefaults.standard.stringArray(forKey: key) {
            playedKeys = Set(saved)
        }
    }

    private func persist() {
        UserDefaults.standard.set(Array(playedKeys), forKey: key)
    }

    func markPlayed(_ track: SCTrack) {
        let k = track.canonicalKey
        if !playedKeys.contains(k) {
            playedKeys.insert(k)
            persist()
        }
    }

    func isPlayed(_ track: SCTrack) -> Bool {
        playedKeys.contains(track.canonicalKey)
    }

    func resetAll() {
        playedKeys.removeAll()
        persist()
    }

    func reset(for tracks: [SCTrack]) {
        for t in tracks { playedKeys.remove(t.canonicalKey) }
        persist()
    }

    func fisherYates(_ tracks: [SCTrack]) -> [SCTrack] {
        var copy = tracks
        guard copy.count > 1 else { return copy }
        for i in stride(from: copy.count - 1, through: 1, by: -1) {
            let j = Int.random(in: 0...i)
            copy.swapAt(i, j)
        }
        return copy
    }

    func buildUnplayedOnlyShuffle(_ tracks: [SCTrack]) -> (tracks: [SCTrack], cycleReset: Bool) {
        var seen = Set<String>()
        var unique: [SCTrack] = []
        for t in tracks {
            if seen.insert(t.canonicalKey).inserted { unique.append(t) }
        }
        var unplayed = unique.filter { !isPlayed($0) }
        var cycleReset = false
        if unplayed.isEmpty && !unique.isEmpty {
            reset(for: unique)
            unplayed = unique
            cycleReset = true
        }
        return (fisherYates(unplayed), cycleReset)
    }

    func stats(for tracks: [SCTrack]) -> (total: Int, played: Int, remaining: Int) {
        let played = tracks.filter { isPlayed($0) }.count
        return (tracks.count, played, max(0, tracks.count - played))
    }
}
