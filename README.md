<div align="center">

<img src="assets/icon.png" alt="SoundBridge" width="88" height="88" />

# 🎧 SoundBridge

**Lightweight, open-source SoundCloud desktop client for Windows — built with Rust & Tauri v2.**

**English** · [Русский](README.ru.md)

<br/>

[![Download for Windows](https://img.shields.io/badge/%E2%AC%87%EF%B8%8F%20Download%20SoundBridge-Windows%20x64%20(3.7%20MB)-ff5500?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Setup.exe)
[![Portable EXE](https://img.shields.io/badge/Portable%20.exe-No%20Install-3b82f6?style=for-the-badge)](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Portable.exe)

[![Latest Release](https://img.shields.io/github/v/release/Sponak/soundbridge-sc?style=for-the-badge&label=Release&labelColor=18181b&color=ff5500&logo=github)](https://github.com/Sponak/soundbridge-sc/releases/tag/windows-latest)
[![Total Downloads](https://img.shields.io/github/downloads/Sponak/soundbridge-sc/total?style=for-the-badge&label=Downloads&labelColor=18181b&color=22c55e&logo=github)](https://github.com/Sponak/soundbridge-sc/releases)
[![GitHub Stars](https://img.shields.io/github/stars/Sponak/soundbridge-sc?style=for-the-badge&label=Stars&labelColor=18181b&color=f59e0b&logo=github)](https://github.com/Sponak/soundbridge-sc/stargazers)
[![Rust + Tauri v2](https://img.shields.io/badge/Engine-Rust%20%2B%20Tauri%20v2-ea580c?style=for-the-badge&labelColor=18181b&logo=rust&logoColor=white)](#why-soundbridge)
[![Zero Telemetry](https://img.shields.io/badge/Privacy-Zero%20Telemetry-16a34a?style=for-the-badge&labelColor=18181b)](#code-signing-policy--privacy)
[![Support](https://img.shields.io/badge/Support-DonationAlerts-a855f7?style=for-the-badge&labelColor=18181b)](https://www.donationalerts.com/r/soundbridge)

> **Created by:** **Krigan** ([@Sponak](https://github.com/Sponak)) · **License:** [MIT](LICENSE) · **Other projects:** [HOB (`hobsec.top`)](https://hobsec.top)

<br/>

<img src="docs/screenshots/en-main-wave.png" alt="SoundBridge Desktop UI with My Wave Hover Settings" width="900" />
<br/><br/>
<img src="docs/screenshots/en-eq-fx.png" alt="SoundBridge 10-Band Drawable EQ, Auto-AI & Live Audio FX" width="900" />

</div>

---

## ⬇️ How to Download & Install (Windows x64)

1. **Download** the latest build from **[Releases → `windows-latest`](https://github.com/Sponak/soundbridge-sc/releases/tag/windows-latest)**:

| Package | Size | Description |
| :--- | :--- | :--- |
| **[SoundBridge-Setup.exe](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Setup.exe)** *(Recommended)* | **~3.7 MB** | Fast NSIS installer (Start Menu & Desktop shortcuts, built-in 1-click updater) |
| **[SoundBridge-Portable.exe](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Portable.exe)** | **~12 MB** | Single standalone Rust binary — run anywhere without installation |

2. **Run the `.exe` file.**
   > **Note (Windows SmartScreen):** Because this is a free open-source release currently awaiting a SignPath code-signing certificate, Windows may show *"Windows protected your PC"*. Click **More info → Run anyway** (all builds are compiled transparently on GitHub Actions; you can verify hashes in [`SHA256SUMS.txt`](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SHA256SUMS.txt)).
3. **Sign in & listen!** SoundBridge automatically launches in **English** or **Russian** matching your Windows language (you can switch anytime in **⚙️ Settings → Language**).

---

## ⚡ Why SoundBridge?

| Metric | Browser Tab (Chrome/Edge) | Electron Client | **SoundBridge (Rust + Tauri v2)** |
| :--- | :---: | :---: | :---: |
| Installer size | — | ~120 MB | **~3.7 MB (30× smaller)** |
| Core backend RAM | ~700–1,000 MB | ~450–600 MB | **~5–12 MB Rust core** (+ system WebView2) |
| Offline playback (no VPN) | ❌ | Rare | **✅ 1-click track & full playlist caching** |
| True no-repeat & Vibe Shuffle | ❌ | ❌ | **✅ 3-layer Vibe Flow + Fisher-Yates** |
| Always-on-top game widget | ❌ | Rare | **✅ Shadowless transparent overlay (40–100%)** |
| Phone remote + Bluetooth A2DP | ❌ | ❌ | **✅ Built-in Wi-Fi QR remote + BT receiver** |

---

## ✨ Features

- **🌊 Infinite "My Wave" & "Track Wave"** — Endless personalized discovery stations with hover mood/mode controls, automatic background extension, and instant 2-track RAM prefetching.
- **✨ 3-Layer Vibe Flow Shuffle & Smart No-Repeat Shuffle** — Fisher-Yates shuffle across entire playlists (never repeating played tracks), plus an optional Vibe Flow mode that continues the energy and mood of the playing song using metadata/tags, real-time FFT audio fingerprinting, and SoundCloud relations.
- **📥 Offline Mode (No Internet / No VPN)** — Cache individual tracks or entire collections (`Download All`) with custom offline folder selection and direct local streaming.
- **🎚 10-Band Web Audio EQ + Local Auto-AI + Audio FX** — Draw your own EQ curve, save custom presets, use adaptive local FFT Auto-AI, or apply live **Speed/Pitch (`0.5×–2.0×`)**, **Slowed + Reverb**, **Nightcore**, **8D Audio**, **Underwater**, **Concert Hall**, and **Lo-Fi Radio** effects — plus **export any track with baked-in FX to WAV**!
- **🎤 Synced Lyrics / Karaoke** — Real-time synced lyrics via open LRCLIB with click-to-seek lines.
- **🎨 Full RGB Accent + Adaptive Artwork Theme + Windows 11 Mica Glass** — Pick any RGB accent color (synced to main window, widget, and phone remote), auto-match colors to the current album cover, or enable Windows 11 Mica glass backdrop.
- **📌 Shadowless Floating Mini-Widget** — Live visualizer, interactive scrubber, play/pause/skip, like, volume, opacity slider (40–100%), always-on-top toggle, and click-track-to-focus.
- **🎮 Discord Rich Presence & 📻 Last.fm Scrobbling** — Optional, zero-overhead when disabled.
- **📊 Local Listening Stats (Mini-Wrapped) & 🕒 History** — Top artists, top tracks, total listening time, and RAM-capped recent history — 100% local on your PC.
- **📲 Mobile PWA Player, Wi-Fi/Tailscale Remote & 🔵 Bluetooth A2DP Receiver** — Listen directly on your phone (iPhone / Android via Wi-Fi or Tailscale with Home Screen PWA support), control PC playback via QR, upload local audio files, or route phone audio into PC headphones.

---

## 📱 Listen on Phone (iPhone & Android)

- **iPhone Standalone (No PC after setup):** Native **[SoundBridge.ipa](https://github.com/Sponak/soundbridge-sc/releases/tag/ios-latest)** — tested step-by-step Wi-Fi auto-refresh guide for **AltStore Classic** (plus `iloader` / TrollStore): **[📖 iPhone Install Guide](docs/IOS_INSTALL.md)**
  - **AltStore / SideStore Source URL:** `https://raw.githubusercontent.com/Sponak/soundbridge-sc/main/sidestore-source.json`
- **Android Standalone (No PC):** Download **[SoundBridge-Android.apk](https://github.com/Sponak/soundbridge-sc/releases/tag/android-latest)** (built automatically via GitHub Actions on Rust + Tauri v2).
- **iPhone & Android (PWA via PC / Tailscale):** Open **📲 Remote (QR)** in SoundBridge → **Listen on Phone** → scan the QR code. Add to Home Screen in Safari or install in Chrome; works away from home via free **Tailscale**.

---

## 💜 Support the Project

SoundBridge is 100% free and open-source with zero ads and zero telemetry. If you enjoy using it:
- ⭐ **Star this repository** on GitHub (helps us qualify for free open-source code signing!)
- 💜 **[Support the author on DonationAlerts](https://www.donationalerts.com/r/soundbridge)**

---

## 🔐 Code Signing Policy & Privacy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- All official binaries are built transparently on GitHub-hosted runners (`windows-latest`) directly from this public repository ([build-windows-exe.yml](.github/workflows/build-windows-exe.yml)).
- SHA-256 verification checksums are published in `SHA256SUMS.txt` on every release.
- Security policy and roles: [SECURITY.md](SECURITY.md).
- **Privacy:** SoundBridge collects **zero telemetry**. Your SoundCloud session, offline tracks, listening stats, and settings stay strictly local on your machine (`%APPDATA%\com.krigan.soundbridge\data`).

---

## 🛠️ Build from Source

Requires **Rust (stable)** and **Node.js 20+** (for Tauri CLI):

```bash
git clone https://github.com/Sponak/soundbridge-sc.git
cd soundbridge-sc
npm install
npm run build:win
```
