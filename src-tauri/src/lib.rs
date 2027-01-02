mod bluetooth;
mod discord;
mod lastfm;
mod models;
mod offline;
mod server;
mod shuffle;
mod soundcloud;
mod stats;

use server::{build_router, AppContext, TauriAction, PORT};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{PhysicalPosition, WindowEvent};
    use tauri_plugin_global_shortcut::ShortcutState;

    static IS_QUITTING: AtomicBool = AtomicBool::new(false);
    static ALLOW_WIDGET_CLOSE: AtomicBool = AtomicBool::new(false);

    // Shared across BOTH main & widget windows.
    // IMPORTANT: Never force --renderer-process-limit=1 or --max-old-space-size=96, as that starves V8 GC
    // and freezes WebView2 when hls.js + SoundCloud pages run simultaneously!
    const WEBVIEW_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-networking --disable-component-update --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,Translate,BackForwardCache,MediaRouter,OptimizationHints";

    #[cfg(windows)]
    fn trim_process_memory() {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetProcessWorkingSetSize};
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }

    #[cfg(not(windows))]
    fn trim_process_memory() {}

    #[cfg(windows)]
    fn assert_window_topmost(win: &tauri::WebviewWindow) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                SetWindowPos(
                    hwnd.0 as _,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }
    }

    #[cfg(not(windows))]
    fn assert_window_topmost(_win: &tauri::WebviewWindow) {}

    #[cfg(windows)]
    fn widget_cursor_hit_state(
        win: &tauri::WebviewWindow,
        regions: &[models::WidgetHitRect],
    ) -> Option<(bool, bool)> {
        use windows_sys::Win32::Foundation::{POINT, RECT};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect};

        let hwnd = win.hwnd().ok()?;
        let mut pt = POINT { x: 0, y: 0 };
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        unsafe {
            if GetCursorPos(&mut pt) == 0 || GetWindowRect(hwnd.0 as _, &mut rect) == 0 {
                return None;
            }
            let lbtn_down = (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0;
            let inside_win =
                pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom;
            if !inside_win {
                return Some((false, lbtn_down));
            }
            if regions.is_empty() {
                return Some((true, lbtn_down));
            }
            let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
            let lx = (pt.x - rect.left) as f64 / scale;
            let ly = (pt.y - rect.top) as f64 / scale;
            let pad = 3.0;
            let hit = regions.iter().any(|r| {
                r.w > 0.0
                    && r.h > 0.0
                    && lx >= (r.x - pad)
                    && lx <= (r.x + r.w + pad)
                    && ly >= (r.y - pad)
                    && ly <= (r.y + r.h + pad)
            });
            Some((hit, lbtn_down))
        }
    }

    #[cfg(not(windows))]
    fn widget_cursor_hit_state(
        _win: &tauri::WebviewWindow,
        _regions: &[models::WidgetHitRect],
    ) -> Option<(bool, bool)> {
        Some((true, false))
    }

    #[cfg(windows)]
    fn apply_window_glass(win: &tauri::WebviewWindow, enable: bool) {
        use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                let dark: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    hwnd.0 as _,
                    20, // DWMWA_USE_IMMERSIVE_DARK_MODE
                    &dark as *const i32 as *const core::ffi::c_void,
                    std::mem::size_of::<i32>() as u32,
                );
                // DWMWA_SYSTEMBACKDROP_TYPE = 38: 2 = DWMSBT_MAINWINDOW (Mica), 1 = DWMSBT_NONE
                let backdrop: i32 = if enable { 2 } else { 1 };
                let _ = DwmSetWindowAttribute(
                    hwnd.0 as _,
                    38,
                    &backdrop as *const i32 as *const core::ffi::c_void,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }

    #[cfg(not(windows))]
    fn apply_window_glass(_win: &tauri::WebviewWindow, _enable: bool) {}

    fn create_or_show_widget(app: &AppHandle, ctx: &Arc<AppContext>) {
        let is_topmost = ctx.get_widget_always_on_top();
        if let Some(w) = app.get_webview_window("widget") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_always_on_top(is_topmost);
            if is_topmost {
                assert_window_topmost(&w);
            }
            return;
        }

        ALLOW_WIDGET_CLOSE.store(false, Ordering::SeqCst);
        let url = Url::parse(&format!("http://127.0.0.1:{}/widget", PORT)).unwrap();

        let (scale, work_w, work_h) = app
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| {
                let sf = m.scale_factor();
                let sz = m.size();
                (sf, (sz.width as f64) / sf, (sz.height as f64) / sf)
            })
            .unwrap_or((1.0, 1920.0, 1080.0));

        let w_logical = 372.0;
        let h_logical = 158.0;
        let mut lx = (work_w - w_logical - 20.0).max(20.0);
        let mut ly = 20.0;

        if let Some(pos) = ctx.get_widget_pos() {
            let cand_x = (pos.x as f64) / scale;
            let cand_y = (pos.y as f64) / scale;
            if cand_x >= -40.0
                && cand_y >= 0.0
                && cand_x <= (work_w - 60.0)
                && cand_y <= (work_h - 60.0)
            {
                lx = cand_x;
                ly = cand_y;
            }
        }

        let is_topmost = ctx.get_widget_always_on_top();
        let builder = WebviewWindowBuilder::new(app, "widget", WebviewUrl::External(url))
            .title("SoundBridge Widget")
            .inner_size(w_logical, h_logical)
            .position(lx, ly)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(is_topmost)
            .skip_taskbar(true)
            .shadow(false)
            .visible(true)
            .focused(false)
            .additional_browser_args(WEBVIEW_ARGS);

        match builder.build() {
            Ok(win) => {
                let _ = win.show();
                let _ = win.set_always_on_top(is_topmost);
                if is_topmost {
                    assert_window_topmost(&win);
                }

                let ctx_ev = ctx.clone();
                let win_ev = win.clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if !IS_QUITTING.load(Ordering::SeqCst)
                            && !ALLOW_WIDGET_CLOSE.load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                        }
                    }
                    WindowEvent::Moved(PhysicalPosition { x, y }) => {
                        ctx_ev.set_widget_pos(*x, *y);
                    }
                    WindowEvent::Focused(false) => {
                        if ctx_ev.get_widget_always_on_top() {
                            let _ = win_ev.set_always_on_top(true);
                            assert_window_topmost(&win_ev);
                        }
                    }
                    _ => {}
                });

                let app_ct = app.clone();
                let ctx_ct = ctx.clone();
                tauri::async_runtime::spawn(async move {
                    let mut last_ignored: Option<bool> = None;
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                        let Some(w) = app_ct.get_webview_window("widget") else {
                            break;
                        };
                        if !w.is_visible().unwrap_or(false) {
                            continue;
                        }
                        let should_ignore = if !ctx_ct.get_widget_click_through() {
                            false
                        } else {
                            let regions = ctx_ct.get_widget_hit_regions();
                            if let Some((in_interactive, lbtn_down)) =
                                widget_cursor_hit_state(&w, &regions)
                            {
                                if last_ignored == Some(false) && lbtn_down {
                                    false
                                } else {
                                    !in_interactive
                                }
                            } else {
                                false
                            }
                        };
                        if last_ignored != Some(should_ignore) {
                            let _ = w.set_ignore_cursor_events(should_ignore);
                            last_ignored = Some(should_ignore);
                        }
                    }
                });

                let app_timer = app.clone();
                let ctx_timer = ctx.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
                        let Some(w) = app_timer.get_webview_window("widget") else {
                            break;
                        };
                        if w.is_visible().unwrap_or(false) && ctx_timer.get_widget_always_on_top() {
                            let _ = w.set_always_on_top(true);
                            assert_window_topmost(&w);
                        }
                    }
                });
            }
            Err(e) => {
                let _ = std::fs::write(ctx.data_dir.join("widget-error.log"), format!("{:?}", e));
            }
        }
    }

    fn set_widget_visible(app: &AppHandle, ctx: &Arc<AppContext>, enabled: bool) {
        if enabled {
            create_or_show_widget(app, ctx);
        } else if let Some(w) = app.get_webview_window("widget") {
            ALLOW_WIDGET_CLOSE.store(true, Ordering::SeqCst);
            let _ = w.destroy();
        }
    }

    fn open_soundcloud_track_window(
        app: &AppHandle,
        ctx: Arc<AppContext>,
        url: String,
        title: String,
    ) {
        let Ok(parsed) = Url::parse(&url) else {
            return;
        };
        let host = parsed.host_str().unwrap_or("").to_lowercase();
        if host != "soundcloud.com" && !host.ends_with(".soundcloud.com") {
            return;
        }

        let win_title = if title.is_empty() {
            "SoundCloud — Нажми ♥ и закрой окно (лайк обновится сам)".to_string()
        } else {
            format!("SoundCloud: {} — нажми ♥ и закрой окно", title)
        };

        if let Some(w) = app.get_webview_window("sc-track-page") {
            let _ = w.set_title(&win_title);
            let _ = w.navigate(parsed);
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            return;
        }

        let gen = ctx.get_auth_profile_gen();
        let auth_dir = ctx.data_dir.join(format!("sc-auth-webview-{}", gen));
        let _ = std::fs::create_dir_all(&auth_dir);

        let Ok(win) = WebviewWindowBuilder::new(app, "sc-track-page", WebviewUrl::External(parsed))
            .title(&win_title)
            .inner_size(940.0, 680.0)
            .center()
            .data_directory(auth_dir)
            .build()
        else {
            return;
        };

        let ctx_close = ctx.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::Destroyed = ev {
                ctx_close.sc.invalidate_likes_cache();
                ctx_close.broadcast_state(Some(json!({ "kind": "likes_refresh" })));
            }
        });
    }

    fn open_soundcloud_login(app: &AppHandle, ctx: Arc<AppContext>) {
        if let Some(w) = app.get_webview_window("sc-login") {
            let _ = w.set_focus();
            return;
        }

        let gen = ctx.get_auth_profile_gen();
        let auth_dir = ctx.data_dir.join(format!("sc-auth-webview-{}", gen));
        let _ = std::fs::create_dir_all(&auth_dir);
        let signin_url = Url::parse("https://soundcloud.com/signin").unwrap();

        let Ok(win) = WebviewWindowBuilder::new(app, "sc-login", WebviewUrl::External(signin_url))
            .title("Вход в SoundCloud — SoundBridge")
            .inner_size(520.0, 700.0)
            .center()
            .data_directory(auth_dir)
            .build()
        else {
            return;
        };

        let settled = Arc::new(AtomicBool::new(false));
        let settled_close = settled.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::Destroyed = ev {
                settled_close.store(true, Ordering::SeqCst);
            }
        });

        let app_poll = app.clone();
        let ctx_poll = ctx.clone();
        let settled_poll = settled.clone();
        tauri::async_runtime::spawn(async move {
            let sc_url = Url::parse("https://soundcloud.com").unwrap();
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(2200)).await;
                if settled_poll.load(Ordering::SeqCst) {
                    break;
                }
                let Some(w) = app_poll.get_webview_window("sc-login") else {
                    break;
                };
                if let Ok(cookies) = w.cookies_for_url(sc_url.clone()) {
                    if let Some(c) = cookies
                        .into_iter()
                        .find(|c| c.name() == "oauth_token" && c.value().len() > 10)
                    {
                        if !settled_poll.swap(true, Ordering::SeqCst) {
                            ctx_poll.sc.save_auth(Some(c.value().to_string()), None);
                            let _ = w.destroy();
                            let user = ctx_poll.sc.get_me(true).await.ok().flatten();
                            ctx_poll.state.lock().unwrap().sc_user = user;
                            ctx_poll.broadcast_state(Some(json!({ "kind": "auth" })));
                        }
                        break;
                    }
                }
            }
        });
    }

    fn focus_existing_instance_if_running() -> bool {
        use std::io::{Read, Write};
        use std::net::{SocketAddr, TcpStream};
        let addr: SocketAddr = ([127, 0, 0, 1], PORT).into();
        let Ok(mut stream) =
            TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(250))
        else {
            return false;
        };
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(400)));
        let req = format!(
            "POST /api/app/focus HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            PORT
        );
        if stream.write_all(req.as_bytes()).is_ok() {
            let mut buf = [0u8; 64];
            if let Ok(n) = stream.read(&mut buf) {
                if n > 0 && String::from_utf8_lossy(&buf[..n]).contains("200") {
                    return true;
                }
            }
        }
        false
    }

    fn cleanup_old_auth_dirs(data_dir: &PathBuf, current_gen: u64) {
        let keep = format!("sc-auth-webview-{}", current_gen);
        if let Ok(rd) = std::fs::read_dir(data_dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if name.starts_with("sc-auth-webview") && name != keep {
                    let _ = std::fs::remove_dir_all(ent.path());
                }
            }
        }
    }

    pub fn run_desktop() {
        if focus_existing_instance_if_running() {
            return;
        }

        tauri::Builder::default()
            .setup(|app| {
                let handle = app.handle().clone();
                let (data_dir, uploads_dir, bt_script) = resolve_paths(&handle);
                let (tauri_tx, mut tauri_rx) =
                    tokio::sync::mpsc::unbounded_channel::<TauriAction>();
                let ctx = AppContext::new(data_dir.clone(), uploads_dir, bt_script, tauri_tx);
                cleanup_old_auth_dirs(&data_dir, ctx.get_auth_profile_gen());

                {
                    let ctx_bt = ctx.clone();
                    tauri::async_runtime::spawn(async move {
                        let c = ctx_bt.clone();
                        ctx_bt
                            .bt
                            .set_on_change(Arc::new(move |bt_state| {
                                c.state.lock().unwrap().bluetooth = bt_state;
                                c.broadcast_state(None);
                            }))
                            .await;
                        ctx_bt.bt.start_status_monitor();
                    });
                }

                server::start_update_checker(ctx.clone());

                let router = build_router(ctx.clone());
                tauri::async_runtime::block_on(async move {
                    let listener = tokio::net::TcpListener::bind(("0.0.0.0", PORT))
                        .await
                        .or_else(|_| {
                            std::net::TcpListener::bind(("127.0.0.1", PORT)).and_then(|l| {
                                l.set_nonblocking(true)?;
                                tokio::net::TcpListener::from_std(l)
                            })
                        });
                    if let Ok(l) = listener {
                        tauri::async_runtime::spawn(async move {
                            let _ = axum::serve(l, router).await;
                        });
                    }
                });

                let launched_minimized = std::env::args().any(|a| a == "--minimized");
                let main_url = Url::parse(&format!("http://127.0.0.1:{}/?tauri=1", PORT)).unwrap();
                let main_win =
                    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(main_url))
                        .title("SoundBridge — SoundCloud Desktop (by Krigan)")
                        .inner_size(1360.0, 860.0)
                        .min_inner_size(980.0, 650.0)
                        .center()
                        .visible(!launched_minimized)
                        .additional_browser_args(WEBVIEW_ARGS)
                        .build()?;

                let main_ref = main_win.clone();
                let ctx_close = ctx.clone();
                let app_close = handle.clone();
                main_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        if !IS_QUITTING.load(Ordering::SeqCst) {
                            if ctx_close.get_close_to_tray() {
                                api.prevent_close();
                                let _ = main_ref.hide();
                                trim_process_memory();
                            } else {
                                api.prevent_close();
                                IS_QUITTING.store(true, Ordering::SeqCst);
                                ALLOW_WIDGET_CLOSE.store(true, Ordering::SeqCst);
                                ctx_close.persist_settings();
                                ctx_close.persist_last_session();
                                let c = ctx_close.clone();
                                let ah = app_close.clone();
                                tauri::async_runtime::spawn(async move {
                                    c.bt.shutdown().await;
                                    ah.exit(0);
                                });
                            }
                        }
                    }
                });

                let i_open =
                    MenuItemBuilder::with_id("open", "Открыть SoundBridge").build(app)?;
                let i_toggle =
                    MenuItemBuilder::with_id("toggle", "⏯ Пуск / Пауза").build(app)?;
                let i_next =
                    MenuItemBuilder::with_id("next", "⏭ Следующий трек").build(app)?;
                let i_prev =
                    MenuItemBuilder::with_id("prev", "⏮ Предыдущий трек").build(app)?;
                let i_widget =
                    MenuItemBuilder::with_id("widget", "📌 Виджет (вкл/выкл)").build(app)?;
                let i_quit =
                    MenuItemBuilder::with_id("quit", "Выход (закрыть полностью)").build(app)?;

                let tray_menu = MenuBuilder::new(app)
                    .item(&i_open)
                    .separator()
                    .item(&i_toggle)
                    .item(&i_next)
                    .item(&i_prev)
                    .separator()
                    .item(&i_widget)
                    .separator()
                    .item(&i_quit)
                    .build()?;

                let ctx_tray = ctx.clone();
                let icon = app.default_window_icon().cloned();
                let mut tray_builder = TrayIconBuilder::new()
                    .tooltip("SoundBridge — играет в фоне (кликни, чтобы открыть)")
                    .menu(&tray_menu)
                    .on_menu_event(move |app, ev| match ev.id().as_ref() {
                        "open" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "toggle" => ctx_tray
                            .handle_control(&json!({ "action": "toggle", "fromMediaKey": true })),
                        "next" => ctx_tray
                            .handle_control(&json!({ "action": "next", "fromMediaKey": true })),
                        "prev" => ctx_tray
                            .handle_control(&json!({ "action": "prev", "fromMediaKey": true })),
                        "widget" => {
                            let next = {
                                let mut st = ctx_tray.state.lock().unwrap();
                                st.widget_enabled = !st.widget_enabled;
                                st.widget_enabled
                            };
                            ctx_tray.persist_settings();
                            set_widget_visible(app, &ctx_tray, next);
                            ctx_tray.broadcast_state(Some(
                                json!({ "kind": "widget_changed", "enabled": next }),
                            ));
                        }
                        "quit" => {
                            IS_QUITTING.store(true, Ordering::SeqCst);
                            ALLOW_WIDGET_CLOSE.store(true, Ordering::SeqCst);
                            ctx_tray.persist_settings();
                            ctx_tray.persist_last_session();
                            let c = ctx_tray.clone();
                            let ah = app.clone();
                            tauri::async_runtime::spawn(async move {
                                c.discord.clear();
                                c.bt.shutdown().await;
                                ah.exit(0);
                            });
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, ev| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = ev
                        {
                            if let Some(w) = tray.app_handle().get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    });
                if let Some(ic) = icon {
                    tray_builder = tray_builder.icon(ic);
                }
                let _ = tray_builder.build(app);

                let ctx_keys = ctx.clone();
                let _ = app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_shortcuts([
                            "MediaPlayPause",
                            "MediaTrackNext",
                            "MediaTrackPrevious",
                            "MediaStop",
                        ])?
                        .with_handler(move |_app, shortcut, event| {
                            if event.state != ShortcutState::Pressed {
                                return;
                            }
                            let s = shortcut.to_string();
                            if s.contains("MediaTrackNext") || s.contains("Next") {
                                ctx_keys.handle_control(
                                    &json!({ "action": "next", "fromMediaKey": true }),
                                );
                            } else if s.contains("MediaTrackPrevious") || s.contains("Previous") {
                                ctx_keys.handle_control(
                                    &json!({ "action": "prev", "fromMediaKey": true }),
                                );
                            } else if s.contains("MediaStop") {
                                ctx_keys.handle_control(
                                    &json!({ "action": "pause", "fromMediaKey": true }),
                                );
                            } else {
                                ctx_keys.handle_control(
                                    &json!({ "action": "toggle", "fromMediaKey": true }),
                                );
                            }
                        })
                        .build(),
                );

                if ctx.get_initial_win_glass() {
                    if let Some(mw) = handle.get_webview_window("main") {
                        apply_window_glass(&mw, true);
                    }
                }

                if ctx.get_initial_widget_enabled() {
                    create_or_show_widget(&handle, &ctx);
                }

                let app_actions = handle.clone();
                let ctx_actions = ctx.clone();
                tauri::async_runtime::spawn(async move {
                    while let Some(action) = tauri_rx.recv().await {
                        match action {
                            TauriAction::FocusMain => {
                                let ah = app_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    if let Some(w) = ah.get_webview_window("main") {
                                        let _ = w.unminimize();
                                        let _ = w.show();
                                        let _ = w.set_focus();
                                    }
                                });
                            }
                            TauriAction::OpenLogin => {
                                let ah = app_actions.clone();
                                let c = ctx_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    open_soundcloud_login(&ah, c);
                                });
                            }
                            TauriAction::OpenSoundCloudTrack { url, title } => {
                                let ah = app_actions.clone();
                                let c = ctx_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    open_soundcloud_track_window(&ah, c, url, title);
                                });
                            }
                            TauriAction::Logout => {
                                let new_gen = ctx_actions.bump_auth_profile_gen();
                                cleanup_old_auth_dirs(&ctx_actions.data_dir, new_gen);
                            }
                            TauriAction::ToggleWidget(en) => {
                                let ah = app_actions.clone();
                                let c = ctx_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    set_widget_visible(&ah, &c, en);
                                });
                            }
                            TauriAction::UpdateWidgetTopmost(topmost) => {
                                let ah = app_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    if let Some(w) = ah.get_webview_window("widget") {
                                        let _ = w.set_always_on_top(topmost);
                                        if topmost {
                                            assert_window_topmost(&w);
                                        }
                                    }
                                });
                            }
                            TauriAction::UpdateWindowGlass(en) => {
                                let ah = app_actions.clone();
                                let _ = app_actions.run_on_main_thread(move || {
                                    if let Some(w) = ah.get_webview_window("main") {
                                        apply_window_glass(&w, en);
                                    }
                                });
                            }
                            TauriAction::DragWidget => {
                                if let Some(w) = app_actions.get_webview_window("widget") {
                                    let _ = w.start_dragging();
                                }
                            }
                            TauriAction::OpenExternal(url) => {
                                let _ = open::that(url);
                            }
                            TauriAction::ApplyUpdate {
                                download_url,
                                release_ts,
                            } => {
                                let c = ctx_actions.clone();
                                let ah = app_actions.clone();
                                tauri::async_runtime::spawn(async move {
                                    let tmp_setup =
                                        std::env::temp_dir().join("SoundBridge-Setup-Update.exe");
                                    if let Ok(resp) = c.sc.http().get(&download_url).send().await {
                                        if resp.status().is_success() {
                                            if let Ok(bytes) = resp.bytes().await {
                                                if bytes.len() > 500_000
                                                    && std::fs::write(&tmp_setup, &bytes).is_ok()
                                                {
                                                    c.set_applied_release_ts(release_ts);
                                                    c.persist_last_session();
                                                    IS_QUITTING.store(true, Ordering::SeqCst);
                                                    ALLOW_WIDGET_CLOSE
                                                        .store(true, Ordering::SeqCst);
                                                    let _ = std::process::Command::new(&tmp_setup)
                                                        .spawn();
                                                    c.discord.clear();
                                                    c.bt.shutdown().await;
                                                    ah.exit(0);
                                                    return;
                                                }
                                            }
                                        }
                                    }
                                    let _ = open::that("https://github.com/Sponak/soundbridge-sc/releases/tag/windows-latest");
                                });
                            }
                            TauriAction::RestartApp => {
                                IS_QUITTING.store(true, Ordering::SeqCst);
                                ALLOW_WIDGET_CLOSE.store(true, Ordering::SeqCst);
                                ctx_actions.persist_last_session();
                                app_actions.restart();
                            }
                        }
                    }
                });

                Ok(())
            })
            .run(tauri::generate_context!())
            .expect("error while running SoundBridge (Tauri)");
    }
}

