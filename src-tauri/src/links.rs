const ALLOWED: &[&str] = &[
    "https://github.com/MalikHw/Cheslan/issues",
    "https://malikhw.me/cheslan",
]; // opsec :3

#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    if !ALLOWED.contains(&url.as_str()) {
        return Err("Link not allowed.".into());
    }
    open_in_browser(&url)
}

#[cfg(target_os = "windows")]
fn open_in_browser(url: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

#[cfg(target_os = "macos")]
fn open_in_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

#[cfg(target_os = "linux")]
fn open_in_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn open_in_browser(_url: &str) -> Result<(), String> {
    Err("Opening links is not supported here.".into())
}