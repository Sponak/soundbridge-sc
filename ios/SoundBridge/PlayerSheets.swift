import SwiftUI
import UIKit
import WebKit

struct MiniPlayerBar: View {
    @ObservedObject var audio: AudioEngineManager
    @Binding var showNowPlaying: Bool
    @Binding var showEQ: Bool
    @Binding var showQueue: Bool

    var body: some View {
        if let track = audio.currentTrack {
            VStack(spacing: 0) {
                GeometryReader { geo in
                    let frac = audio.duration > 0 ? min(1, max(0, audio.position / audio.duration)) : 0
                    ZStack(alignment: .leading) {
                        Rectangle().fill(Color.white.opacity(0.12))
                        Rectangle().fill(audio.accentColor).frame(width: geo.size.width * frac)
                    }
                }
                .frame(height: 2.5)

                HStack(spacing: 11) {
                    ArtworkView(
                        url: track.artworkUrl,
                        scId: track.scId,
                        size: 42,
                        accent: audio.accentColor,
                        fallbackIcon: track.source == .local ? "music.note" : "cloud.fill"
                    )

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
                        let active = (audio.eqEnabled && audio.eqPreset != .flat) || audio.fxPreset != .none
                        Text(audio.fxPreset != .none ? "FX" : "EQ")
                            .font(.caption2.weight(.bold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 5)
                            .background(active ? audio.accentColor.opacity(0.22) : AppTheme.elev)
                            .foregroundColor(active ? audio.accentColor : .gray)
                            .cornerRadius(6)
                    }

                    Button {
                        audio.togglePlayPause()
                    } label: {
                        if audio.isLoadingTrack {
                            ProgressView().tint(audio.accentColor).frame(width: 34, height: 34)
                        } else {
                            Image(systemName: audio.isPlaying ? "pause.fill" : "play.fill")
                                .font(.system(size: 16, weight: .bold))
                                .foregroundColor(.white)
                                .frame(width: 34, height: 34)
                                .background(audio.accentColor)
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
                .background(AppTheme.card.opacity(0.97))
            }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(audio.accentColor.opacity(0.35), lineWidth: 1))
            .shadow(color: .black.opacity(0.45), radius: 14, y: 4)
            .padding(.horizontal, 10)
        }
    }
}

struct NowPlayingSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var offline = OfflineStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var dragPos: Double? = nil
    @State private var artDragX: CGFloat = 0
    @State private var showLyrics = false
    @State private var showLocalEQ = false
    @State private var showLocalQueue = false

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [audio.accentColor.opacity(0.24), AppTheme.bg, AppTheme.bg],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(spacing: 16) {
                        if let track = audio.currentTrack {
                            // Source badge
                            HStack(spacing: 6) {
                                if offline.isOffline(track.scId) {
                                    Label("Офлайн · без интернета", systemImage: "arrow.down.circle.fill")
                                        .font(.caption2.weight(.bold))
                                        .padding(.horizontal, 10).padding(.vertical, 4)
                                        .background(Color.green.opacity(0.18))
                                        .foregroundColor(.green)
                                        .cornerRadius(99)
                                } else if !audio.queueTitle.isEmpty {
                                    Text(audio.queueTitle)
                                        .font(.caption2.weight(.bold))
                                        .lineLimit(1)
                                        .padding(.horizontal, 10).padding(.vertical, 4)
                                        .background(audio.accentColor.opacity(0.18))
                                        .foregroundColor(.white)
                                        .cornerRadius(99)
                                }
                            }
                            .padding(.top, 4)

                            ZStack {
                                // Subtle side indicators when swiping cover
                                HStack {
                                    Image(systemName: "backward.end.fill")
                                        .font(.system(size: 26, weight: .bold))
                                        .foregroundColor(audio.accentColor)
                                        .opacity(artDragX > 25 ? min(1.0, Double((artDragX - 25) / 60.0)) : 0)
                                    Spacer()
                                    Image(systemName: "forward.end.fill")
                                        .font(.system(size: 26, weight: .bold))
                                        .foregroundColor(audio.accentColor)
                                        .opacity(artDragX < -25 ? min(1.0, Double((-artDragX - 25) / 60.0)) : 0)
                                }
                                .padding(.horizontal, 28)

                                ArtworkView(
                                    url: track.artworkUrl,
                                    scId: track.scId,
                                    size: 265,
                                    accent: audio.accentColor,
                                    fallbackIcon: "cloud.fill",
                                    cornerRadius: 20
                                )
                                .shadow(color: audio.accentColor.opacity(0.32), radius: 24, y: 8)
                                .offset(x: artDragX)
                                .rotationEffect(.degrees(Double(artDragX) / 28.0))
                                .opacity(max(0.45, 1.0 - Double(abs(artDragX)) / 260.0))
                                .simultaneousGesture(
                                    DragGesture(minimumDistance: 20, coordinateSpace: .local)
                                        .onChanged { val in
                                            if abs(val.translation.width) > abs(val.translation.height) * 1.35 {
                                                artDragX = max(-150, min(150, val.translation.width))
                                            }
                                        }
                                        .onEnded { val in
                                            let threshold: CGFloat = 72
                                            if abs(val.translation.width) > abs(val.translation.height) * 1.2 && val.translation.width < -threshold {
                                                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                                                withAnimation(.easeOut(duration: 0.14)) { artDragX = -220 }
                                                audio.nextTrack(manual: true)
                                                artDragX = 120
                                                withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) { artDragX = 0 }
                                            } else if abs(val.translation.width) > abs(val.translation.height) * 1.2 && val.translation.width > threshold {
                                                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                                                withAnimation(.easeOut(duration: 0.14)) { artDragX = 220 }
                                                audio.prevTrack()
                                                artDragX = -120
                                                withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) { artDragX = 0 }
                                            } else {
                                                withAnimation(.spring(response: 0.3, dampingFraction: 0.78)) { artDragX = 0 }
                                            }
                                        }
                                )
                            }
                            .frame(maxWidth: .infinity)

                            VStack(spacing: 5) {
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
                                .tint(audio.accentColor)

                                HStack {
                                    Text(formatDuration(dragPos ?? audio.position))
                                        .font(.caption.monospacedDigit())
                                        .foregroundColor(audio.accentColor)
                                    Spacer()
                                    if audio.playbackSpeed != 1.0 {
                                        Text(String(format: "%.2gx", audio.playbackSpeed))
                                            .font(.caption2.weight(.bold))
                                            .foregroundColor(audio.accentColor)
                                    }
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
                                        .foregroundColor(audio.shuffleEnabled ? audio.accentColor : .gray)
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
                                        .background(audio.accentColor)
                                        .clipShape(Circle())
                                        .shadow(color: audio.accentColor.opacity(0.45), radius: 14)
                                }

                                Button { audio.nextTrack(manual: true) } label: {
                                    Image(systemName: "forward.end.fill")
                                        .font(.system(size: 26))
                                        .foregroundColor(.white)
                                }

                                Button { audio.repeatMode.cycle() } label: {
                                    Image(systemName: audio.repeatMode == .one ? "repeat.1" : "repeat")
                                        .font(.system(size: 19, weight: .semibold))
                                        .foregroundColor(audio.repeatMode == .off ? .gray : audio.accentColor)
                                }
                            }

                            // 8-Button Pro Tool Grid (PC Parity)
                            let isLiked = audio.likedIds.contains(track.scId)
                            let isOff = offline.isOffline(track.scId)
                            let isDownloading = offline.downloadingIds.contains(track.scId)

                            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
                                NPToolButton(icon: "water.waves", label: "Волна", active: false, accent: audio.accentColor) {
                                    audio.startTrackWave(track)
                                }

                                NPToolButton(
                                    icon: isOff ? "checkmark.circle.fill" : (isDownloading ? "arrow.triangle.2.circlepath" : "arrow.down.circle"),
                                    label: isOff ? "Офлайн" : (isDownloading ? "Качаю" : "Офлайн"),
                                    active: isOff,
                                    accent: isOff ? .green : audio.accentColor
                                ) {
                                    if isOff {
                                        offline.removeTrack(scId: track.scId)
                                        audio.showToast("Удалено из офлайна")
                                    } else {
                                        audio.showToast("⬇ Скачиваю офлайн...")
                                        Task {
                                            let ok = await offline.downloadTrack(track)
                                            audio.showToast(ok ? "✅ Сохранено офлайн!" : "Не удалось скачать")
                                        }
                                    }
                                }

                                NPToolButton(
                                    icon: "slider.vertical.3",
                                    label: audio.fxPreset != .none ? audio.fxPreset.shortTitle : "EQ & FX",
                                    active: audio.eqEnabled || audio.fxPreset != .none,
                                    accent: audio.accentColor
                                ) {
                                    showLocalEQ = true
                                }

                                NPToolButton(icon: "quote.bubble", label: "Текст", active: false, accent: audio.accentColor) {
                                    showLyrics = true
                                }

                                NPToolButton(
                                    icon: isLiked ? "heart.fill" : "heart",
                                    label: isLiked ? "Лайк" : "Лайк",
                                    active: isLiked,
                                    accent: audio.accentColor
                                ) {
                                    Task { await audio.toggleLike(track) }
                                }

                                NPToolButton(
                                    icon: "moon.zzz",
                                    label: audio.sleepMinutesRemaining > 0 ? "\(audio.sleepMinutesRemaining)м" : "Сон",
                                    active: audio.sleepMinutesRemaining > 0,
                                    accent: audio.accentColor
                                ) {
                                    audio.cycleSleepTimer()
                                }

                                NPToolButton(icon: "list.bullet", label: "Очередь (\(audio.queue.count))", active: false, accent: audio.accentColor) {
                                    showLocalQueue = true
                                }

                                NPToolButton(icon: "link", label: "Ссылка", active: false, accent: audio.accentColor) {
                                    if !track.permalinkUrl.isEmpty {
                                        UIPasteboard.general.string = track.permalinkUrl
                                        audio.showToast("Ссылка скопирована 🔗")
                                    } else {
                                        audio.showToast("Локальный трек")
                                    }
                                }
                            }
                            .padding(.horizontal, 18)

