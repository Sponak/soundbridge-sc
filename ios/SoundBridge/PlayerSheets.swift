import SwiftUI

struct MiniPlayerBar: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showNowPlaying: Bool
    @Binding var showEQ: Bool
    @Binding var showQueue: Bool

    var body: some View {
        if let track = audio.currentTrack {
            VStack(spacing: 0) {
                // Thin orange SoundCloud progress line
                GeometryReader { geo in
                    let frac = audio.duration > 0 ? min(1, max(0, audio.position / audio.duration)) : 0
                    ZStack(alignment: .leading) {
                        Rectangle().fill(Color.white.opacity(0.12))
                        Rectangle().fill(AppTheme.scOrange).frame(width: geo.size.width * frac)
                    }
                }
                .frame(height: 2.5)

                HStack(spacing: 11) {
                    ArtworkView(url: track.artworkUrl, size: 42, fallbackIcon: track.source == .local ? "music.note" : "cloud.fill")

                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title)
                            .font(.subheadline.weight(.bold))
                            .foregroundColor(.white)
                            .lineLimit(1)
                        Text(audio.outputTarget == .pcRemote ? "🖥 ПК · \(track.artist)" : track.artist)
                            .font(.caption)
                            .foregroundColor(.gray)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { showNowPlaying = true }

                    Button { showEQ = true } label: {
                        Text("EQ")
                            .font(.caption2.weight(.bold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 5)
                            .background(audio.eqEnabled && audio.eqPreset != .flat ? AppTheme.scOrange.opacity(0.22) : AppTheme.elev)
                            .foregroundColor(audio.eqEnabled && audio.eqPreset != .flat ? AppTheme.scOrange : .gray)
                            .cornerRadius(6)
                    }

                    Button {
                        audio.togglePlayPause()
                    } label: {
                        if audio.isLoadingTrack {
                            ProgressView().tint(AppTheme.scOrange).frame(width: 34, height: 34)
                        } else {
                            Image(systemName: audio.isPlaying ? "pause.fill" : "play.fill")
                                .font(.system(size: 16, weight: .bold))
                                .foregroundColor(.white)
                                .frame(width: 34, height: 34)
                                .background(AppTheme.scOrange)
                                .clipShape(Circle())
                        }
                    }

                    Button { audio.nextTrack(manual: true) } label: {
                        Image(systemName: "forward.end.fill")
                            .font(.system(size: 15))
                            .foregroundColor(.white)
                            .frame(width: 30, height: 30)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(AppTheme.card)
            }
            .overlay(Rectangle().frame(height: 1).foregroundColor(AppTheme.border), alignment: .top)
        }
    }
}

struct NowPlayingSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showEQ: Bool
    @Binding var showQueue: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var dragPos: Double? = nil

    var body: some View {
        NavigationStack {
            ZStack {
                AppTheme.bg.ignoresSafeArea()
                VStack(spacing: 18) {
                    if let track = audio.currentTrack {
                        Spacer(minLength: 4)

                        ArtworkView(url: track.artworkUrl, size: 270, fallbackIcon: "cloud.fill", cornerRadius: 18)
                            .shadow(color: .black.opacity(0.55), radius: 22, y: 10)

                        VStack(spacing: 6) {
                            Text(track.title)
                                .font(.title3.weight(.bold))
                                .foregroundColor(.white)
                                .lineLimit(2)
                                .multilineTextAlignment(.center)
                            Text(track.artist)
                                .font(.subheadline)
                                .foregroundColor(.gray)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 20)

                        // Scrubber
                        VStack(spacing: 4) {
                            Slider(
                                value: Binding(
                                    get: { dragPos ?? audio.position },
                                    set: { dragPos = $0 }
                                ),
                                in: 0...max(1, audio.duration),
                                onEditingChanged: { editing in
                                    if !editing, let target = dragPos {
                                        audio.seek(to: target)
                                        dragPos = nil
                                    }
                                }
                            )
                            .tint(AppTheme.scOrange)

                            HStack {
                                Text(formatDuration(dragPos ?? audio.position))
                                    .font(.caption.monospacedDigit())
                                    .foregroundColor(AppTheme.scOrange)
                                Spacer()
                                Text(formatDuration(audio.duration))
                                    .font(.caption.monospacedDigit())
                                    .foregroundColor(.gray)
                            }
                        }
                        .padding(.horizontal, 24)

                        // Main Transport Controls
                        HStack(spacing: 24) {
                            Button { audio.toggleShuffle() } label: {
                                Image(systemName: "shuffle")
                                    .font(.system(size: 19, weight: .semibold))
                                    .foregroundColor(audio.shuffleEnabled ? AppTheme.scOrange : .gray)
                            }

                            Button { audio.prevTrack() } label: {
                                Image(systemName: "backward.end.fill")
                                    .font(.system(size: 26))
                                    .foregroundColor(.white)
                            }

                            Button { audio.togglePlayPause() } label: {
                                Image(systemName: audio.isPlaying ? "pause.fill" : "play.fill")
                                    .font(.system(size: 28, weight: .bold))
                                    .foregroundColor(.white)
                                    .frame(width: 68, height: 68)
                                    .background(AppTheme.scOrange)
                                    .clipShape(Circle())
                                    .shadow(color: AppTheme.scOrange.opacity(0.45), radius: 14)
                            }

                            Button { audio.nextTrack(manual: true) } label: {
                                Image(systemName: "forward.end.fill")
                                    .font(.system(size: 26))
                                    .foregroundColor(.white)
                            }

                            Button { audio.repeatMode.cycle() } label: {
                                Image(systemName: audio.repeatMode == .one ? "repeat.1" : "repeat")
                                    .font(.system(size: 19, weight: .semibold))
                                    .foregroundColor(audio.repeatMode == .off ? .gray : AppTheme.scOrange)
                            }
                        }

                        // Action Strip: Like / EQ / Output / Queue
                        HStack(spacing: 12) {
                            if track.source == .soundcloud {
                                let isLiked = audio.likedIds.contains(track.scId)
                                Button {
                                    Task { await audio.toggleLike(track) }
                                } label: {
                                    Label(isLiked ? "В любимых" : "Лайк", systemImage: isLiked ? "heart.fill" : "heart")
                                        .font(.caption.weight(.semibold))
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 8)
                                        .background(isLiked ? AppTheme.scOrange.opacity(0.2) : AppTheme.card)
                                        .foregroundColor(isLiked ? AppTheme.scOrange : .white)
                                        .cornerRadius(10)
                                }
                            }

                            Button { showEQ = true } label: {
                                Label("EQ · \(audio.eqPreset.shortTitle)", systemImage: "slider.vertical.3")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(audio.eqEnabled && audio.eqPreset != .flat ? AppTheme.scOrange.opacity(0.2) : AppTheme.card)
                                    .foregroundColor(.white)
                                    .cornerRadius(10)
                            }

                            Button { showQueue = true } label: {
                                Label("\(audio.queue.count)", systemImage: "list.bullet")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(AppTheme.card)
                                    .foregroundColor(.white)
                                    .cornerRadius(10)
                            }
                        }
                        .padding(.top, 4)

                        // Output Target Picker (iPhone vs PC)
                        Picker("Вывод звука", selection: $audio.outputTarget) {
                            Text("🎧 На iPhone").tag(OutputTarget.iphone)
                            Text("🖥 В наушники ПК").tag(OutputTarget.pcRemote)
                        }
                        .pickerStyle(.segmented)
                        .padding(.horizontal, 24)

                        Spacer()
                    } else {
                        Text("Ничего не играет").foregroundColor(.gray)
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .foregroundColor(AppTheme.scOrange)
                }
            }
        }
    }
}

