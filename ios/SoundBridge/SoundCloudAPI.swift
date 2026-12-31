import Foundation

enum StreamResolution {
    case localAudioFile(URL)
    case hlsStreamURL(URL)
    case blocked(String)
}

final class SoundCloudAPI {
    static let shared = SoundCloudAPI()

    private let ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    private let desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private let tokenKey = "sc_oauth_token_v1"
    private let userKey = "sc_cached_user_v1"

    private var cachedClientId: String?
    private var clientIdFetchedAt: Date = .distantPast
    private var cachedLikes: [SCTrack] = []
    private var likesFetchedAt: Date = .distantPast

    var oauthToken: String? {
        get { UserDefaults.standard.string(forKey: tokenKey) }
        set {
            if let v = newValue, !v.isEmpty {
                UserDefaults.standard.set(v, forKey: tokenKey)
            } else {
                UserDefaults.standard.removeObject(forKey: tokenKey)
                UserDefaults.standard.removeObject(forKey: userKey)
                cachedLikes = []
                likesFetchedAt = .distantPast
            }
        }
    }

    var cachedUser: SCUser? {
        get {
            guard oauthToken != nil,
                  let data = UserDefaults.standard.data(forKey: userKey),
                  let u = try? JSONDecoder().decode(SCUser.self, from: data) else { return nil }
            return u
        }
        set {
            if let u = newValue, let data = try? JSONEncoder().encode(u) {
                UserDefaults.standard.set(data, forKey: userKey)
            } else {
                UserDefaults.standard.removeObject(forKey: userKey)
            }
        }
    }

    private init() {}

    // MARK: - Client ID Auto-Discovery

    func getClientId(force: Bool = false) async throws -> String {
        if !force, let cid = cachedClientId, Date().timeIntervalSince(clientIdFetchedAt) < 14400 {
            return cid
        }
        guard let homeUrl = URL(string: "https://soundcloud.com") else {
            throw URLError(.badURL)
        }
        var req = URLRequest(url: homeUrl)
        req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
        let (data, _) = try await URLSession.shared.data(for: req)
        let html = String(data: data, encoding: .utf8) ?? ""

        let jsRegex = try NSRegularExpression(pattern: "https://a-v2\\.sndcdn\\.com/assets/[0-9a-zA-Z-]+\\.js")
        let matches = jsRegex.matches(in: html, range: NSRange(html.startIndex..., in: html))
        let scriptUrls = matches.compactMap { Range($0.range, in: html).map { String(html[$0]) } }

        let cidRegex = try NSRegularExpression(pattern: "client_id[:=][\"']([a-zA-Z0-9]{32})[\"']")

        for urlStr in scriptUrls.suffix(10).reversed() {
            guard let u = URL(string: urlStr) else { continue }
            var jreq = URLRequest(url: u)
            jreq.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
            if let (jdata, _) = try? await URLSession.shared.data(for: jreq),
               let js = String(data: jdata, encoding: .utf8),
               let m = cidRegex.firstMatch(in: js, range: NSRange(js.startIndex..., in: js)),
               let r = Range(m.range(at: 1), in: js) {
                let cid = String(js[r])
                cachedClientId = cid
                clientIdFetchedAt = Date()
                return cid
            }
        }
        throw NSError(domain: "SoundCloud", code: 1, userInfo: [NSLocalizedDescriptionKey: "Не удалось получить client_id SoundCloud (проверь VPN)"])
    }