                            if audio.outputTarget == .pcRemote {
                                Button {
                                    audio.outputTarget = .iphone
                                    audio.showToast("🎧 Вывод переключён на iPhone")
                                } label: {
                                    Label("Сейчас вывод на ПК — нажми, чтобы вернуть звук на iPhone", systemImage: "iphone")
                                        .font(.caption.weight(.bold))
                                        .padding(.horizontal, 14)
                                        .padding(.vertical, 9)
                                        .background(Color.orange.opacity(0.22))
                                        .foregroundColor(.orange)
                                        .cornerRadius(10)
                                }
                                .padding(.horizontal, 20)
                            }
                            Spacer(minLength: 16)
                        } else {
                            Text("Ничего не играет").foregroundColor(.gray).padding(.top, 80)
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .foregroundColor(audio.accentColor)
                }
            }
            .sheet(isPresented: $showLyrics) {
                LyricsSheet(audio: audio)
            }
            .sheet(isPresented: $showLocalEQ) {
                EqualizerSheet(audio: audio)
            }
            .sheet(isPresented: $showLocalQueue) {
                QueueSheet(audio: audio)
            }
        }
    }
}

private struct NPToolButton: View {
    let icon: String
    let label: String
    let active: Bool
    let accent: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 16, weight: .semibold))
                Text(label)
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .background(active ? accent.opacity(0.22) : AppTheme.card)
            .overlay(RoundedRectangle(cornerRadius: 11).stroke(active ? accent : AppTheme.border, lineWidth: 1))
            .foregroundColor(active ? .white : .white.opacity(0.88))
            .cornerRadius(11)
        }
    }
}

