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

    private let stateLock = NSLock()
    private var _cachedClientId: String?
    private var _clientIdFetchedAt: Date = .distantPast
    private var _cachedLikes: [SCTrack] = []
    private var _likesFetchedAt: Date = .distantPast
    private var _sessionExpired: Bool = false

    private var cachedClientId: String? {
        get { stateLock.withLock { _cachedClientId } }
        set { stateLock.withLock { _cachedClientId = newValue } }
    }
    private var clientIdFetchedAt: Date {
        get { stateLock.withLock { _clientIdFetchedAt } }
        set { stateLock.withLock { _clientIdFetchedAt = newValue } }
    }
    private var cachedLikes: [SCTrack] {
        get { stateLock.withLock { _cachedLikes } }
        set { stateLock.withLock { _cachedLikes = newValue } }
    }
    private var likesFetchedAt: Date {
        get { stateLock.withLock { _likesFetchedAt } }
        set { stateLock.withLock { _likesFetchedAt = newValue } }
    }
    var sessionExpired: Bool {
        get { stateLock.withLock { _sessionExpired } }
        set { stateLock.withLock { _sessionExpired = newValue } }
    }

    private actor ClientIdGate {
        private var inFlight: Task<String, Error>?

        func run(force: Bool, work: @escaping () async throws -> String) async throws -> String {
            if !force, let existing = inFlight {
                return try await existing.value
            }
            let task = Task { try await work() }
            inFlight = task
            defer { inFlight = nil }
            return try await task.value
        }
    }
    private let clientIdGate = ClientIdGate()

    var oauthToken: String? {
        get { UserDefaults.standard.string(forKey: tokenKey) }
        set {
            if let v = newValue, !v.isEmpty {
                UserDefaults.standard.set(v, forKey: tokenKey)
                sessionExpired = false
            } else {
                UserDefaults.standard.removeObject(forKey: tokenKey)
                UserDefaults.standard.removeObject(forKey: userKey)
                cachedLikes = []
                likesFetchedAt = .distantPast
                sessionExpired = false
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
        return try await clientIdGate.run(force: force) {
            if !force, let cid = self.cachedClientId, Date().timeIntervalSince(self.clientIdFetchedAt) < 14400 {
                return cid
            }
            guard let homeUrl = URL(string: "https://soundcloud.com") else {
                throw URLError(.badURL)
            }
            var req = URLRequest(url: homeUrl, timeoutInterval: 12)
            req.cachePolicy = .reloadIgnoringLocalCacheData
            req.setValue(self.desktopUA, forHTTPHeaderField: "User-Agent")
            let (data, _) = try await URLSession.shared.data(for: req)
            let html = String(data: data, encoding: .utf8) ?? ""

            let jsRegex = try NSRegularExpression(pattern: "https://a-v2\\.sndcdn\\.com/assets/[^\"'\\s]+\\.js")
            let matches = jsRegex.matches(in: html, range: NSRange(html.startIndex..., in: html))
            let scriptUrls = matches.compactMap { Range($0.range, in: html).map { String(html[$0]) } }

            let cidRegex = try NSRegularExpression(pattern: "client_id\\s*[:=]\\s*[\"']([a-zA-Z0-9]{24,40})[\"']")

            for urlStr in scriptUrls.suffix(14).reversed() {
                guard let u = URL(string: urlStr) else { continue }
                var jreq = URLRequest(url: u, timeoutInterval: 10)
                jreq.setValue(self.desktopUA, forHTTPHeaderField: "User-Agent")
                if let (jdata, _) = try? await URLSession.shared.data(for: jreq),
                   let js = String(data: jdata, encoding: .utf8),
                   let m = cidRegex.firstMatch(in: js, range: NSRange(js.startIndex..., in: js)),
                   let r = Range(m.range(at: 1), in: js) {
                    let cid = String(js[r])
                    self.cachedClientId = cid
                    self.clientIdFetchedAt = Date()
                    return cid
                }
            }
            throw NSError(domain: "SoundCloud", code: 1, userInfo: [NSLocalizedDescriptionKey: "Не удалось подключиться к SoundCloud (проверь интернет или VPN)"])
        }
    }

    private func urlWithClientId(_ urlStr: String, clientId cid: String) -> URL? {
        guard var comps = URLComponents(string: urlStr) else { return URL(string: urlStr) }
        var items = (comps.queryItems ?? []).filter { $0.name != "client_id" }
        items.append(URLQueryItem(name: "client_id", value: cid))
        comps.queryItems = items
        return comps.url
    }

    private func apiRequest(
        _ urlStr: String,
        method: String = "GET",
        retry: Bool = true,
        timeout: TimeInterval = 15,
        allowUnauthFallback: Bool = false,
        omitAuth: Bool = false
    ) async throws -> Any {
        let cid = try await getClientId(force: !retry && !omitAuth)
        guard let url = urlWithClientId(urlStr, clientId: cid) else { throw URLError(.badURL) }

        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue(desktopUA, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let hasAuth = !omitAuth && oauthToken != nil
        if !omitAuth, let token = oauthToken {
            req.setValue("OAuth \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0

        if status == 401 {
            if retry {
                // Step 1: refresh SoundCloud client_id (rotates regularly even for logged-in sessions!)
                return try await apiRequest(
                    urlStr,
                    method: method,
                    retry: false,
                    timeout: timeout,
                    allowUnauthFallback: allowUnauthFallback,
                    omitAuth: omitAuth
                )
            }
            if hasAuth {
                // Fresh client_id still returned 401 -> OAuth session expired!
                sessionExpired = true
                if allowUnauthFallback {
                    // Keep public recs, search & track playback working even if user's session expired!
                    return try await apiRequest(
                        urlStr,
                        method: method,
                        retry: false,
                        timeout: timeout,
                        allowUnauthFallback: false,
                        omitAuth: true
                    )
                }
                throw NSError(domain: "SoundCloud", code: 401, userInfo: [NSLocalizedDescriptionKey: "Сессия SoundCloud истекла (401) — нажми «Выйти» и войди заново"])
            }
        } else if status == 403 && retry && method == "GET" {
            return try await apiRequest(
                urlStr,
                method: method,
                retry: false,
                timeout: timeout,
                allowUnauthFallback: allowUnauthFallback,
                omitAuth: omitAuth
            )
        }
        if status == 204 || data.isEmpty {
            return ["ok": true]
        }
        guard (200...299).contains(status) else {
            throw NSError(domain: "SoundCloud", code: status, userInfo: [NSLocalizedDescriptionKey: "SoundCloud API ошибка \(status)"])
        }
        if hasAuth {
            sessionExpired = false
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

    func getRecommendations(knownLikes: [SCTrack] = []) async -> (shelves: [RecShelf], waveTracks: [SCTrack]) {
        var shelves: [RecShelf] = []
        if let d = try? await apiRequest("https://api-v2.soundcloud.com/mixed-selections?variant_ids=&limit=20", allowUnauthFallback: true) as? [String: Any],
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

        // Personalized Wave from recent likes (use quick seeds so recs don't block on 25 pages of likes!)
        var wave: [SCTrack] = []
        let seedLikes: [SCTrack]
        if !knownLikes.isEmpty {
            seedLikes = knownLikes
        } else if oauthToken != nil {
            seedLikes = await getQuickSeedLikes()
        } else {
            seedLikes = []
        }
        if !seedLikes.isEmpty {
            var seen = Set(seedLikes.map { $0.scId })
            for seed in seedLikes.prefix(3) {
                if let rd = try? await apiRequest("https://api-v2.soundcloud.com/tracks/\(seed.scId)/related?limit=12", allowUnauthFallback: true) as? [String: Any],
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
            if let arr = try? await apiRequest("https://api-v2.soundcloud.com/tracks?ids=\(joined)", allowUnauthFallback: true) as? [[String: Any]] {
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
           let d = try? await apiRequest("https://api-v2.soundcloud.com/resolve?url=\(encoded)", allowUnauthFallback: true) as? [String: Any],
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
        guard let d = try await apiRequest("https://api-v2.soundcloud.com/search/tracks?q=\(enc)&limit=24", allowUnauthFallback: true) as? [String: Any],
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
              let d = try await apiRequest("https://api-v2.soundcloud.com/resolve?url=\(enc)", allowUnauthFallback: true) as? [String: Any] else {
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
            if let ud = try? await apiRequest("https://api-v2.soundcloud.com/users/\(uid)/tracks?limit=30", allowUnauthFallback: true) as? [String: Any],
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

    private func resolveTranscodingMediaURL(_ tUrlStr: String, trackAuth: String) async -> URL? {
        let baseStr = tUrlStr + (trackAuth.isEmpty ? "" : (tUrlStr.contains("?") ? "&" : "?") + "track_authorization=\(trackAuth)")
        guard let sjson = try? await apiRequest(baseStr, timeout: 12, allowUnauthFallback: true) as? [String: Any],
              let mediaUrlStr = sjson["url"] as? String else { return nil }
        return URL(string: mediaUrlStr)
    }

    func resolvePlayableAudio(for track: SCTrack) async throws -> StreamResolution {
        guard let d = try await apiRequest("https://api-v2.soundcloud.com/tracks/\(track.scId)", allowUnauthFallback: true) as? [String: Any] else {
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
                if (t["snipped"] as? Bool) == true { s -= 120 }
                let fmt = t["format"] as? [String: Any]
                let proto = ((fmt?["protocol"] as? String) ?? "").lowercased()
                let mime = ((fmt?["mime_type"] as? String) ?? "").lowercased()
                if proto == "progressive" { s += 55 }
                else if proto == "hls" { s += 25 }
                if mime.contains("audio/mp4") { s += 35 }
                else if mime.contains("audio/mpeg") && !mime.contains("mpegurl") { s += 30 }
                else if mime.contains("ogg") || mime.contains("opus") { s -= 40 }
                return s
            }
            return score(a) > score(b)
        }

        let trackAuth = (d["track_authorization"] as? String) ?? ""

        for t in sorted {
            guard let tUrlStr = t["url"] as? String,
                  let mediaUrl = await resolveTranscodingMediaURL(tUrlStr, trackAuth: trackAuth) else { continue }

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
                    if let assembled = try? await assembleHlsToLocalFile(m3u8Url: mediaUrl, ext: ext, id: track.scId, maxSegments: 180) {
                        return .localAudioFile(assembled)
                    }
                }
            }
            // Fallback: direct native AVPlayer HLS stream (instant for huge 1-hour mixes!)
            return .hlsStreamURL(mediaUrl)
        }

        // Official author-enabled direct download fallback
        if (d["downloadable"] as? Bool) == true && ((d["has_downloads_left"] as? Bool) ?? true) {
            if let dl = try? await apiRequest("https://api-v2.soundcloud.com/tracks/\(track.scId)/download", allowUnauthFallback: true) as? [String: Any],
               let uriStr = dl["redirectUri"] as? String,
               let dlUrl = URL(string: uriStr) {
                if let localFile = try? await downloadFile(from: dlUrl, ext: "mp3", id: track.scId) {
                    return .localAudioFile(localFile)
                }
                return .hlsStreamURL(dlUrl)
            }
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

    private func fetchSegmentWithRetry(_ segUrl: URL) async throws -> Data {
        var lastError: Error = URLError(.badServerResponse)
        for attempt in 0..<2 {
            do {
                var sreq = URLRequest(url: segUrl, timeoutInterval: 15)
                sreq.setValue(self.desktopUA, forHTTPHeaderField: "User-Agent")
                let (segData, sresp) = try await URLSession.shared.data(for: sreq)
                let code = (sresp as? HTTPURLResponse)?.statusCode ?? 200
                if (200...299).contains(code) && !segData.isEmpty {
                    return segData
                }
                lastError = URLError(.badServerResponse)
            } catch {
                lastError = error
            }
            if attempt == 0 {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
        }
        throw lastError
    }

    private func assembleHlsToLocalFile(m3u8Url: URL, ext: String, id: String, maxSegments: Int = 180) async throws -> URL {
        let dest = cacheFileURL(id: id, ext: ext)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }

        var req = URLRequest(url: m3u8Url, timeoutInterval: 15)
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
        guard !segmentUrls.isEmpty && segmentUrls.count <= maxSegments else {
            throw URLError(.dataLengthExceedsMaximum)
        }

        // Download segments with capped concurrency (max 6 in flight) to avoid CDN rate-limits / socket drops!
        let concurrency = 6
        let chunks = try await withThrowingTaskGroup(of: (Int, Data).self) { group -> [Data] in
            var ordered = Array(repeating: Data(), count: segmentUrls.count)
            var nextIdx = 0

            while nextIdx < min(concurrency, segmentUrls.count) {
                let idx = nextIdx
                let segUrl = segmentUrls[idx]
                nextIdx += 1
                group.addTask {
                    let data = try await self.fetchSegmentWithRetry(segUrl)
                    return (idx, data)
                }
            }

            while let (idx, data) = try await group.next() {
                ordered[idx] = data
                if nextIdx < segmentUrls.count {
                    let launchIdx = nextIdx
                    let segUrl = segmentUrls[launchIdx]
                    nextIdx += 1
                    group.addTask {
                        let segData = try await self.fetchSegmentWithRetry(segUrl)
                        return (launchIdx, segData)
                    }
                }
            }
            return ordered
        }

        var combined = Data()
        for chunk in chunks { combined.append(chunk) }
        guard combined.count > 2048 else { throw URLError(.zeroByteResource) }
        try combined.write(to: dest, options: .atomic)
        return dest
    }

    // MARK: - Permanent Offline Download (Progressive or HLS Assembly)

    func downloadAudioForOffline(track: SCTrack) async throws -> (url: URL, ext: String) {
        guard let d = try await apiRequest("https://api-v2.soundcloud.com/tracks/\(track.scId)", allowUnauthFallback: true) as? [String: Any] else {
            throw NSError(domain: "SoundCloud", code: 404, userInfo: [NSLocalizedDescriptionKey: "Трек недоступен"])
        }
        if (d["policy"] as? String) == "BLOCK" {
            throw NSError(domain: "SoundCloud", code: 403, userInfo: [NSLocalizedDescriptionKey: "Трек заблокирован"])
        }
        let media = d["media"] as? [String: Any]
        let transcodings = (media?["transcodings"] as? [[String: Any]]) ?? []
        let playable = transcodings.filter { t in
            let proto = ((t["format"] as? [String: Any])?["protocol"] as? String)?.lowercased() ?? ""
            return proto == "progressive" || proto == "hls"
        }
        let sorted = playable.sorted { a, b in
            func score(_ t: [String: Any]) -> Int {
                var s = 0
                if (t["snipped"] as? Bool) == true { s -= 120 }
                let fmt = t["format"] as? [String: Any]
                let proto = ((fmt?["protocol"] as? String) ?? "").lowercased()
                let mime = ((fmt?["mime_type"] as? String) ?? "").lowercased()
                if proto == "progressive" { s += 55 }
                else if proto == "hls" { s += 25 }
                if mime.contains("audio/mp4") { s += 35 }
                else if mime.contains("audio/mpeg") && !mime.contains("mpegurl") { s += 30 }
                else if mime.contains("ogg") || mime.contains("opus") { s -= 40 }
                return s
            }
            return score(a) > score(b)
        }

        let trackAuth = (d["track_authorization"] as? String) ?? ""

        for t in sorted {
            guard let tUrlStr = t["url"] as? String,
                  let mediaUrl = await resolveTranscodingMediaURL(tUrlStr, trackAuth: trackAuth) else { continue }

            let fmt = t["format"] as? [String: Any]
            let proto = (fmt?["protocol"] as? String) ?? "hls"
            let mime = (fmt?["mime_type"] as? String) ?? ""

            if proto == "progressive" {
                if let file = try? await downloadFile(from: mediaUrl, ext: "mp3", id: track.scId) {
                    return (file, "mp3")
                }
            } else if proto == "hls" {
                let ext = mime.contains("mp4") ? "m4a" : "mp3"
                if let file = try? await assembleHlsToLocalFile(m3u8Url: mediaUrl, ext: ext, id: track.scId, maxSegments: 600) {
                    return (file, ext)
                }
            }
        }

        if (d["downloadable"] as? Bool) == true && ((d["has_downloads_left"] as? Bool) ?? true) {
            if let dl = try? await apiRequest("https://api-v2.soundcloud.com/tracks/\(track.scId)/download", allowUnauthFallback: true) as? [String: Any],
               let uriStr = dl["redirectUri"] as? String,
               let dlUrl = URL(string: uriStr),
               let file = try? await downloadFile(from: dlUrl, ext: "mp3", id: track.scId) {
                return (file, "mp3")
            }
        }
        throw NSError(domain: "SoundCloud", code: 500, userInfo: [NSLocalizedDescriptionKey: "Трек защищён DRM или недоступен для скачивания"])
    }

    // MARK: - Infinite My Wave & Track Wave (with Mode & Mood filtering)

    private func isPlayableWaveTrack(_ dict: [String: Any]) -> Bool {
        if (dict["policy"] as? String) == "BLOCK" { return false }
        let media = dict["media"] as? [String: Any]
        if let transcodings = media?["transcodings"] as? [[String: Any]], !transcodings.isEmpty {
            let hasPlayable = transcodings.contains { t in
                let proto = ((t["format"] as? [String: Any])?["protocol"] as? String)?.lowercased() ?? ""
                let snipped = (t["snipped"] as? Bool) ?? false
                return (proto == "progressive" || proto == "hls") && !snipped
            }
            if !hasPlayable { return false }
        }
        let dur = (dict["duration"] as? Int) ?? 0
        return dur >= 25_000 && dur <= 20 * 60 * 1000
    }

    private func matchesMood(_ track: SCTrack, mood: WaveMood) -> Bool {
        let kws = mood.keywords
        if kws.isEmpty { return true }
        let hay = "\(track.title) \(track.artist) \(track.genre)".lowercased()
        return kws.contains { hay.contains($0) }
    }

    private func getQuickSeedLikes() async -> [SCTrack] {
        if !cachedLikes.isEmpty { return cachedLikes }
        guard let me = await getMe(force: false) else { return [] }
        // Fast single-page fetch (50 latest likes in ~0.4s instead of waiting for all 5000!)
        guard let d = try? await apiRequest("https://api-v2.soundcloud.com/users/\(me.id)/track_likes?limit=50&linked_partitioning=1", timeout: 6) as? [String: Any],
              let col = d["collection"] as? [[String: Any]] else { return [] }
        var out: [SCTrack] = []
        var seen = Set<String>()
        for item in col {
            let tDict = (item["track"] as? [String: Any]) ?? item
            if let t = parseTrack(tDict, liked: true), seen.insert(t.scId).inserted {
                out.append(t)
            }
        }
        return out
    }

    func generateMyWave(mode: WaveMode, mood: WaveMood, knownLikes: [SCTrack] = [], excludeIds: Set<String> = []) async throws -> [SCTrack] {
        // Ensure client_id is warmed once before parallel tasks
        _ = try? await getClientId()
        let likes = !knownLikes.isEmpty ? knownLikes : await getQuickSeedLikes()
        guard !likes.isEmpty else {
            let query = mood == .all ? "phonk chill electronic mix" : (mood.keywords.first ?? "chill")
            let found = (try? await searchTracks(query)) ?? []
            return found.shuffled()
        }

        let likedIdSet = Set(likes.map { $0.scId })
        var seen = excludeIds
        if mode == .discovery {
            seen.formUnion(likedIdSet)
        }

        // Pick 3 fast random seeds with short 6s timeout so My Wave starts in ~1-2 seconds!
        let moodLikes = mood == .all ? likes : likes.filter { matchesMood($0, mood: mood) }
        let seedPool = (moodLikes.count >= 2 ? moodLikes : likes).shuffled()
        let seeds = Array(seedPool.prefix(3))

        var discovered: [SCTrack] = []
        await withTaskGroup(of: [SCTrack].self) { group in
            for seed in seeds {
                group.addTask {
                    guard let rd = try? await self.apiRequest("https://api-v2.soundcloud.com/tracks/\(seed.scId)/related?limit=18", timeout: 6, allowUnauthFallback: true) as? [String: Any],
                          let col = rd["collection"] as? [[String: Any]] else { return [] }
                    return col.compactMap { dict -> SCTrack? in
                        guard self.isPlayableWaveTrack(dict) else { return nil }
                        return self.parseTrack(dict)
                    }
                }
            }
            for await batch in group {
                for t in batch {
                    if seen.insert(t.scId).inserted {
                        discovered.append(t)
                    }
                }
            }
        }

        if discovered.isEmpty {
            let fallbackQ = mood == .all ? (likes.randomElement()?.artist ?? "chill") : (mood.keywords.first ?? "chill")
            if let more = try? await searchTracks(fallbackQ) {
                discovered = more.filter { seen.insert($0.scId).inserted }
            }
        }

        // Prioritize mood-matching tracks
        if mood != .all {
            let matching = discovered.filter { matchesMood($0, mood: mood) }.shuffled()
            let others = discovered.filter { !matchesMood($0, mood: mood) }.shuffled()
            discovered = matching + Array(others.prefix(max(0, 24 - matching.count)))
        } else {
            discovered.shuffle()
        }

        if mode == .mix {
            let favPool = (moodLikes.isEmpty ? likes : moodLikes)
                .filter { !excludeIds.contains($0.scId) }
                .shuffled()
            var blended: [SCTrack] = []
            var dIdx = 0
            var fIdx = 0
            while blended.count < 32 && (dIdx < discovered.count || fIdx < favPool.count) {
                if dIdx < discovered.count { blended.append(discovered[dIdx]); dIdx += 1 }
                if dIdx < discovered.count { blended.append(discovered[dIdx]); dIdx += 1 }
                if fIdx < favPool.count { blended.append(favPool[fIdx]); fIdx += 1 }
            }
            return blended
        }

        return Array(discovered.prefix(32))
    }

    func generateTrackWave(seed: SCTrack, includeSeed: Bool, excludeIds: Set<String> = []) async -> [SCTrack] {
        var seen = excludeIds
        var out: [SCTrack] = []
        if includeSeed {
            out.append(seed)
        }
        seen.insert(seed.scId)

        if let rd = try? await apiRequest("https://api-v2.soundcloud.com/tracks/\(seed.scId)/related?limit=35", allowUnauthFallback: true) as? [String: Any],
           let col = rd["collection"] as? [[String: Any]] {
            var rel: [SCTrack] = []
            for dict in col {
                guard isPlayableWaveTrack(dict), let t = parseTrack(dict) else { continue }
                if seen.insert(t.scId).inserted {
                    rel.append(t)
                }
            }
            rel.shuffle()
            out.append(contentsOf: rel)
        }

        if out.count < 8 {
            let q = seed.genre.isEmpty ? seed.artist : "\(seed.artist) \(seed.genre)"
            if let more = try? await searchTracks(q) {
                for t in more.shuffled() where seen.insert(t.scId).inserted {
                    out.append(t)
                }
            }
        }
        return Array(out.prefix(36))
    }

    // MARK: - Synced Lyrics (LRCLIB Karaoke)

    func fetchLyrics(title rawTitle: String, artist rawArtist: String, durationSec: Double) async -> LyricsResult {
        func clean(_ s: String) -> String {
            var res = s
            let patterns = [
                "\\([^)]*(official|audio|video|lyric|remix|slowed|reverb|sped up|nightcore|feat\\.|ft\\.)[^)]*\\)",
                "\\[[^\\]]*(official|audio|video|lyric|free|prod\\.)[^\\]]*\\]"
            ]
            for p in patterns {
                if let rx = try? NSRegularExpression(pattern: p, options: .caseInsensitive) {
                    res = rx.stringByReplacingMatches(in: res, range: NSRange(res.startIndex..., in: res), withTemplate: "")
                }
            }
            return res.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var artist = clean(rawArtist)
        var title = clean(rawTitle)
        if let range = title.range(of: " - ") {
            let left = String(title[..<range.lowerBound]).trimmingCharacters(in: .whitespaces)
            let right = String(title[range.upperBound...]).trimmingCharacters(in: .whitespaces)
            if !left.isEmpty && !right.isEmpty {
                artist = left
                title = right
            }
        }

        guard !title.isEmpty else {
            return LyricsResult(found: false, synced: [], plain: "", trackName: title, artistName: artist)
        }

        var best: [String: Any]? = nil

        // 1. Direct exact lookup
        if !artist.isEmpty,
           let at = artist.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
           let tt = title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            var urlStr = "https://lrclib.net/api/get?artist_name=\(at)&track_name=\(tt)"
            if durationSec > 10 { urlStr += "&duration=\(Int(round(durationSec)))" }
            if let u = URL(string: urlStr) {
                var req = URLRequest(url: u)
                req.setValue("SoundBridge/2.0 (https://github.com/Sponak/soundbridge-sc)", forHTTPHeaderField: "User-Agent")
                if let (data, resp) = try? await URLSession.shared.data(for: req),
                   ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    best = obj
                }
            }
        }

        // 2. Fallback search
        if best == nil {
            let q = artist.isEmpty ? title : "\(artist) \(title)"
            if let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
               let u = URL(string: "https://lrclib.net/api/search?q=\(enc)") {
                var req = URLRequest(url: u)
                req.setValue("SoundBridge/2.0 (https://github.com/Sponak/soundbridge-sc)", forHTTPHeaderField: "User-Agent")
                if let (data, resp) = try? await URLSession.shared.data(for: req),
                   ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200,
                   let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                    best = arr.first { !(($0["syncedLyrics"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                        ?? arr.first { !(($0["plainLyrics"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                }
            }
        }

        guard let obj = best else {
            return LyricsResult(found: false, synced: [], plain: "", trackName: title, artistName: artist)
        }
        let syncedRaw = (obj["syncedLyrics"] as? String) ?? ""
        let plainRaw = (obj["plainLyrics"] as? String) ?? ""
        let lines = parseLrc(syncedRaw)
        return LyricsResult(
            found: !lines.isEmpty || !plainRaw.isEmpty,
            synced: lines,
            plain: plainRaw,
            trackName: (obj["trackName"] as? String) ?? title,
            artistName: (obj["artistName"] as? String) ?? artist
        )
    }

    private func parseLrc(_ text: String) -> [LyricLine] {
        guard let rx = try? NSRegularExpression(pattern: "\\[(\\d{1,2}):(\\d{2})(?:\\.(\\d{1,3}))?\\](.*)") else { return [] }
        var parsed: [(Double, String)] = []
        for raw in text.components(separatedBy: .newlines) {
            let ns = raw as NSString
            guard let m = rx.firstMatch(in: raw, range: NSRange(location: 0, length: ns.length)) else { continue }
            let minVal = Double(ns.substring(with: m.range(at: 1))) ?? 0
            let secVal = Double(ns.substring(with: m.range(at: 2))) ?? 0
            var fracVal = 0.0
            if m.range(at: 3).location != NSNotFound {
                let f = ns.substring(with: m.range(at: 3))
                fracVal = (Double(f) ?? 0) / pow(10.0, Double(f.count))
            }
            let txt = ns.substring(with: m.range(at: 4)).trimmingCharacters(in: .whitespaces)
            if !txt.isEmpty {
                parsed.append((minVal * 60.0 + secVal + fracVal, txt))
            }
        }
        parsed.sort { $0.0 < $1.0 }
        return parsed.enumerated().map { LyricLine(id: $0.offset, time: $0.element.0, text: $0.element.1) }
    }
}