    private func apiRequest(_ urlStr: String, method: String = "GET", retry: Bool = true) async throws -> Any {
        let cid = try await getClientId(force: !retry)
        let fullStr: String
        if urlStr.contains("client_id=") {
            fullStr = urlStr
        } else {
            let sep = urlStr.contains("?") ? "&" : "?"
            fullStr = "\(urlStr)\(sep)client_id=\(cid)"
        }
        guard let url = URL(string: fullStr) else { throw URLError(.badURL) }

        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token = oauthToken {
            req.setValue("OAuth \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0

        if (status == 401 || status == 403) && retry {
            return try await apiRequest(urlStr, method: method, retry: false)
        }
        if status == 204 || data.isEmpty {
            return ["ok": true]
        }
        guard (200...299).contains(status) else {
            throw NSError(domain: "SoundCloud", code: status, userInfo: [NSLocalizedDescriptionKey: "SoundCloud API ошибка \(status)"])
        }
        return try JSONSerialization.jsonObject(with: data, options: [])
    }

    // MARK: - Normalization

    private func upgradeArt(_ url: String?) -> String? {
        guard let u = url, !u.isEmpty else { return nil }
        return u.replacingOccurrences(of: "-large.", with: "-t500x500.")
                .replacingOccurrences(of: "-t300x300.", with: "-t500x500.")
    }

    private func parseTrack(_ dict: [String: Any], liked: Bool = false) -> SCTrack? {
        guard let rawId = dict["id"] else { return nil }
        let scId = "\(rawId)"
        let user = dict["user"] as? [String: Any]
        let art = upgradeArt((dict["artwork_url"] as? String) ?? (user?["avatar_url"] as? String))
        return SCTrack(
            uid: "sc-\(scId)-\(UUID().uuidString.prefix(5))",
            source: .soundcloud,
            scId: scId,
            title: (dict["title"] as? String) ?? "Без названия",
            artist: (user?["username"] as? String) ?? "SoundCloud",
            durationMs: (dict["duration"] as? Int) ?? 0,
            artworkUrl: art,
            permalinkUrl: (dict["permalink_url"] as? String) ?? "",
            genre: (dict["genre"] as? String) ?? "",
            playbackCount: (dict["playback_count"] as? Int) ?? 0,
            likesCount: (dict["likes_count"] as? Int) ?? 0,
            liked: liked,
            policy: dict["policy"] as? String,
            localFileName: nil,
            repostedBy: nil
        )
    }

    // MARK: - Account & Feeds

    func getMe(force: Bool = false) async -> SCUser? {
        guard oauthToken != nil else { return nil }
        if !force, let cached = cachedUser { return cached }
        do {
            guard let d = try await apiRequest("https://api-v2.soundcloud.com/me") as? [String: Any],
                  let id = d["id"] as? Int else { return cachedUser }
            let user = SCUser(
                id: id,
                username: (d["username"] as? String) ?? (d["full_name"] as? String) ?? "User",
                fullName: (d["full_name"] as? String) ?? "",
                avatarUrl: upgradeArt(d["avatar_url"] as? String),
                likesCount: (d["likes_count"] as? Int) ?? 0
            )
            cachedUser = user
            return user
        } catch {
            return cachedUser
        }
    }

    func getMyLikes(force: Bool = false) async throws -> [SCTrack] {
        guard let me = await getMe(force: false) else {
            throw NSError(domain: "SoundCloud", code: 401, userInfo: [NSLocalizedDescriptionKey: "Войди в аккаунт SoundCloud"])
        }
        if !force && !cachedLikes.isEmpty && Date().timeIntervalSince(likesFetchedAt) < 300 {
            return cachedLikes
        }

        var all: [SCTrack] = []
        var seen = Set<String>()
        var nextUrl: String? = "https://api-v2.soundcloud.com/users/\(me.id)/track_likes?limit=200&linked_partitioning=1"
        var pages = 0

        while let url = nextUrl, pages < 25, all.count < 5000 {
            pages += 1
            guard let d = try await apiRequest(url) as? [String: Any],
                  let col = d["collection"] as? [[String: Any]] else { break }
            for item in col {
                let tDict = (item["track"] as? [String: Any]) ?? item
                if let t = parseTrack(tDict, liked: true), seen.insert(t.scId).inserted {
                    all.append(t)
                }
            }
            nextUrl = d["next_href"] as? String
        }

        cachedLikes = all
        likesFetchedAt = Date()
        return all
    }

    func getMyPlaylists() async -> [SCPlaylist] {
        guard let me = await getMe(force: false) else { return [] }
        var out: [SCPlaylist] = []
        var seen = Set<String>()
        let endpoints = [
            "https://api-v2.soundcloud.com/users/\(me.id)/playlists_without_albums?limit=50",
            "https://api-v2.soundcloud.com/users/\(me.id)/playlist_likes?limit=50"
        ]
        for ep in endpoints {
            guard let d = try? await apiRequest(ep) as? [String: Any],
                  let col = d["collection"] as? [[String: Any]] else { continue }
            for item in col {
                let pl = (item["playlist"] as? [String: Any]) ?? item
                guard let idRaw = pl["id"] else { continue }
                let pid = "\(idRaw)"
                guard seen.insert(pid).inserted else { continue }
                let user = pl["user"] as? [String: Any]
                let rawTracks = (pl["tracks"] as? [[String: Any]]) ?? []
                let firstArt = rawTracks.first?["artwork_url"] as? String
                out.append(SCPlaylist(
                    id: pid,
                    title: (pl["title"] as? String) ?? "Плейлист",
                    subtitle: (user?["username"] as? String) ?? me.username,
                    artworkUrl: upgradeArt((pl["artwork_url"] as? String) ?? firstArt ?? (user?["avatar_url"] as? String)),
                    permalinkUrl: (pl["permalink_url"] as? String) ?? "",
                    trackCount: (pl["track_count"] as? Int) ?? rawTracks.count,
                    embeddedTracks: rawTracks.compactMap { parseTrack($0) },
                    rawTrackIds: rawTracks.compactMap { $0["id"] as? Int }
                ))
            }
        }
        return out
    }

    func getMyStream() async -> [SCTrack] {
        guard oauthToken != nil else { return [] }
        guard let d = try? await apiRequest("https://api-v2.soundcloud.com/stream?limit=40&linked_partitioning=1") as? [String: Any],
              let col = d["collection"] as? [[String: Any]] else { return [] }
        var out: [SCTrack] = []
        var seen = Set<String>()
        for item in col {
            guard let td = item["track"] as? [String: Any], var t = parseTrack(td) else { continue }
            guard seen.insert(t.scId).inserted else { continue }
            let typeStr = (item["type"] as? String) ?? ""
            if typeStr.contains("repost"), let u = item["user"] as? [String: Any] {
                t.repostedBy = u["username"] as? String
            }
            out.append(t)
        }
        return out
    }

    func getRecommendations() async -> (shelves: [RecShelf], waveTracks: [SCTrack]) {
        var shelves: [RecShelf] = []
        if let d = try? await apiRequest("https://api-v2.soundcloud.com/mixed-selections?variant_ids=&limit=20") as? [String: Any],
           let col = d["collection"] as? [[String: Any]] {
            for sel in col {
                let itemsWrap = sel["items"] as? [String: Any]
                let rawItems = (itemsWrap?["collection"] as? [[String: Any]]) ?? []
                var items: [SCPlaylist] = []
                var seenKeys = Set<String>()
                for pl in rawItems {
                    let key = (pl["urn"] as? String) ?? "\(pl["id"] ?? "")"
                    guard !key.isEmpty, seenKeys.insert(key).inserted else { continue }
                    let rawTracks = (pl["tracks"] as? [[String: Any]]) ?? []
                    let user = pl["user"] as? [String: Any]
                    let firstArt = rawTracks.first?["artwork_url"] as? String
                    items.append(SCPlaylist(
                        id: key,
                        title: (pl["title"] as? String) ?? (pl["short_title"] as? String) ?? "Микс",
                        subtitle: (pl["description"] as? String) ?? (user?["username"] as? String) ?? "Микс SoundCloud",
                        artworkUrl: upgradeArt((pl["artwork_url"] as? String) ?? (pl["calculated_artwork_url"] as? String) ?? firstArt ?? (user?["avatar_url"] as? String)),
                        permalinkUrl: (pl["permalink_url"] as? String) ?? "",
                        trackCount: (pl["track_count"] as? Int) ?? rawTracks.count,
                        embeddedTracks: rawTracks.compactMap { parseTrack($0) },
                        rawTrackIds: rawTracks.compactMap { $0["id"] as? Int }
                    ))
                }
                if !items.isEmpty {
                    shelves.append(RecShelf(
                        title: (sel["title"] as? String) ?? "Рекомендации",
                        description: (sel["description"] as? String) ?? "",
                        items: Array(items.prefix(12))
                    ))
                }
            }
        }

        // Personalized Wave from recent likes
        var wave: [SCTrack] = []
        if oauthToken != nil, let likes = try? await getMyLikes(force: false) {
            var seen = Set(likes.map { $0.scId })
            for seed in likes.prefix(3) {
                if let rd = try? await apiRequest("https://api-v2.soundcloud.com/tracks/\(seed.scId)/related?limit=12") as? [String: Any],
                   let rcol = rd["collection"] as? [[String: Any]] {
                    for td in rcol {
                        if let t = parseTrack(td), seen.insert(t.scId).inserted {
                            wave.append(t)
                        }
                    }
                }
            }
        }
        return (shelves, Array(wave.prefix(30)))
    }

    func fetchTracksByIds(_ ids: [Int]) async -> [SCTrack] {
        guard !ids.isEmpty else { return [] }
        var out: [SCTrack] = []
        let limited = Array(ids.prefix(100))
        for start in stride(from: 0, to: limited.count, by: 40) {
            let chunk = limited[start..<min(start + 40, limited.count)]
            let joined = chunk.map(String.init).joined(separator: ",")
            if let arr = try? await apiRequest("https://api-v2.soundcloud.com/tracks?ids=\(joined)") as? [[String: Any]] {
                out.append(contentsOf: arr.compactMap { parseTrack($0) })
            }
        }
        return out
    }

    func loadPlaylistTracks(_ pl: SCPlaylist) async -> [SCTrack] {
        if !pl.rawTrackIds.isEmpty {
            let fetched = await fetchTracksByIds(pl.rawTrackIds)
            if !fetched.isEmpty { return fetched }
        }
        if !pl.embeddedTracks.isEmpty { return pl.embeddedTracks }
        if !pl.permalinkUrl.isEmpty,
           let encoded = pl.permalinkUrl.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
           let d = try? await apiRequest("https://api-v2.soundcloud.com/resolve?url=\(encoded)") as? [String: Any],
           let rawTracks = d["tracks"] as? [[String: Any]] {
            let ids = rawTracks.compactMap { $0["id"] as? Int }
            if !ids.isEmpty {
                let fetched = await fetchTracksByIds(ids)
                if !fetched.isEmpty { return fetched }
            }
            return rawTracks.compactMap { parseTrack($0) }
        }
        return []
    }

    func searchTracks(_ query: String) async throws -> [SCTrack] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { return [] }
        guard let d = try await apiRequest("https://api-v2.soundcloud.com/search/tracks?q=\(enc)&limit=24") as? [String: Any],
              let col = d["collection"] as? [[String: Any]] else { return [] }
        return col.compactMap { parseTrack($0) }
    }

    func resolveSoundCloudUrl(_ raw: String) async throws -> (title: String, tracks: [SCTrack]) {
        var clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.lowercased().hasPrefix("http") { clean = "https://" + clean }
        guard let parsed = URL(string: clean), let host = parsed.host?.lowercased() else {
            throw NSError(domain: "SoundCloud", code: 400, userInfo: [NSLocalizedDescriptionKey: "Некорректная ссылка"])
        }
        guard host == "soundcloud.com" || host.hasSuffix(".soundcloud.com") || host == "soundcloud.app.goo.gl" else {
            throw NSError(domain: "SoundCloud", code: 400, userInfo: [NSLocalizedDescriptionKey: "Это не ссылка SoundCloud"])
        }

        var expanded = clean
        if host == "on.soundcloud.com" || host == "soundcloud.app.goo.gl" {
            var req = URLRequest(url: parsed)
            req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
            let (_, resp) = try await URLSession.shared.data(for: req)
            if let finalUrl = resp.url?.absoluteString, finalUrl.contains("soundcloud.com") {
                expanded = finalUrl.components(separatedBy: "?").first ?? finalUrl
            }
        }
        expanded = expanded.replacingOccurrences(of: "://m.soundcloud.com/", with: "://soundcloud.com/")
        guard let enc = expanded.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let d = try await apiRequest("https://api-v2.soundcloud.com/resolve?url=\(enc)") as? [String: Any] else {
            throw NSError(domain: "SoundCloud", code: 404, userInfo: [NSLocalizedDescriptionKey: "Не удалось открыть ссылку SoundCloud"])
        }

        let kind = (d["kind"] as? String) ?? ""
        if kind == "track", let t = parseTrack(d) {
            return (t.title, [t])
        }
        if kind == "playlist" || kind == "system-playlist" {
            let rawTracks = (d["tracks"] as? [[String: Any]]) ?? []
            let ids = rawTracks.compactMap { $0["id"] as? Int }
            let tracks = ids.isEmpty ? rawTracks.compactMap { parseTrack($0) } : await fetchTracksByIds(ids)
            return ((d["title"] as? String) ?? "Плейлист", tracks)
        }
        if kind == "user", let uid = d["id"] {
            if let ud = try? await apiRequest("https://api-v2.soundcloud.com/users/\(uid)/tracks?limit=30") as? [String: Any],
               let col = ud["collection"] as? [[String: Any]] {
                return ((d["username"] as? String) ?? "Исполнитель", col.compactMap { parseTrack($0) })
            }
        }
        throw NSError(domain: "SoundCloud", code: 400, userInfo: [NSLocalizedDescriptionKey: "Неподдерживаемая ссылка SoundCloud"])
    }

    func toggleLike(trackId: String, liked: Bool) async throws {
        guard let me = await getMe(force: false) else {
            throw NSError(domain: "SoundCloud", code: 401, userInfo: [NSLocalizedDescriptionKey: "Сначала войди в SoundCloud"])
        }
        _ = try await apiRequest(
            "https://api-v2.soundcloud.com/users/\(me.id)/track_likes/\(trackId)",
            method: liked ? "PUT" : "DELETE"
        )
        likesFetchedAt = .distantPast
    }

    // MARK: - Stream Resolution & Fast HLS Assembly for 10-Band EQ

    func resolvePlayableAudio(for track: SCTrack) async throws -> StreamResolution {
        guard let d = try await apiRequest("https://api-v2.soundcloud.com/tracks/\(track.scId)") as? [String: Any] else {
            return .blocked("Трек недоступен")
        }
        if (d["policy"] as? String) == "BLOCK" {
            return .blocked("Трек заблокирован автором или в регионе")
        }
        let media = d["media"] as? [String: Any]
        let transcodings = (media?["transcodings"] as? [[String: Any]]) ?? []
        let playable = transcodings.filter { t in
            let proto = ((t["format"] as? [String: Any])?["protocol"] as? String)?.lowercased() ?? ""
            return proto == "progressive" || proto == "hls"
        }
        guard !playable.isEmpty else {
            return .blocked("DRM-защищённый трек SoundCloud")
        }

        let sorted = playable.sorted { a, b in
            func score(_ t: [String: Any]) -> Int {
                var s = 0
                if (t["snipped"] as? Bool) == true { s -= 60 }
                let fmt = t["format"] as? [String: Any]
                let proto = (fmt?["protocol"] as? String) ?? ""
                let mime = (fmt?["mime_type"] as? String) ?? ""
                if proto == "progressive" { s += 50 }
                if mime.contains("audio/mp4") { s += 30 }
                if mime.contains("audio/mpeg") && !mime.contains("mpegurl") { s += 25 }
                if mime.contains("mpegurl") { s -= 20 }
                return s
            }
            return score(a) > score(b)
        }

        let cid = try await getClientId()
        let auth = (d["track_authorization"] as? String).map { "&track_authorization=\($0)" } ?? ""

        for t in sorted {
            guard let tUrlStr = t["url"] as? String else { continue }
            let sep = tUrlStr.contains("?") ? "&" : "?"
            guard let reqUrl = URL(string: "\(tUrlStr)\(sep)client_id=\(cid)\(auth)") else { continue }
            var req = URLRequest(url: reqUrl)
            req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
            if let token = oauthToken { req.setValue("OAuth \(token)", forHTTPHeaderField: "Authorization") }

            guard let (sdata, sresp) = try? await URLSession.shared.data(for: req),
                  ((sresp as? HTTPURLResponse)?.statusCode ?? 0) == 200,
                  let sjson = try? JSONSerialization.jsonObject(with: sdata) as? [String: Any],
                  let mediaUrlStr = sjson["url"] as? String,
                  let mediaUrl = URL(string: mediaUrlStr) else { continue }

            let fmt = t["format"] as? [String: Any]
            let proto = (fmt?["protocol"] as? String) ?? "hls"
            let mime = (fmt?["mime_type"] as? String) ?? ""

            // For tracks <= 12 min, assemble locally so AVAudioEngine's 10-Band EQ + Real-Time Auto-AI work!
            if track.durationMs <= 12 * 60 * 1000 {
                if proto == "progressive" {
                    if let localFile = try? await downloadFile(from: mediaUrl, ext: "mp3", id: track.scId) {
                        return .localAudioFile(localFile)
                    }
                } else if proto == "hls" {
                    let ext = mime.contains("mp4") ? "m4a" : "mp3"
                    if let assembled = try? await assembleHlsToLocalFile(m3u8Url: mediaUrl, ext: ext, id: track.scId) {
                        return .localAudioFile(assembled)
                    }
                }
            }
            // Fallback: direct native AVPlayer HLS stream (instant for huge 1-hour mixes!)
            return .hlsStreamURL(mediaUrl)
        }
        return .blocked("Не удалось получить поток SoundCloud")
    }

    private func cacheFileURL(id: String, ext: String) -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("sb_audio_cache", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("sc_\(id).\(ext)")
    }

    private func downloadFile(from url: URL, ext: String, id: String) async throws -> URL {
        let dest = cacheFileURL(id: id, ext: ext)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }
        var req = URLRequest(url: url)
        req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
        let (data, _) = try await URLSession.shared.data(for: req)
        try data.write(to: dest, options: .atomic)
        return dest
    }