// MARK: - Equalizer & Audio FX Sheet

struct EqualizerSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @Environment(\.dismiss) private var dismiss
    @State private var tab = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Picker("Режим", selection: $tab) {
                        Text("🎚 10-полосный EQ").tag(0)
                        Text("🎛 Эффекты FX & Скорость").tag(1)
                    }
                    .pickerStyle(.segmented)

                    if tab == 0 {
                        HStack {
                            Toggle("Эквалайзер включён", isOn: Binding(
                                get: { audio.eqEnabled },
                                set: { audio.toggleEQEnabled($0) }
                            ))
                            .tint(audio.accentColor)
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
                                    .foregroundColor(audio.accentColor)
                                Spacer()
                                Text("Локальный FFT")
                                    .font(.caption2)
                                    .foregroundColor(.gray)
                            }
                            Text(audio.aiSummary)
                                .font(.caption)
                                .foregroundColor(.white)

                            HStack(spacing: 10) {
                                AIZoneMeter(label: "Саб", value: audio.aiZoneSub, accent: audio.accentColor)
                                AIZoneMeter(label: "Низ", value: audio.aiZoneLow, accent: audio.accentColor)
                                AIZoneMeter(label: "Вокал", value: audio.aiZoneMid, accent: audio.accentColor)
                                AIZoneMeter(label: "Верха", value: audio.aiZoneHigh, accent: audio.accentColor)
                            }
                        }
                        .padding(14)
                        .background(
                            LinearGradient(
                                colors: [audio.accentColor.opacity(0.18), AppTheme.btBlue.opacity(0.12)],
                                startPoint: .topLeading, endPoint: .bottomTrailing
                            )
                        )
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(audio.accentColor.opacity(0.45), lineWidth: 1))
                        .cornerRadius(12)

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
                                        .background(audio.eqEnabled && audio.eqPreset == preset ? audio.accentColor.opacity(0.24) : AppTheme.card)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 9)
                                                .stroke(audio.eqEnabled && audio.eqPreset == preset ? audio.accentColor : AppTheme.border, lineWidth: 1)
                                        )
                                        .foregroundColor(.white)
                                        .cornerRadius(9)
                                }
                            }
                        }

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
                                    .tint(audio.accentColor)

                                    Text(String(format: "%+.1f", audio.eqBands[idx]))
                                        .font(.caption2.monospacedDigit().weight(.bold))
                                        .foregroundColor(audio.accentColor)
                                        .frame(width: 40, alignment: .trailing)
                                }
                            }
                        }
                        .padding(14)
                        .background(AppTheme.card)
                        .cornerRadius(12)
                    } else {
                        // FX Presets Grid
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                            ForEach(FXPresetKey.allCases) { fx in
                                Button {
                                    audio.selectFXPreset(fx)
                                } label: {
                                    Text(fx.title)
                                        .font(.caption.weight(.bold))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 12)
                                        .background(audio.fxPreset == fx ? audio.accentColor.opacity(0.24) : AppTheme.card)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 10)
                                                .stroke(audio.fxPreset == fx ? audio.accentColor : AppTheme.border, lineWidth: 1)
                                        )
                                        .foregroundColor(.white)
                                        .cornerRadius(10)
                                }
                            }
                        }

                        // Manual Speed & Pitch sliders
                        VStack(spacing: 14) {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text("Скорость воспроизведения").font(.caption.weight(.bold))
                                    Spacer()
                                    Text(String(format: "%.2f×", audio.playbackSpeed))
                                        .font(.caption.monospacedDigit().weight(.bold))
                                        .foregroundColor(audio.accentColor)
                                }
                                Slider(
                                    value: Binding(
                                        get: { Double(audio.playbackSpeed) },
                                        set: { audio.setSpeed(Float($0)) }
                                    ),
                                    in: 0.5...2.0,
                                    step: 0.02
                                )
                                .tint(audio.accentColor)
                            }

                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text("Тональность (Pitch)").font(.caption.weight(.bold))
                                    Spacer()
                                    Text(String(format: "%+.0f центов", audio.pitchCents))
                                        .font(.caption.monospacedDigit().weight(.bold))
                                        .foregroundColor(audio.accentColor)
                                }
                                Slider(
                                    value: Binding(
                                        get: { Double(audio.pitchCents) },
                                        set: { audio.setPitch(Float($0)) }
                                    ),
                                    in: -600...600,
                                    step: 20
                                )
                                .tint(audio.accentColor)
                            }

                            Button("Сбросить FX и скорость") {
                                audio.selectFXPreset(.none)
                            }
                            .font(.caption.weight(.bold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(AppTheme.elev)
                            .foregroundColor(.white)
                            .cornerRadius(10)
                        }
                        .padding(14)
                        .background(AppTheme.card)
                        .cornerRadius(12)
                    }
                }
                .padding(16)
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("Эквалайзер & FX")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                        .foregroundColor(audio.accentColor)
                }
            }
        }
    }
}

