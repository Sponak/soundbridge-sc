# 🎧 SoundBridge v2 — SoundCloud Desktop Mod (Rust + Tauri v2)

> **Создатель / Автор:** **Krigan** ([Sponak](https://github.com/Sponak))  
> **Лицензия:** [MIT](LICENSE) · **Поддержать проект:** [💜 DonationAlerts](https://www.donationalerts.com/r/soundbridge)

Лёгкий тёмный десктоп-клиент (мод) для **SoundCloud** на Windows, переписанный на **Rust + Tauri v2** (без Electron, без встроенного Chromium и без Node.js!): офлайн-режим, мини-виджет поверх всех окон, умная перемешка без повторов, 10-полосный эквалайзер со встроенным локальным Авто-ИИ, пульт с телефона по Wi-Fi и Bluetooth-приёмник звука с телефона в наушники ПК.

---

## ⬇️ Скачать для Windows (установка в 2 клика)

Перейди в **[Releases → SoundBridge Windows](https://github.com/kirillagut666/soundbridge-sc/releases/tag/windows-latest)** и скачай:

- **[SoundBridge-Setup.exe](https://github.com/kirillagut666/soundbridge-sc/releases/download/windows-latest/SoundBridge-Setup.exe)** — лёгкий установщик на Rust (создаёт ярлык на рабочем столе и в меню «Пуск», Node.js не нужен).
- **[SoundBridge-Portable.exe](https://github.com/kirillagut666/soundbridge-sc/releases/download/windows-latest/SoundBridge-Portable.exe)** — портативный `.exe` (запускается сразу без установки).

---

## ✨ Основные возможности

- **🦀 Написано на Rust + Tauri v2** — без Electron и без 120 МБ копии Chromium: быстрый старт, минимум оперативной памяти и лёгкий установщик.
- **☁️ Интерфейс в стиле тёмного SoundCloud** — Главная (персональные реки, Daily Drops, Weekly Wave, «Волна по любимым»), Лента подписок, Библиотека (все любимые треки до 5000, плейлисты и локальные файлы), поиск и открытие любых ссылок `soundcloud.com` / `on.soundcloud.com`.
- **📥 Офлайн-прослушивание (без интернета и VPN)** — кнопка **`⬇`** на каждом треке и кнопка **`⬇ Скачать всё`** в любимых, плейлистах, ленте, поиске и подборках.
- **📌 Мини-виджет поверх всех окон** — включается кнопкой **`📌 Виджет`** в приложении: лайк/анлайк, переключение треков, пауза и громкость. Висит с максимальным приоритетом (`HWND_TOPMOST`), запоминает место на экране и не закрывается случайно.
- **💾 Сохранение всех настроек** — громкость, mute, выбранные наушники, перемешка, повтор, эквалайзер, позиция виджета и вход в SoundCloud автоматически сохраняются между запусками.
- **🔀 Умная перемешка без повторов (Fisher-Yates)** — режимы **«Перемешать ВСЕ»** и **«Только новые»**.
- **🎚 10-полосный эквалайзер + локальный «Авто ИИ»** — по умолчанию выключен; при включении доступны 10 пресетов и адаптивный режим **Авто ИИ** с мягким лимитером.
- **🖱 Глобальные медиа-клавиши и трей** — работает в фоне и поверх игр, закрытие окна сворачивает плеер в трей без остановки музыки.
- **📲 Пульт с телефона (QR) и 🔵 Bluetooth-приёмник** — управление с телефона по Wi-Fi/Tailscale и приём звука с телефона по Bluetooth A2DP в наушники ПК.

---

## 🔐 Code Signing Policy & Privacy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Все официальные бинарники собираются прозрачно на GitHub-hosted runners (`windows-latest`) напрямую из открытого исходного кода этого репозитория ([build-windows-exe.yml](.github/workflows/build-windows-exe.yml)).
- Контрольные суммы публикуются в `SHA256SUMS.txt` каждого релиза.
- Подробная политика безопасности и ролей описана в [SECURITY.md](SECURITY.md).
- **Приватность:** SoundBridge не собирает телеметрию; токен входа SoundCloud, офлайн-треки, история прослушиваний и настройки хранятся **только локально** (`%APPDATA%\SoundBridge\data`).

---

## 🛠️ Сборка из исходного кода

Требуется **Rust (stable)** и **Node.js 20+** (для Tauri CLI):

```bash
git clone https://github.com/kirillagut666/soundbridge-sc.git
cd soundbridge-sc
npm install
npm run build:win
```
