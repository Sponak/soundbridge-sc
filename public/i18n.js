// SoundBridge lightweight RU / EN localization (zero dependencies, 0% overhead in RU mode)
(() => {
  const EXACT_EN = {
    // Topbar & Navigation
    'Главная (Реки)': 'Home (For You)',
    'Лента': 'Feed',
    'Библиотека': 'Library',
    '🕒 История': '🕒 History',
    'Войти в SoundCloud': 'Sign in to SoundCloud',
    'Меню': 'Menu',
    '🔄 Обновить': '🔄 Update',
    '⏳ Обновляю...': '⏳ Updating...',
    'by Krigan · SoundCloud Desktop + Телефон → Наушники ПК': 'by Krigan · SoundCloud Desktop + Phone → PC Headphones',

    // Profile Dropdown
    'Настройки': 'Settings',
    'Мини-виджет': 'Mini-Widget',
    'ВКЛ': 'ON',
    'ВЫКЛ': 'OFF',
    'ПК': 'PC',
    '📲 Пульт (QR)': '📲 Remote (QR)',
    'Статистика (Wrapped)': 'Listening Stats (Wrapped)',
    'Сообщить об ошибке': 'Report a Bug',
    'О разработчике': 'About Developer',
    'Поддержать автора': 'Support the Author',
    'Выйти из аккаунта': 'Sign Out',

    // Home / Hero / My Wave
    'Войди в свой аккаунт SoundCloud ☁️': 'Sign in to your SoundCloud account ☁️',
    '🔵 Слушать телефон по Bluetooth': '🔵 Listen to Phone via Bluetooth',
    '🔀 Перемешать ВСЕ любимые': '🔀 Shuffle ALL Likes',
    '🌊 Моя волна': '🌊 My Wave',
    '🎧 ИИ-Диджей': '🎧 AI DJ',
    'ИИ-Диджей': 'AI DJ',
    'Хочется бодрее?': 'Want more energy?',
    'Пожёстче (фонк / бас)?': 'Harder bass / phonk?',
    'Ночной или грустный вайб?': 'Night or sad vibe?',
    'Больше русских треков?': 'More Russian tracks?',
    'Мешать с любимыми?': 'Mix in your likes?',
    'Добавить драйва?': 'Add more energy?',
    'Сделать поспокойнее?': 'Make it calmer?',
    'Подмешать твои любимые?': 'Mix in your likes?',
    'Только новые треки?': 'New tracks only?',
    'Помрачнее / ночной вайб?': 'Darker / night vibe?',
    'Да': 'Yes',
    'Нет': 'No',
    'Настрой': 'Tune',
    '🌊 Собираю волну...': '🌊 Building Wave...',
    '↻ Обновить реки': '↻ Refresh Recs',
    'Загружаю рекомендации SoundCloud...': 'Loading SoundCloud recommendations...',
    '🌊 Настройка «Моей волны»': '🌊 "My Wave" Settings',
    'Режим подбора': 'Discovery Mode',
    '✨ Только новые': '✨ New Discoveries Only',
    '🔀 Микс + любимые': '🔀 Mix New + Likes',
    'Настроение / жанр': 'Mood / Genre',
    '🌊 Любой вайб': '🌊 Any Vibe',
    '🌙 Чилл / Lo-Fi': '🌙 Chill / Lo-Fi',
    '⚡ Энергия / Phonk': '⚡ Energy / Phonk',
    '🚗 Ночной драйв': '🚗 Night Drive',
    '🎤 Рэп / Trap': '🎤 Rap / Trap',
    '🎸 Рок / Инди': '🎸 Rock / Indie',
    '🌊 Запустить волну': '🌊 Start My Wave',
    'Персональные миксы SoundCloud': 'Personalized SoundCloud Mixes',
    '🌊 Волна по твоим любимым': '🌊 Wave Based on Your Likes',
    'Похожие треки, которых ещё нет в твоих лайках': 'Similar tracks not yet in your likes',
    '🔀 Включить волну': '🔀 Play Wave',
    '⬇ Скачать всё': '⬇ Download All',

    // Feed & Library & History & Search & Playlist
    'Лента подписок': 'Following Feed',
    'Новые треки и репосты от артистов, на которых ты подписан в SoundCloud': 'New tracks and reposts from artists you follow on SoundCloud',
    '🔀 Умная перемешка': '🔀 Smart Shuffle',
    '↻ Обновить': '↻ Refresh',
    'Войди в SoundCloud, чтобы увидеть свою ленту подписок.': 'Sign in to SoundCloud to see your following feed.',
    '♥ Мои любимые': '♥ My Likes',
    '📥 Офлайн': '📥 Offline',
    '📀 Плейлисты': '📀 Playlists',
    '📂 Файлы с телефона / ПК': '📂 Phone / PC Files',
    'Умная перемешка любимых (без повторов)': 'Smart No-Repeat Likes Shuffle',
    'Треки, которые ты уже послушал, автоматически исключаются из перемешки, пока не проиграются все остальные.': 'Tracks you have already played are skipped until every other track has played.',
    '🔀 Перемешать ВСЕ': '🔀 Shuffle ALL',
    '↺ Сбросить': '↺ Reset',
    'Скрыть уже прослушанные': 'Hide already played',
    'Войди в SoundCloud, чтобы загрузить все твои любимые треки.': 'Sign in to SoundCloud to load all your liked tracks.',
    '📥 Офлайн-треки (играют без интернета и VPN)': '📥 Offline Tracks (Play without Internet or VPN)',
    '🔀 Перемешать офлайн': '🔀 Shuffle Offline',
    '▶ Играть всё': '▶ Play All',
    '⬇ Скачать любимые': '⬇ Download Likes',
    'Подготовка скачивания...': 'Preparing download...',
    'Остановить': 'Stop',
    'Пока нет скачанных офлайн-треков. Нажми «⬇» рядом с любым треком!': 'No offline tracks yet. Click "⬇" next to any track!',
    'Перетащи аудиофайлы сюда или нажми для выбора': 'Drag & drop audio files here or click to browse',
    'MP3, M4A, FLAC, WAV, OGG — или отправь с телефона через QR-код «📲 Пульт»': 'MP3, M4A, FLAC, WAV, OGG — or upload from your phone via QR "📲 Remote"',
    'Поиск по SoundCloud': 'Search SoundCloud',
    'Введи запрос или вставь любую ссылку SoundCloud вверху': 'Type a query or paste any SoundCloud link above',
    '🔀 Перемешать найденное': '🔀 Shuffle Results',
    '🎄 Новогодний микс': '🎄 Party Mix',
    '🎤 Русский рэп': '🎤 Hip-Hop / Rap',
    '← Назад': '← Back',
    'Плейлист': 'Playlist',
    '▶ Играть по порядку': '▶ Play in Order',
    '🕒 История прослушивания': '🕒 Listening History',
    'Недавно игравшие треки (лимит до 80 треков для экономии ОЗУ)': 'Recently played tracks (capped at 80 tracks to save RAM)',
    '🔀 Перемешать историю': '🔀 Shuffle History',
    '🧹 Очистить': '🧹 Clear',
    'История пока пуста — включи любой трек, и он появится здесь.': 'History is empty — play any track and it will appear here.',
    '✓ Прослушано': '✓ Played',
    'Треков пока нет.': 'No tracks yet.',
    'Показать ещё': 'Show more',

    // Player Bar
    'Выбери трек': 'Choose a track',
    'SoundBridge → Наушники ПК': 'SoundBridge → PC Headphones',
    '🎚 EQ · Выкл': '🎚 EQ · Off',
    '🎚 EQ · Авто ИИ': '🎚 EQ · Auto AI',
    '🎚 EQ · Своя': '🎚 EQ · Custom',

    // Settings Drawer
    '⚙️ Настройки': '⚙️ Settings',
    '🎨 Цвет интерфейса (RGB)': '🎨 Accent Color (RGB)',
    'Сбросить': 'Reset',
    '🎨 Автоцвет под обложку трека': '🎨 Adaptive color from album art',
    '📌 Мини-виджет': '📌 Floating Mini-Widget',
    'Включить мини-виджет': 'Enable mini-widget',
    'Закреплять поверх всех окон': 'Keep always on top',
    'Прозрачность виджета': 'Widget opacity',
    '🔊 Звук и воспроизведение': '🔊 Audio & Playback',
    'Устройство вывода (наушники)': 'Audio output device (headphones)',
    '🎧 Наушники ПК (по умолчанию)': '🎧 PC Headphones (default)',
    'Кроссфейд между треками': 'Crossfade between tracks',
    'Выкл': 'Off',
    'Нормализация громкости (ровный звук)': 'Volume normalization (level loudness)',
    '✨ Вайб-перемешка (продолжать вайб трека)': '✨ Vibe Flow Shuffle (continue track mood)',
    '🎚 Эквалайзер, кривая и Авто ИИ': '🎚 Equalizer, Curve & Auto AI',
    'Открыть EQ': 'Open EQ',
    'Сквозные клики по пустому месту виджета': 'Click-through empty widget area',
    'Перетаскивай виджет за значок ✥ — пустое место пропускает клики в окно под ним.': 'Drag the widget by the ✥ handle — empty areas pass clicks through.',
    'Перетащить виджет': 'Drag widget',
    'Перетащить виджет (зажми и тяни)': 'Drag widget (hold & move)',
    '🌊 Настройка «Моей волны»': '🌊 "My Wave" Settings',
    '✨ Только новые открытия': '✨ New discoveries only',
    '🔀 Микс новых + любимых': '🔀 Mix new + liked tracks',
    '🌊 Любой вайб (по лайкам)': '🌊 Any vibe (from likes)',
    '⚡ Энергия / Phonk / DnB': '⚡ Energy / Phonk / DnB',
    '🚗 Ночной драйв / Synth': '🚗 Night Drive / Synth',
    '🎤 Рэп / Хип-хоп / Trap': '🎤 Rap / Hip-Hop / Trap',
    '🌙 Таймер сна': '🌙 Sleep Timer',
    '15 мин': '15 min',
    '30 мин': '30 min',
    '45 мин': '45 min',
    '60 мин': '60 min',
    '💻 Система и запуск': '💻 System & Startup',
    'Автозапуск с Windows': 'Launch with Windows',
    'Запускать сразу свёрнутым в трей': 'Start minimized to tray',
    '🪟 Стеклянный эффект Windows 11 (Mica)': '🪟 Windows 11 Glass Effect (Mica)',
    'При нажатии на крестик (✕)': 'When clicking Close (✕)',
    'Сворачивать в трей (играет в фоне)': 'Minimize to tray (keep playing)',
    'Закрывать приложение полностью': 'Quit application completely',
    '🔄 Обновления SoundBridge': '🔄 SoundBridge Updates',
    'Не проверялось': 'Not checked',
    'Проверяю GitHub...': 'Checking GitHub...',
    '✓ Последняя версия': '✓ Up to date',
    '✨ Доступно обновление!': '✨ Update available!',
    'Ошибка проверки': 'Check failed',
    '🔍 Проверить обновления': '🔍 Check for Updates',
    '⏳ Проверяю...': '⏳ Checking...',
    '🔄 Установить': '🔄 Install Update',
    '💾 Папка офлайн-треков и кэш': '💾 Offline Folder & Cache',
    '📂 Выбрать папку': '📂 Choose Folder',
    'Открыть': 'Open',
    'По умолчанию': 'Default',
    '🧹 Очистить временный кэш': '🧹 Clear Temporary Cache',
    '♥ Официальный API SoundCloud (опционально)': '♥ Official SoundCloud API (optional)',
    'Не настроен': 'Not configured',
    '💾 Сохранить ключи': '💾 Save Keys',
    '🔗 Подключить SoundCloud': '🔗 Connect SoundCloud',
    'Отключить': 'Disconnect',
    'Показывать играющий трек в Discord': 'Show current track in Discord',
    'Нужен App ID': 'App ID required',
    'Discord не запущен': 'Discord not running',
    '✓ Подключён': '✓ Connected',
    '📻 Last.fm Скробблинг': '📻 Last.fm Scrobbling',
    'Ключи готовы': 'Keys saved',
    '💾 Сохранить': '💾 Save',
    '🔗 Подключить': '🔗 Connect',
    '✓ Завершить вход': '✓ Complete Sign-in',

    // Login Drawer
    '☁️ Вход в SoundCloud': '☁️ Sign in to SoundCloud',
    '1. Быстрый вход в окне приложения': '1. Quick Sign-In in App Window',
    '☁️ Открыть окно входа SoundCloud': '☁️ Open SoundCloud Sign-In Window',
    '🔄 Я уже вошёл — проверить': '🔄 Already signed in — Check',
    '2. Вход через Google, регистрация или ошибка проверки': '2. Google Sign-In, Sign-Up or Security Check Error',
    '🌐 Открыть SoundCloud в браузере ↗': '🌐 Open SoundCloud in Browser ↗',
    '✓ Войти по токену': '✓ Sign In with Token',
    '🔒 Токен сохраняется только локально на твоём ПК и используется напрямую для запросов к SoundCloud.': '🔒 Token is stored locally on your PC only and used directly for SoundCloud requests.',

    // Drawers: BT, Remote, Queue, EQ, FX, Lyrics, Stats, Dev, Bug, Star
    '🔵 Bluetooth-приёмник (Телефон → ПК)': '🔵 Bluetooth Receiver (Phone → PC)',
    'Сопряжённые телефоны': 'Paired Phones',
    '🔊 Bluetooth-аудио активно!': '🔊 Bluetooth Audio Active!',
    'Отключить Bluetooth': 'Disconnect Bluetooth',
    '📲 Пульт и файлы с телефона': '📲 Phone Remote & File Upload',
    'Загрузка...': 'Loading...',
    '🎶 Очередь': '🎶 Queue',
    'Очистить': 'Clear',
    '🎚 Эквалайзер & Авто ИИ': '🎚 Equalizer & Auto AI',
    'Эквалайзер включён': 'Equalizer enabled',
    'Сбросить в 0': 'Reset to 0',
    '✨ Авто ИИ — адаптивный звук под каждую песню': '✨ Auto AI — Adaptive EQ per Track',
    'Саб-бас': 'Sub-Bass',
    'Низ/тепло': 'Low/Warm',
    'Вокал': 'Vocal',
    'Верха': 'Highs',
    '✏️ Нарисуй свою линию эквалайзера': '✏️ Draw Your Own EQ Curve',
    'Зажми мышь и проведи': 'Hold mouse & draw',
    '🎛 Эффекты & Скорость (FX)': '🎛 Audio FX & Speed',
    'Сбросить FX': 'Reset FX',
    '⚪ Обычный': '⚪ Normal',
    '🎧 8D Аудио': '🎧 8D Audio',
    '🏟 Зал / Эхо': '🏟 Concert Hall',
    '📻 Радио Lo-Fi': '📻 Lo-Fi Radio',
    'Скорость воспроизведения': 'Playback Speed',
    'Привязать тональность (Pitch)': 'Link Pitch (Slowed / Nightcore)',
    'Реверберация (Reverb)': 'Reverb',
    'Встроен мягкий лимитер против хрипов и перегруза в наушниках.': 'Built-in soft mastering limiter prevents clipping in headphones.',
    '✨ Авто ИИ (под каждую песню)': '✨ Auto AI (adaptive)',
    'Локальный ИИ': 'Local AI',
    '⚪ Ровный (Flat)': '⚪ Flat',
    '🎤 Рэп / Хип-Хоп': '🎤 Rap / Hip-Hop',
    '🎛 Электроника / DnB': '🎛 Electronic / DnB',
    '🎸 Рок / Метал': '🎸 Rock / Metal',
    '🎙 Чистый вокал / Поп': '🎙 Clear Vocal / Pop',
    '🌙 Ночной / Lo-Fi': '🌙 Night / Lo-Fi',
    '🪩 Клуб / Объём': '🪩 Club / Wide',
    '🎚 Своя настройка': '🎚 Custom',
    '🎤 Текст песни': '🎤 Lyrics',
    'Включи трек, чтобы загрузить синхронизированный текст (LRCLIB).': 'Play a track to load synced lyrics (LRCLIB).',
    'Ищу синхронизированный текст (LRCLIB)...': 'Searching synced lyrics (LRCLIB)...',
    'Текст не найден.': 'Lyrics not found.',
    '📊 Статистика (Wrapped)': '📊 Listening Stats (Wrapped)',
    'Время прослушивания': 'Listening Time',
    'Всего прослушиваний': 'Total Plays',
    'Уникальных треков': 'Unique Tracks',
    'Артистов': 'Artists',
    '🎤 Топ артистов': '🎤 Top Artists',
    '🔥 Топ треков': '🔥 Top Tracks',
    '🏷 Любимые жанры': '🏷 Top Genres',
    '100% локально на твоём ПК — без телеметрии и отправки в облако.': '100% local on your PC — zero telemetry, never sent to the cloud.',
    '👤 О разработчике': '👤 About Developer',
    '@Sponak · Создатель проекта': '@Sponak · Creator',
    '📦 Репозиторий': '📦 Repository',
    '✉️ Почта': '✉️ Email',
    '💜 Поддержать': '💜 Support',
    'Другие мои проекты': 'My Other Projects',
    'Открыть ↗': 'Open ↗',
    '💜 Поддержать на DonationAlerts': '💜 Support on DonationAlerts',
    '⭐ Оценить проект на GitHub': '⭐ Star on GitHub',
    '🐛 Сообщить об ошибке': '🐛 Report a Bug',
    'Что случилось?': 'What happened?',
    '📎 Прикрепить вложения (до 5 файлов)': '📎 Attach files (up to 5)',
    'Выбрать файлы': 'Choose Files',
    '📨 Сохранить и отправить отчёт': '📨 Save & Send Report',
    'Нравится SoundBridge?': 'Enjoying SoundBridge?',
    '⭐ Поставить звезду': '⭐ Star on GitHub',
    'Позже': 'Later',
    'Больше не напоминать': "Don't ask again",

    // Track 3-dots menu
    'Волна по треку': 'Track Wave (Radio)',
    'Включить следующим': 'Play Next',
    'Добавить в конец очереди': 'Add to Queue',
    'Текст песни (Караоке)': 'Lyrics (Karaoke)',
    'Экспортировать с FX (WAV)': 'Export with FX (WAV)',
    'Экспортировать аудио': 'Export Audio',
    'Добавить в любимые': 'Add to Likes',
    'Убрать из любимых': 'Remove from Likes',
    'Скачать офлайн': 'Download Offline',
    'Удалить из офлайн-памяти': 'Remove Offline Copy',
    'Найти треки артиста': 'Search Artist',
    'Копировать ссылку': 'Copy Link',
    'Открыть на SoundCloud ↗': 'Open on SoundCloud ↗',
    'Удалить файл с ПК': 'Delete File from PC',

    // Widget & Remote
    'Наушники ПК': 'PC Headphones',
    'Ничего не играет': 'Nothing playing',
    'Подключение к ПК...': 'Connecting to PC...',
    'ПК подключён': 'PC Connected',
    'Выбери SoundCloud или файл во вкладках ниже': 'Pick SoundCloud or a file from the tabs below',
    'Открой SoundBridge на ПК, чтобы звук шёл в наушники.': 'Open SoundBridge on your PC to route audio to headphones.',
    'Плеер': 'Player',
    'Поиск': 'Search',
    'Очередь': 'Queue',
    'Файлы': 'Files',
    'Слушать': 'Listen',
    'Активно': 'Active',
  };

  const PLACEHOLDER_EN = {
    'scSearchInput': 'Search tracks, artists or paste SoundCloud URL...',
    'likesFilterInput': 'Filter liked tracks...',
    'eqSavePresetName': 'Name your custom EQ curve...',
    'settingsDiscordCidInput': 'Discord Application ID (digits)...',
    'lastfmKeyInput': 'Last.fm API Key...',
    'lastfmSecretInput': 'Last.fm Shared Secret...',
    'oauthClientIdInput': 'Paste app Client ID...',
    'oauthClientSecretInput': 'Paste app Client Secret...',
    'loginTokenInput': 'Paste oauth_token from browser...',
    'bugTextInput': 'Describe what happened (up to 500 chars)...',
  };

  const REGEX_EN = [
    [/^В любимых:\s*(\d+)\s*треков\s*·\s*Не прослушано:\s*(\d+)$/, 'Likes: $1 tracks · Unplayed: $2'],
    [/^Показано\s*(\d+)\s*из\s*(\d+)\s*макс\.\s*—\s*ограничено для экономии ОЗУ$/, 'Showing $1 of $2 max — capped to save RAM'],
    [/^Скачано треков:\s*(\d+)\s*·\s*(.+)$/, 'Downloaded tracks: $1 · $2'],
    [/^Подключено телефонов:\s*(\d+)$/, 'Connected phones: $1'],
    [/^Найдено треков:\s*(\d+)$/, 'Tracks found: $1'],
    [/^Поиск:\s*«(.+)»$/, 'Search: "$1"'],
    [/^(\d+)\s*сек$/, '$1 sec'],
    [/^(\d+)\s*ч\s*(\d+)\s*мин$/, '$1h $2m'],
    [/^(\d+)\s*мин$/, '$1 min'],
    [/^(\d+)\s*раз$/, '$1 plays'],
    [/^Офлайн:\s*(.+?)\s*·\s*Кэш:\s*(.+)$/, 'Offline: $1 · Cache: $2'],
    [/^Показать ещё\s*\((\d+)\)$/, 'Show more ($1)'],
  ];

  let currentLang = 'ru';
  let observer = null;
  let scheduled = false;
  let isTranslating = false;
  const pendingRoots = new Set();

  function resolveLang(pref) {
    if (pref === 'ru' || pref === 'en') return pref;
    const nav = (navigator.language || navigator.userLanguage || 'en').toLowerCase();
    return /^(ru|uk|be|kk)\b/.test(nav) ? 'ru' : 'en';
  }

  function translateString(str) {
    const trimmed = str.trim();
    if (!trimmed) return null;
    if (EXACT_EN[trimmed]) return str.replace(trimmed, EXACT_EN[trimmed]);
    for (const [re, repl] of REGEX_EN) {
      if (re.test(trimmed)) return str.replace(trimmed, trimmed.replace(re, repl));
    }
    return null;
  }

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const id = el.id;
    if (id === 'curTime' || id === 'durTime' || id === 'visualizer' || id === 'lyricsBody' || id === 'wCur' || id === 'wDur') return true;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'CODE' || tag === 'CANVAS') return true;
    if (el.classList && (el.classList.contains('sc-wave') || el.classList.contains('sc-wave-bar'))) return true;
    return false;
  }

  function translateTextNode(node) {
    const p = node.parentElement;
    if (!p || shouldSkipElement(p)) return;
    if (p.closest('#lyricsBody')) return;
    const raw = node.nodeValue || '';
    const mapped = translateString(raw);
    if (mapped !== null && mapped !== raw) {
      if (!p.dataset.sbOrigText && p.childNodes.length === 1) {
        p.dataset.sbOrigText = raw;
      }
      node.nodeValue = mapped;
    }
  }

  function translateTreeToEn(root) {
    if (!root) return;
    isTranslating = true;
    try {
      if (root.nodeType === 3) {
        translateTextNode(root);
        return;
      }
      if (shouldSkipElement(root)) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        translateTextNode(node);
      }
      if (root === document.body) {
        for (const [id, ph] of Object.entries(PLACEHOLDER_EN)) {
          const el = document.getElementById(id);
          if (el) {
            if (!el.dataset.sbOrigPh) el.dataset.sbOrigPh = el.placeholder || '';
            el.placeholder = ph;
          }
        }
      }
    } finally {
      isTranslating = false;
    }
  }

  function restoreTreeToRu(root) {
    if (!root) return;
    isTranslating = true;
    try {
      root.querySelectorAll('[data-sb-orig-text]').forEach(el => {
        if (el.childNodes.length === 1 && el.firstChild.nodeType === Node.TEXT_NODE) {
          el.firstChild.nodeValue = el.dataset.sbOrigText;
        }
        delete el.dataset.sbOrigText;
      });
      root.querySelectorAll('[data-sb-orig-ph]').forEach(el => {
        el.placeholder = el.dataset.sbOrigPh;
        delete el.dataset.sbOrigPh;
      });
    } finally {
      isTranslating = false;
    }
  }

  function scheduleEnPass(mutations) {
    if (isTranslating || currentLang !== 'en') return;
    for (const m of mutations) {
      if (m.type === 'characterData') {
        if (m.target && m.target.parentElement && !shouldSkipElement(m.target.parentElement)) {
          pendingRoots.add(m.target);
        }
      } else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && !shouldSkipElement(n)) pendingRoots.add(n);
          else if (n.nodeType === 3 && n.parentElement && !shouldSkipElement(n.parentElement)) pendingRoots.add(n);
        }
      }
    }
    if (!pendingRoots.size || scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (currentLang !== 'en') {
        pendingRoots.clear();
        return;
      }
      const batch = Array.from(pendingRoots);
      pendingRoots.clear();
      for (const r of batch) {
        if (r.isConnected) translateTreeToEn(r);
      }
    });
  }

  function applyLanguage(pref) {
    const lang = resolveLang(pref);
    const prev = currentLang;
    currentLang = lang;
    document.documentElement.lang = lang;

    if (lang === 'en') {
      translateTreeToEn(document.body);
      if (!observer && document.body) {
        observer = new MutationObserver((mutations) => scheduleEnPass(mutations));
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
    } else {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      pendingRoots.clear();
      if (prev === 'en') {
        restoreTreeToRu(document.body);
      }
    }
  }

  window.SBi18n = {
    resolveLang,
    applyLanguage,
    getLang: () => currentLang,
    t: (ru, en) => (currentLang === 'en' ? en : ru),
  };

  // Auto-apply based on OS/browser language immediately on DOM ready (zero flash for EN users!)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applyLanguage('auto'), { once: true });
  } else {
    applyLanguage('auto');
  }
})();