private struct AIZoneMeter: View {
    let label: String
    let value: Double
    let accent: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption2).foregroundColor(.gray)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.1))
                    Capsule().fill(accent).frame(width: geo.size.width * min(1, max(0.06, value)))
                }
            }
            .frame(height: 5)
        }
    }
}

// MARK: - Karaoke Synced Lyrics Sheet (LRCLIB)

struct LyricsSheet: View {
    @ObservedObject var audio: AudioEngineManager
    @Environment(\.dismiss) private var dismiss
    @State private var loading = true
    @State private var result: LyricsResult? = nil

    private var activeLineId: Int? {
        guard let lines = result?.synced, !lines.isEmpty else { return nil }
        var cur: Int? = nil
        for line in lines {
            if audio.position >= line.time - 0.15 { cur = line.id }
            else { break }
        }
        return cur
    }

    var body: some View {
        NavigationStack {
            Group {
                if loading {
                    VStack(spacing: 12) {
                        ProgressView().tint(audio.accentColor)
                        Text("Ищу синхронизированный текст (LRCLIB)...").font(.caption).foregroundColor(.gray)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(AppTheme.bg)
                } else if let res = result, res.found {
                    if !res.synced.isEmpty {
                        ScrollViewReader { proxy in
                            ScrollView {
                                LazyVStack(alignment: .leading, spacing: 12) {
                                    ForEach(res.synced) { line in
                                        let isActive = (line.id == activeLineId)
                                        Text(line.text)
                                            .font(isActive ? .title3.weight(.heavy) : .body.weight(.medium))
                                            .foregroundColor(isActive ? .white : .gray)
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 6)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .background(isActive ? audio.accentColor.opacity(0.22) : Color.clear)
                                            .cornerRadius(10)
                                            .id(line.id)
                                            .onTapGesture {
                                                audio.seek(to: line.time)
                                            }
                                    }
                                }
                                .padding(16)
                            }
                            .background(AppTheme.bg)
                            .onChange(of: activeLineId) { newId in
                                if let id = newId {
                                    withAnimation(.easeInOut(duration: 0.25)) {
                                        proxy.scrollTo(id, anchor: .center)
                                    }
                                }
                            }
                        }
                    } else {
                        ScrollView {
                            Text(res.plain)
                                .font(.body)
                                .foregroundColor(.white.opacity(0.9))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(18)
                        }
                        .background(AppTheme.bg)
                    }
                } else {
                    VStack(spacing: 8) {
                        Text("🎤 Текст не найден").font(.headline).foregroundColor(.white)
                        Text("Попробуй для другого трека").font(.caption).foregroundColor(.gray)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(AppTheme.bg)
                }
            }
            .navigationTitle("Текст песни")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }.foregroundColor(audio.accentColor)
                }
            }
            .task(id: audio.currentTrack?.uid) {
                loading = true
                if let tr = audio.currentTrack {
                    result = await SoundCloudAPI.shared.fetchLyrics(
                        title: tr.title,
                        artist: tr.artist,
                        durationSec: audio.duration > 0 ? audio.duration : tr.durationSec
                    )
                }
                loading = false
            }
        }
    }
}

