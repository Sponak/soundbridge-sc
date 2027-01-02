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
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    fn ensure_window_topmost_if_needed(hwnd: isize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, IsWindowVisible, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_TOPMOST,
        };
        if hwnd == 0 {
            return;
        }
        unsafe {
            if IsWindowVisible(hwnd as _) == 0 {
                return;
            }
            let ex = GetWindowLongPtrW(hwnd as _, GWL_EXSTYLE);
            if (ex & (WS_EX_TOPMOST as isize)) == 0 {
                SetWindowPos(
                    hwnd as _,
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
    fn ensure_window_topmost_if_needed(_hwnd: isize) {}

    /// Pure Win32 hit-test with ZERO UI-thread dispatches.
    /// Returns Some((inside_window, in_interactive_region, lbtn_down)), or None if hidden/unavailable.
    #[cfg(windows)]
    fn widget_cursor_hit_state_hwnd(
        hwnd: isize,
        scale: f64,
        regions: &[models::WidgetHitRect],
    ) -> Option<(bool, bool, bool)> {
        use windows_sys::Win32::Foundation::{POINT, RECT};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetWindowRect, IsWindowVisible,
        };

        if hwnd == 0 {
            return None;
        }
        let mut pt = POINT { x: 0, y: 0 };
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        unsafe {
            if IsWindowVisible(hwnd as _) == 0 {
                return None;
            }
            if GetCursorPos(&mut pt) == 0 || GetWindowRect(hwnd as _, &mut rect) == 0 {
                return None;
            }
            let lbtn_down = (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0;
            let inside_win =
                pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom;
            if !inside_win {
                return Some((false, false, lbtn_down));
            }
            if regions.is_empty() {
                return Some((true, true, lbtn_down));
            }
            let sf = scale.max(0.5);
            let lx = (pt.x - rect.left) as f64 / sf;
            let ly = (pt.y - rect.top) as f64 / sf;
            let pad = 3.0;
            let hit = regions.iter().any(|r| {
                r.w > 0.0
                    && r.h > 0.0
                    && lx >= (r.x - pad)
                    && lx <= (r.x + r.w + pad)
                    && ly >= (r.y - pad)
                    && ly <= (r.y + r.h + pad)
            });
            Some((true, hit, lbtn_down))
        }
    }

    #[cfg(not(windows))]
    fn widget_cursor_hit_state_hwnd(
        _hwnd: isize,
        _scale: f64,
        _regions: &[models::WidgetHitRect],
    ) -> Option<(bool, bool, bool)> {
        Some((true, true, false))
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

                #[cfg(windows)]
                let widget_hwnd: isize = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                #[cfg(not(windows))]
                let widget_hwnd: isize = 0;
                let widget_scale = Arc::new(AtomicU64::new(
                    win.scale_factor().unwrap_or(scale).to_bits(),
                ));
                let widget_alive = Arc::new(AtomicBool::new(true));

                let ctx_ev = ctx.clone();
                let win_ev = win.clone();
                let scale_ev = widget_scale.clone();
                let alive_ev = widget_alive.clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if !IS_QUITTING.load(Ordering::SeqCst)
                            && !ALLOW_WIDGET_CLOSE.load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                        }
                    }
                    WindowEvent::Destroyed => {
                        alive_ev.store(false, Ordering::SeqCst);
                    }
                    WindowEvent::Moved(PhysicalPosition { x, y }) => {
                        ctx_ev.set_widget_pos(*x, *y);
                    }
                    WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                        scale_ev.store(scale_factor.to_bits(), Ordering::Relaxed);
                    }
                    WindowEvent::Focused(false) => {
                        if ctx_ev.get_widget_always_on_top() {
                            assert_window_topmost(&win_ev);
                        }
                    }
                    _ => {}
                });

                let app_ct = app.clone();
                let ctx_ct = ctx.clone();
                let scale_ct = widget_scale.clone();
                let alive_ct = widget_alive.clone();
                tauri::async_runtime::spawn(async move {
                    let mut last_ignored: Option<bool> = None;
                    let mut sleep_ms: u64 = 75;
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(sleep_ms)).await;
                        if !alive_ct.load(Ordering::Relaxed) {
                            break;
                        }
                        if !ctx_ct.get_widget_click_through() {
                            if last_ignored != Some(false) {
                                if let Some(w) = app_ct.get_webview_window("widget") {
                                    let _ = w.set_ignore_cursor_events(false);
                                }
                                last_ignored = Some(false);
                            }
                            sleep_ms = 200;
                            continue;
                        }
                        let regions = ctx_ct.get_widget_hit_regions();
                        let sf = f64::from_bits(scale_ct.load(Ordering::Relaxed));
                        let Some((inside_win, in_interactive, lbtn_down)) =
                            widget_cursor_hit_state_hwnd(widget_hwnd, sf, &regions)
                        else {
                            sleep_ms = 200;
                            continue;
                        };
                        sleep_ms = if inside_win { 40 } else { 90 };
                        let should_ignore = if last_ignored == Some(false) && lbtn_down {
                            false
                        } else {
                            !in_interactive
                        };
                        if last_ignored != Some(should_ignore) {
                            if let Some(w) = app_ct.get_webview_window("widget") {
                                let _ = w.set_ignore_cursor_events(should_ignore);
                            }
                            last_ignored = Some(should_ignore);
                        }
                    }
                });

                let ctx_timer = ctx.clone();
                let alive_timer = widget_alive.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
                        if !alive_timer.load(Ordering::Relaxed) {
                            break;
                        }
                        if ctx_timer.get_widget_always_on_top() {
                            ensure_window_topmost_if_needed(widget_hwnd);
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

        let Ok(win) = WebviewWindowBuilder::new(app, "sc-track-page", WebviewUrl::External(parsed))
            .title(&win_title)
            .inner_size(940.0, 680.0)
            .center()
            .additional_browser_args(WEBVIEW_ARGS)
            .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Allow)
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

    fn is_soundcloud_logged_in_url(url: &Url) -> bool {
        let host = url.host_str().unwrap_or("").to_lowercase();
        if host != "soundcloud.com" && host != "www.soundcloud.com" && host != "m.soundcloud.com" {
            return false;
        }
        let path = url.path().to_lowercase();
        if path.starts_with("/signin")
            || path.starts_with("/signup")
            || path.starts_with("/login")
            || path.starts_with("/connect")
            || path.starts_with("/oauth")
            || path.starts_with("/logout")
            || path.starts_with("/terms")
            || path.starts_with("/pages")
            || path.starts_with("/imprint")
        {
            return false;
        }
        true
    }

    async fn check_soundcloud_login_cookie(
        app: AppHandle,
        ctx: Arc<AppContext>,
        settled: Option<Arc<AtomicBool>>,
        close_login_win: bool,
    ) -> bool {
        if let Some(ref s) = settled {
            if s.load(Ordering::SeqCst) {
                return false;
            }
        }
        let sc_url = Url::parse("https://soundcloud.com").unwrap();
        let target_win = app
            .get_webview_window("sc-login")
            .or_else(|| app.get_webview_window("main"));
        let Some(w) = target_win else {
            return false;
        };
        let Ok(cookies) = w.cookies_for_url(sc_url) else {
            return false;
        };
        let Some(tok) = cookies
            .into_iter()
            .find(|c| c.name() == "oauth_token" && c.value().len() > 10)
            .map(|c| c.value().to_string())
        else {
            return false;
        };

        if let Some(ref s) = settled {
            if s.swap(true, Ordering::SeqCst) {
                return false;
            }
        }

        ctx.sc.save_auth(Some(tok), None);
        if close_login_win {
            if let Some(lw) = app.get_webview_window("sc-login") {
                let _ = lw.destroy();
            }
        }
        let user = ctx.sc.get_me(true).await.ok().flatten();
        if user.is_some() {
            ctx.state.lock().unwrap().sc_user = user;
            ctx.broadcast_state(Some(json!({ "kind": "auth" })));
            true
        } else {
            ctx.sc.save_auth(None, None);
            if let Some(ref s) = settled {
                s.store(false, Ordering::SeqCst);
            }
            false
        }
    }

    fn open_soundcloud_login(app: &AppHandle, ctx: Arc<AppContext>) {
        if let Some(w) = app.get_webview_window("sc-login") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            return;
        }

        let signin_url = Url::parse("https://soundcloud.com/signin").unwrap();
        let settled = Arc::new(AtomicBool::new(false));
        let last_check_ms = Arc::new(AtomicU64::new(0));

        let app_pl = app.clone();
        let ctx_pl = ctx.clone();
        let settled_pl = settled.clone();
        let last_pl = last_check_ms.clone();

        let app_title = app.clone();
        let ctx_title = ctx.clone();
        let settled_title = settled.clone();
        let last_title = last_check_ms.clone();

        // IMPORTANT:
        // 1. Share the main WebView2 environment (same WEBVIEW_ARGS, NO separate data_directory)
        //    so opening login does NOT spawn a second Chromium/GPU/Network process tree (prevents PC freezes!).
        // 2. Enable NewWindowResponse::Allow so OAuth popups (Apple, Facebook, etc.) work instead of being silently dropped by wry!
        // 3. NEVER poll cookies_for_url() on a timer while the user is typing — wry's cookies_for_url runs wait_with_pump()
        //    on the Win32 UI thread, which breaks keyboard focus and freezes email input!
        let Ok(win) = WebviewWindowBuilder::new(app, "sc-login", WebviewUrl::External(signin_url))
            .title("Вход в SoundCloud — SoundBridge")
            .inner_size(640.0, 760.0)
            .center()
            .additional_browser_args(WEBVIEW_ARGS)
            .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Allow)
            .on_page_load(move |_wv, payload| {
                if payload.event() != tauri::webview::PageLoadEvent::Finished {
                    return;
                }
                if settled_pl.load(Ordering::SeqCst) {
                    return;
                }
                if is_soundcloud_logged_in_url(payload.url()) {
                    let now_ms = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    last_pl.store(now_ms, Ordering::Relaxed);
                    let ah = app_pl.clone();
                    let c = ctx_pl.clone();
                    let s = settled_pl.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                        let _ = check_soundcloud_login_cookie(ah, c, Some(s), true).await;
                    });
                }
            })
            .on_document_title_changed(move |wv, _title| {
                if settled_title.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(cur_url) = wv.url() else {
                    return;
                };
                if !is_soundcloud_logged_in_url(&cur_url) {
                    return;
                }
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let prev = last_title.load(Ordering::Relaxed);
                if now_ms.saturating_sub(prev) < 2500 {
                    return;
                }
                last_title.store(now_ms, Ordering::Relaxed);
                let ah = app_title.clone();
                let c = ctx_title.clone();
                let s = settled_title.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                    let _ = check_soundcloud_login_cookie(ah, c, Some(s), true).await;
                });
            })
            .build()
        else {
            return;
        };

        let app_close = app.clone();
        let ctx_close = ctx.clone();
        let settled_close = settled.clone();
        win.on_window_event(move |ev| {
            if let WindowEvent::Destroyed = ev {
                if !settled_close.load(Ordering::SeqCst) {
                    // One final non-blocking check on the shared cookie jar after closing login window!
                    let ah = app_close.clone();
                    let c = ctx_close.clone();
                    let s = settled_close.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                        let _ = check_soundcloud_login_cookie(ah, c, Some(s), false).await;
                    });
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

    fn cleanup_legacy_auth_dirs(data_dir: &PathBuf) {
        if let Ok(rd) = std::fs::read_dir(data_dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if name.starts_with("sc-auth-webview") {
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
                cleanup_legacy_auth_dirs(&data_dir);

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
                            TauriAction::CheckLogin(reply_tx) => {
                                let ah = app_actions.clone();
                                let c = ctx_actions.clone();
                                tauri::async_runtime::spawn(async move {
                                    let ok = check_soundcloud_login_cookie(ah, c, None, true).await;
                                    let _ = reply_tx.send(ok);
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
                                let ah = app_actions.clone();
                                tauri::async_runtime::spawn(async move {
                                    if let Some(lw) = ah.get_webview_window("sc-login") {
                                        let _ = lw.destroy();
                                    }
                                    if let Some(w) = ah.get_webview_window("main") {
                                        for origin in [
                                            "https://soundcloud.com",
                                            "https://secure.soundcloud.com",
                                        ] {
                                            if let Ok(u) = Url::parse(origin) {
                                                if let Ok(cookies) = w.cookies_for_url(u) {
                                                    for c in cookies {
                                                        let _ = w.delete_cookie(c);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                });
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