struct EqualizerSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    // Toggle & Reset
                    HStack {
                        Toggle("Эквалайзер включён", isOn: Binding(
                            get: { audio.eqEnabled },
                            set: { audio.toggleEQEnabled($0) }
                        ))
                        .tint(AppTheme.scOrange)
                        .font(.subheadline.weight(.bold))

                        Button("Сброс") { audio.resetEQ() }
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(AppTheme.elev)
                            .cornerRadius(8)
                    }
                    .padding(14)
                    .background(AppTheme.card)
                    .cornerRadius(12)

                    // Local Auto-AI Status Card
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("✨ Авто ИИ — адаптивный звук")
                                .font(.caption.weight(.heavy))
                                .foregroundColor(AppTheme.scOrange)
                            Spacer()
                            Text("Локальный FFT")
                                .font(.caption2)
                                .foregroundColor(.gray)
                        }
                        Text(audio.aiSummary)
                            .font(.caption)
                            .foregroundColor(.white)

                        HStack(spacing: 10) {
                            AIZoneMeter(label: "Саб", value: audio.aiZoneSub)
                            AIZoneMeter(label: "Низ", value: audio.aiZoneLow)
                            AIZoneMeter(label: "Вокал", value: audio.aiZoneMid)
                            AIZoneMeter(label: "Верха", value: audio.aiZoneHigh)
                        }
                    }
                    .padding(14)
                    .background(
                        LinearGradient(
                            colors: [AppTheme.scOrange.opacity(0.18), AppTheme.btBlue.opacity(0.12)],
                            startPoint: .topLeading, endPoint: .bottomTrailing
                        )
                    )
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(AppTheme.scOrange.opacity(0.45), lineWidth: 1))
                    .cornerRadius(12)

                    // Presets Grid
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                        ForEach(EQPresetKey.allCases) { preset in
                            Button {
                                audio.selectEQPreset(preset)
                            } label: {
                                Text(preset.title)
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 10)
                                    .background(audio.eqPreset == preset ? AppTheme.scOrange.opacity(0.24) : AppTheme.card)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 9)
                                            .stroke(audio.eqPreset == preset ? AppTheme.scOrange : AppTheme.border, lineWidth: 1)
                                    )
                                    .foregroundColor(.white)
                                    .cornerRadius(9)
                            }
                        }
                    }

                    // 10-Band Sliders (clean horizontal rows so all 10 fit comfortably on any iPhone screen!)
                    VStack(spacing: 10) {
                        ForEach(0..<10, id: \.self) { idx in
                            HStack(spacing: 10) {
                                Text(AudioEngineManager.eqLabels[idx])
                                    .font(.caption2.monospaced().weight(.bold))
                                    .foregroundColor(.gray)
                                    .frame(width: 34, alignment: .leading)

                                Slider(
                                    value: Binding(
                                        get: { Double(audio.eqBands[idx]) },
                                        set: { audio.setEQBand(idx, gain: Float($0)) }
                                    ),
                                    in: -12...12,
                                    step: 0.5
                                )
                                .tint(AppTheme.scOrange)

                                Text(String(format: "%+.1f", audio.eqBands[idx]))
                                    .font(.caption2.monospacedDigit().weight(.bold))
                                    .foregroundColor(AppTheme.scOrange)
                                    .frame(width: 40, alignment: .trailing)
                            }
                        }
                    }
                    .padding(14)
                    .background(AppTheme.card)
                    .cornerRadius(12)
                }
                .padding(16)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("Эквалайзер & Авто ИИ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .foregroundColor(AppTheme.scOrange)
                }
            }
        }
    }
}