// MARK: - Local Stats (Mini-Wrapped) & Recent History Sheet

struct StatsAndHistorySheet: View {
    @ObservedObject var audio: AudioEngineManager
    @ObservedObject var stats = StatsStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var segment = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                Picker("Раздел", selection: $segment) {
                    Text("📊 Mini-Wrapped").tag(0)
                    Text("🕒 История (\(stats.data.recentHistory.count))").tag(1)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)

                if segment == 0 {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            HStack(spacing: 10) {
                                StatTile(title: "Время", value: "\(Int(stats.data.totalSeconds / 60)) мин", accent: audio.accentColor)
                                StatTile(title: "Прослушиваний", value: "\(stats.data.totalPlays)", accent: audio.accentColor)
                            }

                            let artists = stats.topArtists()
                            if !artists.isEmpty {
                                VStack(alignment: .leading, spacing: 8) {
                                    Text("🎤 Топ артистов").font(.headline)
                                    ForEach(Array(artists.enumerated()), id: \.offset) { idx, item in
                                        HStack {
                                            Text("\(idx + 1). \(item.artist)").font(.subheadline.weight(.semibold))
                                            Spacer()
                                            Text("\(item.count) ▶").font(.caption).foregroundColor(audio.accentColor)
                                        }
                                        .padding(10)
                                        .background(AppTheme.card)
                                        .cornerRadius(9)
                                    }
                                }
                            }

                            let topTr = stats.topTracks()
                            if !topTr.isEmpty {
                                VStack(alignment: .leading, spacing: 8) {
                                    Text("🔥 Топ треков").font(.headline)
                                    ForEach(Array(topTr.enumerated()), id: \.element.id) { idx, t in
                                        HStack(spacing: 10) {
                                            ArtworkView(url: t.artworkUrl, size: 40, accent: audio.accentColor)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text("\(idx + 1). \(t.title)").font(.subheadline.weight(.bold)).lineLimit(1)
                                                Text(t.artist).font(.caption).foregroundColor(.gray).lineLimit(1)
                                            }
                                            Spacer()
                                            Text("\(t.playCount)×").font(.caption.weight(.bold)).foregroundColor(audio.accentColor)
                                        }
                                        .padding(8)
                                        .background(AppTheme.card)
                                        .cornerRadius(9)
                                    }
                                }
                            }

