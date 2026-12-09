use futures_util::StreamExt;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter};

pub const GITHUB_REPO: &str = "Abo0odi333/HawazinTime";

pub fn get_local_ips() -> Vec<String> {
    let mut ips = Vec::new();
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        for (_name, ip) in ifaces {
            if let std::net::IpAddr::V4(v4) = ip {
                if !v4.is_loopback() && !v4.is_link_local() {
                    let s = v4.to_string();
                    if !ips.contains(&s) {
                        ips.push(s);
                    }
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".to_string());
    }
    ips
}

pub fn host_name() -> String {
    hostname::get()
        .ok()
        .and_then(|s| s.into_string().ok())
        .unwrap_or_else(|| "HawazinTime-PC".to_string())
}

pub fn cmp_ver(a: &str, b: &str) -> i32 {
    let parse = |s: &str| -> Vec<i32> {
        s.trim()
            .trim_start_matches(['v', 'V'])
            .split('.')
            .map(|p| p.parse::<i32>().unwrap_or(0))
            .collect()
    };
    let pa = parse(a);
    let pb = parse(b);
    let len = pa.len().max(pb.len());
    for i in 0..len {
        let d = pa.get(i).copied().unwrap_or(0) - pb.get(i).copied().unwrap_or(0);
        if d != 0 {
            return d;
        }
    }
    0
}

pub fn cleanup_old_update_files(cur_ver: &str) {
    let dir = std::env::temp_dir();
    if let Ok(rd) = fs::read_dir(&dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name == "hawazintime-updater.bat" || name == "hawazintime-mac-updater.sh" {
                let _ = fs::remove_file(e.path());
                continue;
            }
            let tag = name
                .strip_prefix("HawazinTime-Update-")
                .or_else(|| name.strip_prefix("HawazinTime-Setup-"))
                .or_else(|| name.strip_prefix("HawazinTime-update-"))
                .or_else(|| name.strip_prefix("HawazinTime-macOS-Update-"))
                .or_else(|| name.strip_prefix("HawazinTime-macOS-Setup-"))
                .and_then(|s| {
                    s.strip_suffix(".exe")
                        .or_else(|| s.strip_suffix(".tar.gz"))
                        .or_else(|| s.strip_suffix(".dmg"))
                });
            if let Some(tag) = tag {
                let is_semver = tag.split('.').count() >= 3
                    && tag.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false);
                if is_semver && cmp_ver(tag, cur_ver) > 0 {
                    continue;
                }
                let _ = fs::remove_file(e.path());
            }
        }
    }
}

#[cfg(windows)]
pub fn get_auto_launch() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
        let val: Result<String, _> = key.get_value("HawazinTime");
        return val.map(|s| !s.is_empty()).unwrap_or(false);
    }
    false
}

#[cfg(target_os = "macos")]
fn mac_launch_agent_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join("Library").join("LaunchAgents").join("com.hawazintime.app.plist"))
}

#[cfg(target_os = "macos")]
pub fn get_auto_launch() -> bool {
    mac_launch_agent_path().map(|p| p.exists()).unwrap_or(false)
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn get_auto_launch() -> bool {
    false
}

#[cfg(windows)]
pub fn set_auto_launch(enabled: bool) -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let cmd = format!("\"{}\"", exe.to_string_lossy());
                let _ = key.set_value("HawazinTime", &cmd);
            }
        } else {
            let _ = key.delete_value("HawazinTime");
        }
    }
    get_auto_launch()
}

#[cfg(target_os = "macos")]
pub fn set_auto_launch(enabled: bool) -> bool {
    if let Some(plist) = mac_launch_agent_path() {
        if enabled {
            if let Some(parent) = plist.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(exe) = std::env::current_exe() {
                let exe_s = exe.to_string_lossy();
                let xml = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hawazintime.app</string>
  <key>ProgramArguments</key><array><string>{exe_s}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
"#
                );
                let _ = fs::write(&plist, xml);
            }
        } else {
            let _ = fs::remove_file(&plist);
        }
    }
    get_auto_launch()
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn set_auto_launch(_enabled: bool) -> bool {
    false
}