    private func assembleHlsToLocalFile(m3u8Url: URL, ext: String, id: String) async throws -> URL {
        let dest = cacheFileURL(id: id, ext: ext)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }

        var req = URLRequest(url: m3u8Url)
        req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
        let (mdata, _) = try await URLSession.shared.data(for: req)
        let m3u8 = String(data: mdata, encoding: .utf8) ?? ""
        guard m3u8.contains("#EXTM3U") else { throw URLError(.cannotDecodeRawData) }

        var segmentUrls: [URL] = []
        let lines = m3u8.components(separatedBy: .newlines)
        for rawLine in lines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if line.hasPrefix("#EXT-X-MAP:") {
                if let r1 = line.range(of: "URI=\""),
                   let r2 = line[r1.upperBound...].range(of: "\"") {
                    let uri = String(line[r1.upperBound..<r2.lowerBound])
                    if let u = URL(string: uri, relativeTo: m3u8Url)?.absoluteURL {
                        segmentUrls.append(u)
                    }
                }
            } else if !line.hasPrefix("#") {
                if let u = URL(string: line, relativeTo: m3u8Url)?.absoluteURL {
                    segmentUrls.append(u)
                }
            }
        }
        guard !segmentUrls.isEmpty && segmentUrls.count <= 90 else {
            throw URLError(.dataLengthExceedsMaximum)
        }

        // Download all segments in parallel preserving order
        let chunks = try await withThrowingTaskGroup(of: (Int, Data).self) { group -> [Data] in
            for (idx, segUrl) in segmentUrls.enumerated() {
                group.addTask {
                    var sreq = URLRequest(url: segUrl)
                    sreq.setValue(self.desktopUA, forHTTPHeaderField: "User-Agent")
                    let (segData, _) = try await URLSession.shared.data(for: sreq)
                    return (idx, segData)
                }
            }
            var ordered = Array(repeating: Data(), count: segmentUrls.count)
            for try await (idx, data) in group {
                ordered[idx] = data
            }
            return ordered
        }

        var combined = Data()
        for chunk in chunks { combined.append(chunk) }
        guard combined.count > 2048 else { throw URLError(.zeroByteResource) }
        try combined.write(to: dest, options: .atomic)
        return dest
    }
}