                            Button("Сбросить статистику", role: .destructive) {
                                stats.resetAll()
                                audio.showToast("Статистика очищена")
                            }
                            .font(.caption.weight(.bold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(Color.red.opacity(0.15))
                            .cornerRadius(10)
                        }
                        .padding(16)
                    }
                } else {
                    if stats.data.recentHistory.isEmpty {
                        Spacer()
                        Text("История прослушиваний пуста").foregroundColor(.gray)
                        Spacer()
                    } else {
                        ScrollView {
                            LazyVStack(spacing: 8) {
                                ForEach(stats.data.recentHistory) { item in
                                    HStack(spacing: 10) {
                                        ArtworkView(url: item.track.artworkUrl, scId: item.track.scId, size: 44, accent: audio.accentColor)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(item.track.title).font(.subheadline.weight(.bold)).foregroundColor(.white).lineLimit(1)
                                            Text(item.track.artist).font(.caption).foregroundColor(.gray).lineLimit(1)
                                        }
                                        Spacer()
                                        Image(systemName: "play.circle.fill").foregroundColor(audio.accentColor)
                                    }
                                    .padding(10)
                                    .background(AppTheme.card)
                                    .cornerRadius(10)
                                    .onTapGesture {
                                        audio.addToQueue(item.track, playNow: true)
                                        dismiss()
                                    }
                                }
                            }
                            .padding(16)
                        }
                    }
                }
            }
            .background(AppTheme.bg.ignoresSafeArea())
            .navigationTitle("Статистика и История")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }.foregroundColor(audio.accentColor)
                }
            }
        }
    }
}

private struct StatTile: View {
    let title: String
    let value: String
    let accent: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundColor(.gray)
            Text(value).font(.title2.weight(.heavy)).foregroundColor(accent)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(AppTheme.card)
        .cornerRadius(12)
    }
}

// MARK: - Honest SoundCloud Track WebView Sheet (for DataDome-protected likes)

struct TrackWebViewSheet: View {
    let track: SCTrack
    var onClose: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            TrackWebViewWrapper(urlString: track.permalinkUrl)
                .navigationTitle("Нажми ♥ и закрой")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Готово") {
                            onClose()
                            dismiss()
                        }
                    }
                }
        }
        .onDisappear { onClose() }
    }
}

private struct TrackWebViewWrapper: UIViewRepresentable {
    let urlString: String

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        let wv = WKWebView(frame: .zero, configuration: cfg)
        if let u = URL(string: urlString) {
            wv.load(URLRequest(url: u))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

// MARK: - Queue Sheet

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
                        Text("Запусти Мою волну или умную перемешку любимых").font(.caption).foregroundColor(.gray)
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
                                    ArtworkView(url: track.artworkUrl, scId: track.scId, size: 42, accent: audio.accentColor, fallbackIcon: track.source == .local ? "music.note" : "cloud.fill")
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(isCur ? "▶ " : "\(idx + 1). ")\(track.title)")
                                            .font(.subheadline.weight(isCur ? .bold : .semibold))
                                            .foregroundColor(isCur ? audio.accentColor : .white)
                                            .lineLimit(1)
                                        Text("\(track.artist)\(isPl ? " · ✓ прослушан" : "")")
                                            .font(.caption)
                                            .foregroundColor(.gray)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                }
                                .id(idx)
                                .listRowBackground(isCur ? audio.accentColor.opacity(0.14) : AppTheme.card)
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
                        .foregroundColor(audio.accentColor)
                }
            }
        }
    }
}

// MARK: - Artwork View (Supports Offline Local Image + AsyncImage Fallback)

struct ArtworkView: View {
    let url: String?
    var scId: String = ""
    let size: CGFloat
    var accent: Color = AppTheme.scOrange
    var fallbackIcon: String = "cloud.fill"
    var cornerRadius: CGFloat = 8

    var body: some View {
        Group {
            if !scId.isEmpty,
               let localUrl = OfflineStore.shared.artworkURL(for: scId),
               let img = UIImage(contentsOfFile: localUrl.path) {
                Image(uiImage: img)
                    .resizable()
                    .scaledToFill()
            } else if let s = url, let u = URL(string: s) {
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
                .foregroundColor(accent.opacity(0.85))
        }
    }
}
