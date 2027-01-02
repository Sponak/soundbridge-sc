<div align="center">

<img src="assets/icon.png" alt="SoundBridge" width="88" height="88" />

# 🎧 SoundBridge

**Лёгкий open-source десктоп-клиент SoundCloud для Windows на Rust + Tauri v2.**

[English](README.md) · **Русский**

<br/>

[![Скачать для Windows](https://img.shields.io/badge/%E2%AC%87%EF%B8%8F%20%D0%A1%D0%BA%D0%B0%D1%87%D0%B0%D1%82%D1%8C%20SoundBridge-Windows%20x64%20(3.7%20%D0%9C%D0%91)-ff5500?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Setup.exe)
[![Portable EXE](https://img.shields.io/badge/Portable%20.exe-%D0%91%D0%B5%D0%B7%20%D1%83%D1%81%D1%82%D0%B0%D0%BD%D0%BE%D0%B2%D0%BA%D0%B8-3b82f6?style=for-the-badge)](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Portable.exe)

[![Latest Release](https://img.shields.io/github/v/release/Sponak/soundbridge-sc?style=for-the-badge&label=Release&labelColor=18181b&color=ff5500&logo=github)](https://github.com/Sponak/soundbridge-sc/releases/tag/windows-latest)
[![Total Downloads](https://img.shields.io/github/downloads/Sponak/soundbridge-sc/total?style=for-the-badge&label=Downloads&labelColor=18181b&color=22c55e&logo=github)](https://github.com/Sponak/soundbridge-sc/releases)
[![GitHub Stars](https://img.shields.io/github/stars/Sponak/soundbridge-sc?style=for-the-badge&label=Stars&labelColor=18181b&color=f59e0b&logo=github)](https://github.com/Sponak/soundbridge-sc/stargazers)
[![Rust + Tauri v2](https://img.shields.io/badge/Engine-Rust%20%2B%20Tauri%20v2-ea580c?style=for-the-badge&labelColor=18181b&logo=rust&logoColor=white)](#почему-soundbridge)
[![Zero Telemetry](https://img.shields.io/badge/Privacy-Zero%20Telemetry-16a34a?style=for-the-badge&labelColor=18181b)](#политика-подписи-кода-и-приватность)
[![Поддержать](https://img.shields.io/badge/Поддержать-DonationAlerts-a855f7?style=for-the-badge&labelColor=18181b)](https://www.donationalerts.com/r/soundbridge)

> **Создатель:** **Krigan** ([@Sponak](https://github.com/Sponak)) · **Лицензия:** [MIT](LICENSE) · **Другой проект:** [НОВ (`hobsec.top`)](https://hobsec.top)

<br/>

<img src="docs/screenshots/main-wave.png" alt="Интерфейс SoundBridge и настройки Моей волны при наведении" width="900" />
<br/><br/>
<img src="docs/screenshots/eq-fx.png" alt="10-полосный рисуемый эквалайзер, Авто ИИ и эффекты FX" width="900" />

</div>

---

## ⬇️ Как скачать и установить (Windows x64)

1. **Скачай** последнюю сборку из **[Releases → `windows-latest`](https://github.com/Sponak/soundbridge-sc/releases/tag/windows-latest)**:
   - **[SoundBridge-Setup.exe](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Setup.exe)** (~3.7 МБ, рекомендуется) — быстрый установщик (ярлыки, автообновление в 1 клик, Node.js не нужен).
   - **[SoundBridge-Portable.exe](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SoundBridge-Portable.exe)** (~12 МБ) — портативный `.exe` без установки.
2. **Запусти файл.**
   > **Подсказка (Windows SmartScreen):** так как это бесплатная open-source сборка без платного сертификата, Windows может показать *«Система Windows защитила ваш компьютер»* — нажми **Подробнее → Выполнить в любом случае** (все сборки компилируются открыто в GitHub Actions, хэши лежат в [`SHA256SUMS.txt`](https://github.com/Sponak/soundbridge-sc/releases/download/windows-latest/SHA256SUMS.txt)).
3. **Войди в SoundCloud и слушай!** Язык интерфейса (**Русский / English**) определяется автоматически и меняется в **⚙️ Настройки → Язык**.

---

## ⚡ Почему SoundBridge?

| Параметр | Вкладка браузера | Electron-клиент | **SoundBridge (Rust + Tauri v2)** |
| :--- | :---: | :---: | :---: |
| Вес установщика | — | ~120 МБ | **~3.7 МБ (в 30× легче)** |
| Потребление ОЗУ | ~700–1000 МБ | ~450–600 МБ | **~5–12 МБ ядро Rust** (+ системный WebView2) |
| Офлайн без VPN | ❌ | Редко | **✅ Скачивание треков и целых плейлистов** |
| Умная / Вайб-перемешка | ❌ | ❌ | **✅ 3-слойный Vibe Flow + без повторов** |
| Мини-виджет поверх игр | ❌ | Редко | **✅ Без тени, прозрачность 40–100%, визуализатор** |
| Пульт с телефона + Bluetooth | ❌ | ❌ | **✅ Wi-Fi QR пульт + A2DP приёмник звука** |

---

## ✨ Все возможности

- **🌊 Бесконечные «Моя волна» и «Волна по треку»** — свежая волна при каждом запуске, быстрые настройки при наведении на кнопку, автоподгрузка треков и предзагрузка следующих 2 треков в ОЗУ для мгновенного переключения.
- **✨ 3-слойная Вайб-перемешка + Умная перемешка без повторов** — честный Fisher-Yates по всему плейлисту (и «Только новые»), плюс режим продолжения вайба по тегам, реальному FFT-спектру и связям SoundCloud.
- **📥 Офлайн-режим (без интернета и VPN)** — кнопка `⬇` на каждом треке, «⬇ Скачать всё» в любой подборке и выбор своей папки хранения.
- **🎚 10-полосный EQ + Авто ИИ + Эффекты FX и экспорт WAV** — рисование своей кривой EQ, сохранение пресетов, скорость `0.5×–2.0×` + Pitch, **Slowed + Reverb**, **Nightcore**, **8D Аудио**, **Underwater**, **Зал**, **Радио Lo-Fi** и экспорт трека с применёнными эффектами в файл.
- **🎤 Синхронизированные тексты песен (Караоке)** — автоматический поиск через открытый LRCLIB, подсветка текущей строки и перемотка по клику.
- **🎨 Полная RGB-палитра + Автоцвет под обложку + Стекло Windows 11 (Mica)** — настраивай любой акцент или включи автоподстройку под обложку текущего трека.
- **📌 Мини-виджет поверх окон** — без тени, с живым визуализатором, перемоткой, лайком, прозрачностью 40–100% и кликом по треку для открытия окна.
- **🎮 Discord Rich Presence & 📻 Last.fm** — опционально в настройках, 0% нагрузки в выключенном состоянии.
- **📊 Локальная статистика (Wrapped) & 🕒 История** — топ артистов, топ треков, время прослушивания и история (до 80 треков для экономии ОЗУ) — 100% локально.
- **📲 Мобильный PWA-плеер, Пульт (QR) & 🔵 Bluetooth A2DP-приёмник** — слушай музыку прямо в наушниках телефона (iPhone / Android через Wi-Fi или Tailscale, режим «На экран Домой»), управляй ПК или выводи звук с телефона в наушники ПК.

---

## 📱 Слушать на телефоне (iPhone & Android)

- **iPhone автономно (без ПК):** нативный **[SoundBridge.ipa](https://github.com/Sponak/soundbridge-sc/releases/tag/ios-latest)** — проверенная пошаговая инструкция установки и автообновления по Wi-Fi через **AltStore Classic** (плюс `iloader` / TrollStore): **[📖 Инструкция для iPhone](docs/IOS_INSTALL.md)**
  - **Источник AltStore / SideStore (обновления как в App Store):** `https://raw.githubusercontent.com/Sponak/soundbridge-sc/main/sidestore-source.json`
- **Android автономно (без ПК):** скачай и установи **[SoundBridge-Android.apk](https://github.com/Sponak/soundbridge-sc/releases/tag/android-latest)** (собирается автоматически в GitHub Actions на Rust + Tauri v2).
- **iPhone и Android (PWA через ПК / Tailscale):** открой **📲 Пульт (QR)** в SoundBridge на ПК → вкладка **«📱 Слушать на телефоне»** → отсканируй QR-код. В Safari нажми **Поделиться → На экран Домой**, в Chrome — **Установить приложение**. Вне дома работает через бесплатный **Tailscale**.

---

## 💜 Поддержать разработку

SoundBridge полностью бесплатен, без рекламы и без телеметрии:
- ⭐ Поставь **звезду на GitHub** — это помогает развитию проекта и получению бесплатной цифровой подписи SignPath!
- 💜 **[Поддержать автора на DonationAlerts](https://www.donationalerts.com/r/soundbridge)**

---

## 🔐 Политика подписи кода и приватность

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Все релизы собираются прозрачно на серверах GitHub Actions (`windows-latest`) напрямую из исходного кода ([build-windows-exe.yml](.github/workflows/build-windows-exe.yml)).
- Контрольные суммы публикуются в `SHA256SUMS.txt` каждого релиза.
- Политика безопасности: [SECURITY.md](SECURITY.md).
- **Приватность:** никакой телеметрии — токены, офлайн-треки, история и статистика хранятся только локально (`%APPDATA%\com.krigan.soundbridge\data`).

---

## 🛠️ Сборка из исходников

Нужны **Rust (stable)** и **Node.js 20+**:

```bash
git clone https://github.com/Sponak/soundbridge-sc.git
cd soundbridge-sc
npm install
npm run build:win
```