fn resolve_paths(app: &AppHandle) -> (PathBuf, PathBuf, PathBuf) {
    let mut data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("data");
    let mut uploads_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("uploads");

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("public").join("index.html").exists() {
            data_dir = cwd.join("data");
            uploads_dir = cwd.join("uploads");
        } else if let Some(parent) = cwd.parent() {
            if parent.join("public").join("index.html").exists() {
                data_dir = parent.join("data");
                uploads_dir = parent.join("uploads");
            }
        }
    }

    let bt_script = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("lib").join("bt-worker.ps1"))
        .filter(|p| p.exists())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|c| c.join("lib").join("bt-worker.ps1"))
                .filter(|p| p.exists())
        })
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .and_then(|c| c.parent().map(|p| p.join("lib").join("bt-worker.ps1")))
                .filter(|p| p.exists())
        })
        .unwrap_or_else(|| PathBuf::from("lib/bt-worker.ps1"));

    (data_dir, uploads_dir, bt_script)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn run_mobile() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let (data_dir, uploads_dir, bt_script) = resolve_paths(&handle);
            let (tauri_tx, mut tauri_rx) = tokio::sync::mpsc::unbounded_channel::<TauriAction>();
            let ctx = AppContext::new(data_dir, uploads_dir, bt_script, tauri_tx);

            let router = build_router(ctx.clone());
            tauri::async_runtime::block_on(async move {
                if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await {
                    tauri::async_runtime::spawn(async move {
                        let _ = axum::serve(listener, router).await;
                    });
                }
            });

            // Keep action receiver alive on mobile
            tauri::async_runtime::spawn(async move {
                while let Some(_action) = tauri_rx.recv().await {}
            });

            let mobile_url =
                Url::parse(&format!("http://127.0.0.1:{}/mobile?app=android", PORT)).unwrap();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(mobile_url)).build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running SoundBridge Mobile (Tauri)");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    desktop::run_desktop();
    #[cfg(any(target_os = "android", target_os = "ios"))]
    run_mobile();
}