#[cfg(windows)]
fn hidden_cmd(prog: &str) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let mut c = Command::new(prog);
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

#[cfg(windows)]
pub fn net_get_info() -> Value {
    let ps = r#"$cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1;
if (-not $cfg) { '{}' ; exit }
$ip = ($cfg.IPv4Address | Select-Object -First 1);
$gw = ($cfg.IPv4DefaultGateway | Select-Object -First 1).NextHop;
$iface = Get-NetIPInterface -InterfaceIndex $cfg.InterfaceIndex -AddressFamily IPv4;
$dns = @($cfg.DNSServer.ServerAddresses | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' });
[PSCustomObject]@{
  adapter = $cfg.InterfaceAlias
  ip = $ip.IPAddress
  prefix = [int]$ip.PrefixLength
  gateway = $gw
  dhcp = [string]$iface.Dhcp
  dns = $dns
} | ConvertTo-Json -Compress"#;

    let out = hidden_cmd("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", ps])
        .output();
    match out {
        Ok(o) => {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if let Ok(mut j) = serde_json::from_str::<Value>(&s) {
                if j.get("ip").and_then(|v| v.as_str()).is_some() {
                    if let Some(obj) = j.as_object_mut() {
                        obj.insert("ok".to_string(), Value::Bool(true));
                    }
                    return j;
                }
            }
            json!({"ok": false, "error": "تعذر قراءة إعدادات الشبكة"})
        }
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

#[cfg(not(windows))]
pub fn net_get_info() -> Value {
    let ip = get_local_ips().into_iter().next().unwrap_or_else(|| "127.0.0.1".to_string());
    let mut gw = String::new();
    let mut iface = "Wi-Fi".to_string();
    if let Ok(o) = Command::new("route").args(["-n", "get", "default"]).output() {
        let txt = String::from_utf8_lossy(&o.stdout);
        for line in txt.lines() {
            let l = line.trim();
            if let Some(rest) = l.strip_prefix("gateway:") {
                gw = rest.trim().to_string();
            } else if let Some(rest) = l.strip_prefix("interface:") {
                iface = rest.trim().to_string();
            }
        }
    }
    json!({
        "ok": true,
        "adapter": iface,
        "ip": ip,
        "prefix": 24,
        "gateway": gw,
        "dhcp": "Enabled",
        "dns": []
    })
}

fn prefix_to_mask(prefix: u32) -> String {
    let p = prefix.min(32);
    let mask: u32 = if p == 0 { 0 } else { !0u32 << (32 - p) };
    format!(
        "{}.{}.{}.{}",
        (mask >> 24) & 255,
        (mask >> 16) & 255,
        (mask >> 8) & 255,
        mask & 255
    )
}

#[cfg(windows)]
pub fn net_set_static_ip(opts: &Value) -> Value {
    let adapter = opts.get("adapter").and_then(|v| v.as_str()).unwrap_or("");
    let ip = opts.get("ip").and_then(|v| v.as_str()).unwrap_or("");
    let gw = opts.get("gateway").and_then(|v| v.as_str()).unwrap_or("");
    let prefix = opts.get("prefix").and_then(|v| v.as_u64()).unwrap_or(24) as u32;
    if adapter.is_empty() || ip.is_empty() || gw.is_empty() {
        return json!({"ok": false, "error": "بيانات الشبكة غير مكتملة"});
    }
    let mask = prefix_to_mask(prefix);
    let safe_ad = adapter.replace('\'', "''");
    let cmd = format!(
        "$p = Start-Process netsh -ArgumentList 'interface ip set address name=\"{safe_ad}\" static {ip} {mask} {gw}' -Verb RunAs -Wait -PassThru -ErrorAction Stop; if (-not $p) {{ exit 1 }}; exit $p.ExitCode"
    );
    match hidden_cmd("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", &cmd])
        .status()
    {
        Ok(st) if st.success() => json!({"ok": true}),
        Ok(st) => json!({"ok": false, "error": format!("فشل تثبيت IP (رمز {})", st.code().unwrap_or(-1))}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

#[cfg(not(windows))]
pub fn net_set_static_ip(opts: &Value) -> Value {
    let ip = opts.get("ip").and_then(|v| v.as_str()).unwrap_or("");
    let gw = opts.get("gateway").and_then(|v| v.as_str()).unwrap_or("");
    let prefix = opts.get("prefix").and_then(|v| v.as_u64()).unwrap_or(24) as u32;
    if ip.is_empty() || gw.is_empty() {
        return json!({"ok": false, "error": "بيانات الشبكة غير مكتملة"});
    }
    let mask = prefix_to_mask(prefix);
    let script = format!(
        "do shell script \"networksetup -setmanual 'Wi-Fi' {ip} {mask} {gw}\" with administrator privileges"
    );
    match Command::new("osascript").args(["-e", &script]).status() {
        Ok(st) if st.success() => json!({"ok": true}),
        _ => json!({"ok": false, "error": "يمكنك تثبيت IP الثابت من إعدادات النظام (System Settings → Network)"}),
    }
}

#[cfg(windows)]
pub fn net_set_dhcp(adapter: &str) -> Value {
    if adapter.is_empty() {
        return json!({"ok": false, "error": "اسم المحول غير موجود"});
    }
    let safe_ad = adapter.replace('\'', "''");
    let cmd = format!(
        "$p = Start-Process netsh -ArgumentList 'interface ip set address name=\"{safe_ad}\" dhcp' -Verb RunAs -Wait -PassThru -ErrorAction Stop; if (-not $p) {{ exit 1 }}; exit $p.ExitCode"
    );
    match hidden_cmd("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", &cmd])
        .status()
    {
        Ok(st) if st.success() => json!({"ok": true}),
        Ok(st) => json!({"ok": false, "error": format!("فشل التغيير إلى DHCP (رمز {})", st.code().unwrap_or(-1))}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

#[cfg(not(windows))]
pub fn net_set_dhcp(_adapter: &str) -> Value {
    let script = "do shell script \"networksetup -setdhcp 'Wi-Fi'\" with administrator privileges";
    match Command::new("osascript").args(["-e", script]).status() {
        Ok(st) if st.success() => json!({"ok": true}),
        _ => json!({"ok": false, "error": "يمكنك تفعيل DHCP من إعدادات النظام (System Settings → Network)"}),
    }
}

pub async fn check_update(current: &str) -> Value {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .unwrap_or_default();
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let res = match client
        .get(&url)
        .header("User-Agent", "HawazinTime-Updater")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return json!({"ok": false, "current": current, "error": "تعذر الاتصال بـ GitHub، تأكد من اتصال الإنترنت."}),
    };
    if res.status().as_u16() == 404 {
        return json!({"ok": true, "current": current, "hasUpdate": false, "noRelease": true});
    }
    if !res.status().is_success() {
        return json!({"ok": false, "current": current, "error": format!("تعذر فحص التحديثات ({})", res.status().as_u16())});
    }
    let rel: Value = match res.json().await {
        Ok(v) => v,
        Err(_) => return json!({"ok": false, "current": current, "error": "رد غير صالح من GitHub"}),
    };
    let latest = rel
        .get("tag_name")
        .or_else(|| rel.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches(['v', 'V'])
        .to_string();
    let assets = rel.get("assets").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let find_asset = |pred: &dyn Fn(&str) -> bool| {
        assets.iter().find(|a| {
            let n = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            pred(n)
        })
    };
    #[cfg(target_os = "macos")]
    let exe_asset = find_asset(&|n| n.to_lowercase().ends_with("macos-update.tar.gz"))
        .or_else(|| find_asset(&|n| n.to_lowercase().contains("macos") && n.to_lowercase().ends_with(".dmg")))
        .or_else(|| find_asset(&|n| n.to_lowercase().ends_with(".dmg")));

    #[cfg(not(target_os = "macos"))]
    let exe_asset = find_asset(&|n| n.to_lowercase().ends_with("update.exe"))
        .or_else(|| find_asset(&|n| n.to_lowercase().contains("setup") && n.to_lowercase().ends_with(".exe")))
        .or_else(|| find_asset(&|n| n.to_lowercase().ends_with(".exe")));
    let has_update = !latest.is_empty() && cmp_ver(&latest, current) > 0;
    json!({
        "ok": true,
        "current": current,
        "latest": if latest.is_empty() { current.to_string() } else { latest },
        "hasUpdate": has_update,
        "notes": rel.get("body").and_then(|v| v.as_str()).unwrap_or(""),
        "publishedAt": rel.get("published_at").and_then(|v| v.as_str()).unwrap_or(""),
        "downloadUrl": exe_asset.and_then(|a| a.get("browser_download_url")).and_then(|v| v.as_str()).unwrap_or(""),
        "assetSize": exe_asset.and_then(|a| a.get("size")).and_then(|v| v.as_u64()).unwrap_or(0),
        "htmlUrl": rel.get("html_url").and_then(|v| v.as_str()).unwrap_or("")
    })
}

async fn download_to_file(app: &AppHandle, download_url: &str, dest: &PathBuf) -> Result<(), String> {
    let client = reqwest::Client::new();
    let res = client
        .get(download_url)
        .header("User-Agent", "HawazinTime-Updater")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("تعذر تحميل التحديث ({})", res.status().as_u16()));
    }
    let total = res.content_length().unwrap_or(0);
    let part = dest.with_extension("part");
    let res_dl: Result<(), String> = async {
        let mut out = fs::File::create(&part).map_err(|e| e.to_string())?;
        let mut stream = res.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut last_pct: i64 = -1;
        while let Some(chunk) = stream.next().await {
            let data = chunk.map_err(|e| e.to_string())?;
            out.write_all(&data).map_err(|e| e.to_string())?;
            downloaded += data.len() as u64;
            let pct = if total > 0 {
                ((downloaded * 100) / total).min(100) as i64
            } else {
                0
            };
            if pct != last_pct {
                last_pct = pct;
                let _ = app.emit("update:progress", json!({"pct": pct, "downloaded": downloaded, "total": total}));
            }
        }
        out.flush().map_err(|e| e.to_string())?;
        drop(out);
        if total > 0 && downloaded < total {
            return Err("التحميل غير مكتمل، حاول مرة أخرى".to_string());
        }
        if dest.exists() {
            let _ = fs::remove_file(dest);
        }
        fs::rename(&part, dest).map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    if res_dl.is_err() {
        let _ = fs::remove_file(&part);
    }
    res_dl
}

#[cfg(windows)]
pub fn launch_installer_exe(exe_path: &str, silent_update: bool) -> Result<(), String> {
    if silent_update {
        hidden_cmd("cmd.exe")
            .args(["/c", "start", "", exe_path, "/SILENT"])
            .spawn()
            .map_err(|e| e.to_string())?;
    } else {
        hidden_cmd("cmd.exe")
            .args(["/c", "start", "", exe_path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn launch_installer_exe(pkg_path: &str, _silent_update: bool) -> Result<(), String> {
    if pkg_path.to_lowercase().ends_with(".tar.gz") {
        // Detect running .app bundle path or default to /Applications/HawazinTime.app
        let mut dest_app = PathBuf::from("/Applications/HawazinTime.app");
        if let Ok(exe) = std::env::current_exe() {
            for anc in exe.ancestors() {
                if anc.extension().and_then(|s| s.to_str()) == Some("app") {
                    dest_app = anc.to_path_buf();
                    break;
                }
            }
        }
        let dest_str = dest_app.to_string_lossy().to_string();
        let sh_path = std::env::temp_dir().join("hawazintime-mac-updater.sh");
        let sh = format!(
            r#"#!/bin/sh
sleep 1.5
TMPDIR_EX="$(mktemp -d)"
tar -xzf "{pkg_path}" -C "$TMPDIR_EX"
NEW_APP="$(find "$TMPDIR_EX" -maxdepth 2 -name "*.app" -print -quit)"
if [ -n "$NEW_APP" ]; then
  rm -rf "{dest_str}"
  mv "$NEW_APP" "{dest_str}"
  xattr -dr com.apple.quarantine "{dest_str}" 2>/dev/null || true
  open "{dest_str}"
fi
rm -rf "$TMPDIR_EX" "{pkg_path}"
"#
        );
        fs::write(&sh_path, sh).map_err(|e| e.to_string())?;
        Command::new("/bin/sh")
            .arg(&sh_path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    Command::new("open")
        .arg(pkg_path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn launch_installer_exe(pkg_path: &str, _silent_update: bool) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(pkg_path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn update_ext(url: &str) -> &'static str {
    let l = url.to_lowercase();
    if l.ends_with(".tar.gz") {
        ".tar.gz"
    } else if l.ends_with(".dmg") {
        ".dmg"
    } else {
        ".exe"
    }
}

fn update_prefix(url: &str) -> &'static str {
    let l = url.to_lowercase();
    if l.ends_with("macos-update.tar.gz") {
        "HawazinTime-macOS-Update-"
    } else if l.ends_with(".dmg") {
        "HawazinTime-macOS-Setup-"
    } else if l.ends_with("update.exe") {
        "HawazinTime-Update-"
    } else {
        "HawazinTime-Setup-"
    }
}

pub async fn download_update_only(app: &AppHandle, download_url: &str, version: &str) -> Value {
    if download_url.is_empty() {
        return json!({"ok": false, "error": "رابط التحميل غير متوفر"});
    }
    let prefix = update_prefix(download_url);
    let ext = update_ext(download_url);
    let clean_ver: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-')
        .collect();
    let tag = if clean_ver.is_empty() { "latest" } else { &clean_ver };
    let tmp_exe = std::env::temp_dir().join(format!("{prefix}{tag}{ext}"));
    if tmp_exe.exists() && fs::metadata(&tmp_exe).map(|m| m.len() > 200_000).unwrap_or(false) {
        return json!({"ok": true, "filePath": tmp_exe.to_string_lossy(), "version": version});
    }
    match download_to_file(app, download_url, &tmp_exe).await {
        Ok(()) => json!({"ok": true, "filePath": tmp_exe.to_string_lossy(), "version": version}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

pub async fn install_update(app: &AppHandle, download_url: &str) -> Value {
    if download_url.is_empty() {
        return json!({"ok": false, "error": "رابط التحميل غير متوفر"});
    }
    let is_update = download_url.to_lowercase().ends_with("update.exe")
        || download_url.to_lowercase().ends_with("macos-update.tar.gz");
    let prefix = update_prefix(download_url);
    let ext = update_ext(download_url);
    let tmp_exe = std::env::temp_dir().join(format!("{prefix}{}{ext}", crate::logic::now_ms()));
    if let Err(e) = download_to_file(app, download_url, &tmp_exe).await {
        return json!({"ok": false, "error": e});
    }
    let path_str = tmp_exe.to_string_lossy().to_string();
    if let Err(e) = launch_installer_exe(&path_str, is_update) {
        return json!({"ok": false, "error": e});
    }
    let app_clone = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        app_clone.exit(0);
    });
    json!({"ok": true, "restarting": true})
}
