use serde::Serialize;
use tauri::{AppHandle, Manager};

// For contributors: Change links if you are touching the updater code, then change em back before PR
const REPO: &str = "MalikHw/Cheslan";
const WIN_URL: &str = "https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-x64-setup.exe";
const MAC_URL: &str = "https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-universal.dmg";

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub os: String,
    pub release_url: String,
}

fn norm(v: &str) -> &str {
    v.trim().trim_start_matches(|c| c == 'v' || c == 'V')
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("ChesLan/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_app_info(app: AppHandle) -> (String, String) {
    (app.package_info().version.to_string(), std::env::consts::OS.to_string())
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let os = std::env::consts::OS.to_string();
    if os == "android" {
        return Err("Updates are not handled on Android.".into());
    }
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let json: serde_json::Value = client()?
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Update check failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?;
    let tag = json["tag_name"].as_str().ok_or("No release tag found.")?.to_string();
    Ok(UpdateInfo {
        available: norm(&tag) != norm(&current),
        release_url: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        latest: tag,
        current,
        os,
    })
}

async fn download(url: &str, dest: &std::path::Path) -> Result<(), String> {
    let bytes = client()?
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Download failed: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    std::fs::write(dest, &bytes).map_err(|e| format!("Could not save update: {e}"))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, release_url: String) -> Result<(), String> {
    match std::env::consts::OS {
        "windows" => {
            let dest = std::env::temp_dir().join("ChesLan-x64-setup.exe");
            download(WIN_URL, &dest).await?;
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const DETACHED_PROCESS: u32 = 0x0000_0008;
                const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
                std::process::Command::new(&dest)
                    .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
                    .spawn()
                    .map_err(|e| format!("Could not start installer: {e}"))?;
            }
            app.exit(0);
            Ok(())
        }
        "macos" => {
            let dir = app.path().download_dir().unwrap_or_else(|_| std::env::temp_dir());
            let dest = dir.join("ChesLan-universal.dmg");
            download(MAC_URL, &dest).await?;
            std::process::Command::new("open")
                .arg(&dest)
                .spawn()
                .map_err(|e| format!("Could not open the dmg: {e}"))?;
            Ok(())
        }
        "linux" => {
            if !release_url.starts_with(&format!("https://github.com/{REPO}/releases/")) {
                return Err("Invalid release URL.".into());
            }
            std::process::Command::new("xdg-open")
                .arg(&release_url)
                .spawn()
                .map_err(|e| format!("Could not open the browser: {e}"))?;
            Ok(())
        }
        _ => Ok(()),
    }
}