private struct AIZoneMeter: View {
    let label: String
    let value: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption2).foregroundColor(.gray)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.1))
                    Capsule().fill(AppTheme.scOrange).frame(width: geo.size.width * min(1, max(0.06, value)))
                }
            }
            .frame(height: 5)
        }
    }
}

struct QueueSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var shuffleStore = SmartShuffleStore.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if audio.queue.isEmpty {
                    VStack(spacing: 8) {
                        Text("Очередь пуста").font(.headline).foregroundColor(.gray)
                        Text("Включи любой трек или умную перемешку любимых").font(.caption).foregroundColor(.gray)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(AppTheme.bg)
                } else {
                    ScrollViewReader { proxy in
                        List {
                            ForEach(Array(audio.queue.enumerated()), id: \.element.uid) { idx, track in
                                let isCur = (idx == audio.currentIndex)
                                let isPl = shuffleStore.isPlayed(track)
                                HStack(spacing: 10) {
                                    ArtworkView(url: track.artworkUrl, size: 42, fallbackIcon: track.source == .local ? "music.note" : "cloud.fill")
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(isCur ? "▶ " : "\(idx + 1). ")\(track.title)")
                                            .font(.subheadline.weight(isCur ? .bold : .semibold))
                                            .foregroundColor(isCur ? AppTheme.scOrange : .white)
                                            .lineLimit(1)
                                        Text("\(track.artist)\(isPl ? " · ✓ прослушан" : "")")
                                            .font(.caption)
                                            .foregroundColor(.gray)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                }
                                .id(idx)
                                .listRowBackground(isCur ? AppTheme.scOrange.opacity(0.14) : AppTheme.card)
                                .contentShape(Rectangle())
                                .onTapGesture { audio.playIndex(idx) }
                            }
                            .onDelete { offsets in
                                for idx in offsets.sorted(by: >) { audio.removeTrack(at: idx) }
                            }
                        }
                        .scrollContentBackground(.hidden)
                        .background(AppTheme.bg)
                        .onAppear {
                            if audio.currentIndex >= 0 {
                                proxy.scrollTo(audio.currentIndex, anchor: .center)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Очередь (\(audio.queue.count))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if !audio.queue.isEmpty {
                        Button("Очистить", role: .destructive) { audio.clearQueue() }
                            .foregroundColor(.red)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .foregroundColor(AppTheme.scOrange)
                }
            }
        }
    }
}

struct ArtworkView: View {
    let url: String?
    let size: CGFloat
    var fallbackIcon: String = "cloud.fill"
    var cornerRadius: CGFloat = 8

    var body: some View {
        Group {
            if let s = url, let u = URL(string: s) {
                AsyncImage(url: u) { phase in
                    switch phase {
                    case .success(let img):
                        img.resizable().scaledToFill()
                    default:
                        placeholder
                    }
                }
            } else {
                placeholder
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
    }

    private var placeholder: some View {
        ZStack {
            AppTheme.elev
            Image(systemName: fallbackIcon)
                .font(.system(size: size * 0.36))
                .foregroundColor(AppTheme.scOrange.opacity(0.8))
        }
    }
}
