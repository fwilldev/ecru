//! System notifications when a job ends while the window is hidden or in the background, and a tray
//! icon outside macOS. Closing the window while jobs run hides it instead, so they keep going.
//! macOS has no menu bar item: the Dock icon brings the hidden window back (`RunEvent::Reopen`).
//! All texts come from the frontend (`tray_labels`, from i18n); the tray appears once they arrived.

use std::sync::Mutex;

use serde::Deserialize;
use serde_json::Value;
use tauri::{
    AppHandle, Manager, Runtime, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_notification::NotificationExt;

use crate::{Core, jobs::Phase};

const TRAY: &str = "main";

/// Texts for the tray menu and notifications, set by the frontend from `src/i18n/en.json`.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Labels {
    pub show: String,
    pub quit: String,
    /// `{n}` = running jobs.
    pub running: String,
    pub idle: String,
    pub done_title: String,
    pub failed_title: String,
    /// `{model}`.
    pub done_body: String,
    pub keeps_running_title: String,
    /// `{n}`.
    pub keeps_running_body: String,
}

#[derive(Default)]
pub struct TrayState(pub Mutex<Labels>);

fn labels(app: &AppHandle) -> Labels {
    app.state::<TrayState>().0.lock().unwrap().clone()
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The main window starts hidden behind the small startup window (`splash` in tauri.conf.json):
/// shows it and closes the startup window. Called by the frontend once its first view is ready,
/// and by a timer in `setup` so a stuck frontend never leaves the app invisible.
pub fn app_ready<R: Runtime>(app: &AppHandle<R>) {
    show_main(app);
    if let Some(s) = app.get_webview_window("splash") {
        let _ = s.destroy();
    }
}

/// Upper bound for the startup window, whatever the frontend does.
pub const SPLASH_MAX: std::time::Duration = std::time::Duration::from_secs(15);

fn menu(app: &AppHandle, l: &Labels) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", &l.show, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", &l.quit, true, None::<&str>)?;
    Menu::with_items(app, &[&show, &quit])
}

fn init(app: &AppHandle, l: &Labels) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY)
        .menu(&menu(app, l)?)
        .show_menu_on_left_click(false)
        .tooltip(&l.idle)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// The tray tooltip shows how many jobs run.
pub fn update(app: &AppHandle) {
    let n = app.state::<Core>().jobs.running();
    let l = labels(app);
    let Some(tray) = app.tray_by_id(TRAY) else {
        return;
    };
    let text = if n > 0 {
        l.running.replace("{n}", &n.to_string())
    } else {
        l.idle.clone()
    };
    let _ = tray.set_tooltip(Some(&text));
}

pub fn set_labels(app: &AppHandle, l: Labels) {
    *app.state::<TrayState>().0.lock().unwrap() = l.clone();
    match app.tray_by_id(TRAY) {
        Some(tray) => {
            if let Ok(m) = menu(app, &l) {
                let _ = tray.set_menu(Some(m));
            }
        }
        // No menu bar item on macOS (Fabian: it showed only a count and did nothing useful).
        None if cfg!(target_os = "macos") => {}
        None => {
            if let Err(e) = init(app, &l) {
                log::warn!("tray icon: {e}");
            }
        }
    }
    update(app);
}

#[tauri::command]
pub fn tray_labels(app: AppHandle, labels: Labels) {
    set_labels(&app, labels);
}

fn in_background(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_none_or(|w| !w.is_visible().unwrap_or(false) || !w.is_focused().unwrap_or(false))
}

pub fn notify_finished(app: &AppHandle, phase: Phase, job: &Value) {
    let l = labels(app);
    if phase == Phase::Cancelled || l.done_title.is_empty() || !in_background(app) {
        return;
    }
    let model = job["model"].as_str().unwrap_or_default();
    let (title, body) = match phase {
        Phase::Done => (l.done_title, l.done_body.replace("{model}", model)),
        _ => (
            l.failed_title,
            job["error"]
                .as_str()
                .unwrap_or(model)
                .chars()
                .take(160)
                .collect(),
        ),
    };
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        log::warn!("notification: {e}");
    }
}

/// Close while jobs run → hide; the Dock icon (macOS) or the tray brings the window back.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != "main" {
        return;
    }
    let app = window.app_handle();
    let n = app.state::<Core>().jobs.running();
    if n == 0 {
        return;
    }
    api.prevent_close();
    let _ = window.hide();
    let l = labels(app);
    let _ = app
        .notification()
        .builder()
        .title(l.keeps_running_title)
        .body(l.keeps_running_body.replace("{n}", &n.to_string()))
        .show();
}
