use crate::db::{data_dir, read_connect_cfg, write_connect_cfg};
use crate::logic::now_ms;
use crate::system::{get_local_ips, host_name};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
pub const CLOUDFLARED_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub const CLOUDFLARED_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz";

#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
pub const CLOUDFLARED_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz";

#[cfg(all(not(windows), not(target_os = "macos")))]
pub const CLOUDFLARED_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64";

pub struct VnetState {
    pub running: bool,
    pub downloading: bool,
    pub dl_pct: i64,
    pub error: String,
    pub tunnel_url: String,
    pub my_ip: String,
    pub peers: Vec<Value>,
    pub host_reachable: bool,
    pub host_name: String,
    pub proc: Option<Child>,
    pub gen: u64,
    pub polling: bool,
    pub connecting: bool,
    pub fail_counts: HashMap<String, u32>,
    pub p2p_peers: HashMap<String, Value>,
    pub app: Option<AppHandle>,
}

pub static VNET_STATE: Lazy<Mutex<VnetState>> = Lazy::new(|| {
    Mutex::new(VnetState {
        running: false,
        downloading: false,
        dl_pct: 0,
        error: String::new(),
        tunnel_url: String::new(),
        my_ip: String::new(),
        peers: Vec::new(),
        host_reachable: false,
        host_name: String::new(),
        proc: None,
        gen: 0,
        polling: false,
        connecting: false,
        fail_counts: HashMap::new(),
        p2p_peers: HashMap::new(),
        app: None,
    })
});

pub fn record_p2p_peer(mut peer: Value) {
    let cid = peer.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if cid.is_empty() {
        return;
    }
    let left = peer.get("left").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Ok(mut st) = VNET_STATE.lock() {
        if left {
            st.p2p_peers.remove(&cid);
            st.peers.retain(|p| p.get("clientId").and_then(|v| v.as_str()) != Some(&cid));
        } else {
            peer["p2pAt"] = json!(now_ms());
            st.p2p_peers.insert(cid.clone(), peer);
        }
    }
}

pub fn set_app_handle(app: AppHandle) {
    if let Ok(mut st) = VNET_STATE.lock() {
        st.app = Some(app);
    }
}

pub fn cf_exe_path() -> PathBuf {
    #[cfg(windows)]
    {
        data_dir().join("cloudflared.exe")
    }
    #[cfg(not(windows))]
    {
        data_dir().join("cloudflared")
    }
}

pub fn norm_ip(ip: &str) -> String {
    ip.trim().trim_start_matches("::ffff:").to_lowercase()
}

pub fn vnet_virtual_ip(client_id: &str) -> String {
    let mut h = Sha256::new();
    h.update(format!("ht-vip:{client_id}").as_bytes());
    let d = h.finalize();
    format!("10.88.{}.{}", (d[0] as u16 % 250) + 1, (d[1] as u16 % 250) + 2)
}

pub fn vnet_topic(name: &str) -> String {
    let mut h = Sha256::new();
    h.update(format!("ht-topic:{}", name.trim().to_lowercase()).as_bytes());
    let hex: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    format!("htv2-{}", &hex[..24])
}

pub fn vnet_secret_hash(name: &str, secret: &str) -> String {
    let mut h = Sha256::new();
    h.update(format!("{}:{}", name.trim().to_lowercase(), secret.trim()).as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn vnet_key(name: &str, secret: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(format!("ht-key:{}:{}", name.trim().to_lowercase(), secret.trim()).as_bytes());
    let d = h.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&d);
    out
}

pub fn vnet_encrypt(obj: &Value, name: &str, secret: &str) -> Result<String, String> {
    let key = vnet_key(name, secret);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);
    let plain = serde_json::to_vec(obj).map_err(|e| e.to_string())?;
    // aes_gcm appends 16-byte tag at the end; our JS wire format is [12B IV][16B TAG][CIPHERTEXT]
    let ct_and_tag = cipher.encrypt(nonce, plain.as_slice()).map_err(|e| e.to_string())?;
    let split = ct_and_tag.len() - 16;
    let (ct, tag) = ct_and_tag.split_at(split);
    let mut combined = Vec::with_capacity(12 + 16 + ct.len());
    combined.extend_from_slice(&iv);
    combined.extend_from_slice(tag);
    combined.extend_from_slice(ct);
    Ok(base64::engine::general_purpose::STANDARD.encode(combined))
}

pub fn vnet_decrypt(b64: &str, name: &str, secret: &str) -> Result<Value, String> {
    let buf = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| e.to_string())?;
    if buf.len() < 29 {
        return Err("too short".into());
    }
    let iv = &buf[0..12];
    let tag = &buf[12..28];
    let ct = &buf[28..];
    let mut ct_and_tag = Vec::with_capacity(ct.len() + 16);
    ct_and_tag.extend_from_slice(ct);
    ct_and_tag.extend_from_slice(tag);
    let key = vnet_key(name, secret);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(iv), ct_and_tag.as_slice())
        .map_err(|_| "decrypt failed".to_string())?;
    serde_json::from_slice(&plain).map_err(|e| e.to_string())
}

pub fn is_vnet_kicked(hostname: &str, ip: &str) -> bool {
    let c = read_connect_cfg();
    let kicked = c.pointer("/vnet/kicked").and_then(|v| v.as_array());
    let Some(list) = kicked else {
        return false;
    };
    let h = hostname.trim().to_lowercase();
    let nip = norm_ip(ip);
    list.iter().any(|k| {
        let kh = k.get("hostname").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let ki = k.get("ip").and_then(|v| v.as_str()).unwrap_or("");
        (!h.is_empty() && !kh.is_empty() && kh == h) || (!nip.is_empty() && !ki.is_empty() && norm_ip(ki) == nip)
    })
}

async fn ensure_cloudflared() -> bool {
    let path = cf_exe_path();
    if path.exists() && fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        return true;
    }
    let app_opt = {
        let Ok(mut st) = VNET_STATE.lock() else {
            return false;
        };
        if st.downloading {
            return false;
        }
        st.downloading = true;
        st.dl_pct = 0;
        st.app.clone()
    };
    let tmp = path.with_extension("exe.tmp");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .unwrap_or_default();
    let res = match client.get(CLOUDFLARED_URL).header("User-Agent", "HawazinTime").send().await {
        Ok(r) if r.status().is_success() => r,
        _ => {
            if let Ok(mut st) = VNET_STATE.lock() {
                st.downloading = false;
                st.error = "تعذر تحميل مكون النفق السحابي".into();
            }
            return false;
        }
    };
    let total = res.content_length().unwrap_or(0);
    let mut out = match fs::File::create(&tmp) {
        Ok(f) => f,
        Err(e) => {
            if let Ok(mut st) = VNET_STATE.lock() {
                st.downloading = false;
                st.error = e.to_string();
            }
            return false;
        }
    };
    let mut stream = res.bytes_stream();
    let mut got: u64 = 0;
    let mut last_pct: i64 = -1;
    while let Some(chunk) = stream.next().await {
        let Ok(data) = chunk else {
            let _ = fs::remove_file(&tmp);
            if let Ok(mut st) = VNET_STATE.lock() {
                st.downloading = false;
            }
            return false;
        };
        if out.write_all(&data).is_err() {
            let _ = fs::remove_file(&tmp);
            if let Ok(mut st) = VNET_STATE.lock() {
                st.downloading = false;
            }
            return false;
        }
        got += data.len() as u64;
        let pct = if total > 0 { ((got * 99) / total).min(99) as i64 } else { 50 };
        if pct != last_pct {
            last_pct = pct;
            if let Ok(mut st) = VNET_STATE.lock() {
                st.dl_pct = pct;
            }
            if let Some(ref app) = app_opt {
                let _ = app.emit("vnet:progress", json!({"pct": pct, "downloading": true}));
            }
        }
    }
    let _ = out.flush();
    drop(out);
    #[cfg(target_os = "macos")]
    {
        let dir = data_dir();
        let _ = Command::new("/usr/bin/tar")
            .args(["-xzf", &tmp.to_string_lossy(), "-C", &dir.to_string_lossy()])
            .status();
        let _ = fs::remove_file(&tmp);
        let _ = Command::new("/bin/chmod")
            .args(["+x", &path.to_string_lossy()])
            .status();
        let _ = Command::new("/usr/bin/xattr")
            .args(["-d", "com.apple.quarantine", &path.to_string_lossy()])
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = fs::rename(&tmp, &path);
    }
    if let Ok(mut st) = VNET_STATE.lock() {
        st.downloading = false;
        st.dl_pct = 100;
    }
    if let Some(ref app) = app_opt {
        let _ = app.emit("vnet:progress", json!({"pct": 100, "downloading": false}));
    }
    true
}

async fn spawn_cloudflared_tunnel() -> Result<String, String> {
    if !ensure_cloudflared().await {
        return Err("تعذر تجهيز مكون النفق السحابي".into());
    }
    if let Ok(mut st) = VNET_STATE.lock() {
        if let Some(mut p) = st.proc.take() {
            let _ = p.kill();
        }
    }
    let mut cmd = Command::new(cf_exe_path());
    cmd.args(["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:47821"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let stderr = child.stderr.take();
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    if let Some(err_pipe) = stderr {
        std::thread::spawn(move || {
            let mut tx_opt = Some(tx);
            let reader = BufReader::new(err_pipe);
            for line in reader.lines().flatten() {
                if let Some(start) = line.find("https://") {
                    let rest = &line[start..];
                    let url: String = rest
                        .chars()
                        .take_while(|c| !c.is_whitespace() && *c != '|')
                        .collect();
                    if url.contains(".trycloudflare.com") {
                        if let Some(tx) = tx_opt.take() {
                            let _ = tx.send(url);
                        }
                    }
                }
            }
        });
    }
    if let Ok(mut st) = VNET_STATE.lock() {
        st.proc = Some(child);
    }
    match tokio::time::timeout(std::time::Duration::from_secs(30), rx).await {
        Ok(Ok(url)) => {
            if let Ok(mut st) = VNET_STATE.lock() {
                st.tunnel_url = url.clone();
            }
            Ok(url)
        }
        _ => Err("انتهت مهلة إنشاء النفق السحابي".into()),
    }
}

async fn publish_vnet_msg(name: &str, secret: &str, obj: &Value) -> Result<(), String> {
    let topic = vnet_topic(name);
    let body = vnet_encrypt(obj, name, secret)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post(format!("https://ntfy.sh/{topic}"))
        .header("Cache", "yes")
        .header("User-Agent", "HawazinTime-VNet")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("تعذر نشر بيانات الشبكة ({})", res.status().as_u16()));
    }
    Ok(())
}

pub async fn publish_self_presence(vnet_cfg: &Value) -> Result<(), String> {
    let name = vnet_cfg.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let secret = vnet_cfg.get("secret").and_then(|v| v.as_str()).unwrap_or("");
    if name.is_empty() || secret.is_empty() {
        return Ok(());
    }
    let c = read_connect_cfg();
    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let mode = vnet_cfg.get("mode").and_then(|v| v.as_str()).unwrap_or("join");
    let url = VNET_STATE.lock().map(|s| s.tunnel_url.clone()).unwrap_or_default();
    let mut payload = json!({
        "type": "node",
        "clientId": cid,
        "hostname": host_name(),
        "ip": vnet_virtual_ip(cid),
        "lanIps": get_local_ips(),
        "url": url,
        "role": if mode == "host" { "host" } else { "join" },
        "ts": now_ms()
    });
    if mode == "host" {
        if let Some(k) = vnet_cfg.get("kicked") {
            payload["kicked"] = k.clone();
        }
    }
    publish_vnet_msg(name, secret, &payload).await
}

pub async fn publish_self_leave(vnet_cfg: &Value) {
    let name = vnet_cfg.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let secret = vnet_cfg.get("secret").and_then(|v| v.as_str()).unwrap_or("");
    if name.is_empty() || secret.is_empty() {
        return;
    }
    let c = read_connect_cfg();
    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let _ = publish_vnet_msg(
        name,
        secret,
        &json!({"type": "leave", "clientId": cid, "hostname": host_name(), "ts": now_ms()}),
    )
    .await;
}

pub async fn fetch_vnet_mesh(vnet_cfg: &Value) -> Value {
    let name = vnet_cfg.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let secret = vnet_cfg.get("secret").and_then(|v| v.as_str()).unwrap_or("");
    let topic = vnet_topic(name);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(7))
        .build()
        .unwrap_or_default();
    let res = match client
        .get(format!("https://ntfy.sh/{topic}/json?poll=1&since=45m"))
        .header("User-Agent", "HawazinTime-VNet")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return json!({"ok": false, "error": format!("تعذر الوصول لخادم الربط ({})", r.status().as_u16())}),
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    let server_now = res
        .headers()
        .get("date")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| chrono::DateTime::parse_from_rfc2822(s).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or_else(now_ms);
    let text = res.text().await.unwrap_or_default();
    let mut msgs: Vec<(String, i64)> = Vec::new();
    for ln in text.lines() {
        if let Ok(j) = serde_json::from_str::<Value>(ln) {
            if j.get("event").and_then(|v| v.as_str()) == Some("message") {
                if let Some(m) = j.get("message").and_then(|v| v.as_str()) {
                    let srv_ts = j.get("time").and_then(|v| v.as_i64()).unwrap_or(0) * 1000;
                    msgs.push((m.to_string(), srv_ts));
                }
            }
        }
    }
    if msgs.is_empty() {
        return json!({"ok": false, "empty": true, "error": "اسم الشبكة غير موجود أو لا يوجد أجهزة متصلة بها حالياً"});
    }
    let mut by_id: HashMap<String, Value> = HashMap::new();
    let mut kicked_list: Vec<Value> = Vec::new();
    let mut host_ts = 0i64;
    let mut dec_ok = 0usize;
    let mut dec_fail = 0usize;
    for (raw, srv_ts) in msgs {
        match vnet_decrypt(&raw, name, secret) {
            Ok(dec) => {
                dec_ok += 1;
                let ts = if srv_ts > 0 { srv_ts } else { dec.get("ts").and_then(|v| v.as_i64()).unwrap_or(0) };
                let cid = dec
                    .get("clientId")
                    .or_else(|| dec.get("hostId"))
                    .or_else(|| dec.get("hostname"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if cid.is_empty() {
                    continue;
                }
                let prev_ts = by_id.get(&cid).and_then(|v| v.get("ts")).and_then(|v| v.as_i64()).unwrap_or(-1);
                if ts >= prev_ts {
                    if dec.get("type").and_then(|v| v.as_str()) == Some("leave") {
                        by_id.insert(cid.clone(), json!({"clientId": cid, "left": true, "ts": ts}));
                    } else {
                        let role = dec.get("role").and_then(|v| v.as_str()).unwrap_or("");
                        by_id.insert(
                            cid.clone(),
                            json!({
                                "clientId": cid,
                                "hostname": dec.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز"),
                                "ipv4": dec.get("ip").and_then(|v| v.as_str()).unwrap_or("-"),
                                "url": dec.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                                "isHost": role == "host",
                                "left": false,
                                "ts": ts
                            }),
                        );
                    }
                }
                if dec.get("role").and_then(|v| v.as_str()) == Some("host") && ts >= host_ts {
                    if let Some(kl) = dec.get("kicked").and_then(|v| v.as_array()) {
                        host_ts = ts;
                        kicked_list = kl.clone();
                    }
                }
            }
            Err(_) => dec_fail += 1,
        }
    }
    if dec_ok == 0 && dec_fail > 0 {
        return json!({"ok": false, "badSecret": true, "error": "كلمة سر الشبكة غير صحيحة"});
    }
    let c = read_connect_cfg();
    let my_cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let mut peers = Vec::new();
    for n in by_id.values() {
        if n.get("left").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let ts = n.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
        if server_now - ts > 1_800_000 {
            continue;
        }
        let cid = n.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
        let hn = n.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز");
        let ip = n.get("ipv4").and_then(|v| v.as_str()).unwrap_or("-");
        let url = n.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let is_host = n.get("isHost").and_then(|v| v.as_bool()).unwrap_or(false);
        let is_self = cid == my_cid;
        let is_kicked = kicked_list.iter().any(|k| {
            let kh = k.get("hostname").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let ki = k.get("ip").and_then(|v| v.as_str()).unwrap_or("");
            (!kh.is_empty() && kh == hn.to_lowercase()) || (!ki.is_empty() && norm_ip(ki) == norm_ip(ip))
        });
        if is_kicked && !is_host {
            continue;
        }
        peers.push(json!({
            "clientId": cid,
            "hostname": hn,
            "ipv4": ip,
            "url": url,
            "serverTs": ts,
            "isSelf": is_self,
            "isHost": is_host,
            "cost": if is_self { "local" } else if !url.is_empty() { "p2p" } else { "relay" },
            "latMs": if !url.is_empty() { "متاح للاتصال" } else { "جاري التجهيز..." }
        }));
    }
    json!({"ok": true, "peers": peers, "kickedList": kicked_list, "serverNow": server_now})
}

pub fn stop_vnet_sync(send_leave: bool) -> Option<Value> {
    let mut leave_cfg = None;
    if let Ok(mut st) = VNET_STATE.lock() {
        if send_leave && st.running {
            leave_cfg = read_connect_cfg().get("vnet").cloned();
        }
        st.gen += 1;
        if let Some(mut p) = st.proc.take() {
            let _ = p.kill();
        }
        st.running = false;
        st.tunnel_url.clear();
        st.peers.clear();
        st.my_ip.clear();
        st.host_reachable = false;
        st.host_name.clear();
        st.fail_counts.clear();
        st.p2p_peers.clear();
    }
    leave_cfg
}

pub async fn stop_vnet(send_leave: bool) {
    if let Some(cfg) = stop_vnet_sync(send_leave) {
        publish_self_leave(&cfg).await;
    }
}

pub async fn poll_vnet_health() {
    {
        let Ok(mut st) = VNET_STATE.lock() else {
            return;
        };
        if !st.running || st.polling {
            return;
        }
        st.polling = true;
    }
    let c = read_connect_cfg();
    let vnet = c.get("vnet").cloned().unwrap_or(Value::Null);
    if vnet.get("name").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
        if let Ok(mut st) = VNET_STATE.lock() {
            st.polling = false;
        }
        return;
    }
    let mesh = fetch_vnet_mesh(&vnet).await;
    if mesh.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let mode = vnet.get("mode").and_then(|v| v.as_str()).unwrap_or("join");
        if mode != "host" {
            let my_host = host_name().to_lowercase();
            let cid_me = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
            let my_vip = vnet_virtual_ip(cid_me);
            let am_kicked = mesh
                .get("kickedList")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter().any(|k| {
                        let kh = k.get("hostname").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                        let ki = k.get("ip").and_then(|v| v.as_str()).unwrap_or("");
                        (!kh.is_empty() && kh == my_host) || (!ki.is_empty() && norm_ip(ki) == norm_ip(&my_vip))
                    })
                })
                .unwrap_or(false);
            if am_kicked {
                let app_opt = VNET_STATE.lock().ok().and_then(|s| s.app.clone());
                stop_vnet(true).await;
                let mut c2 = read_connect_cfg();
                if let Some(vo) = c2.get_mut("vnet").and_then(|v| v.as_object_mut()) {
                    vo.insert("enabled".to_string(), json!(false));
                }
                let _ = write_connect_cfg(&c2);
                if let Some(ref app) = app_opt {
                    let _ = app.emit("vnet:kicked", ());
                }
                crate::share::notify_share_update();
                if let Ok(mut st) = VNET_STATE.lock() {
                    st.polling = false;
                }
                return;
            }
        }
        let srv_now = mesh.get("serverNow").and_then(|v| v.as_i64()).unwrap_or_else(now_ms);
        let mut peers = mesh.get("peers").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        // Merge peers received directly via P2P /share/vnet/announce (works even if a peer hit ntfy.sh 429)
        let my_cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let my_vip = vnet_virtual_ip(&my_cid);
        let my_mode = vnet.get("mode").and_then(|v| v.as_str()).unwrap_or("join");
        let my_url = VNET_STATE.lock().map(|s| s.tunnel_url.clone()).unwrap_or_default();
        let p2p_extra: Vec<Value> = VNET_STATE
            .lock()
            .map(|mut st| {
                let cutoff = now_ms() - 5 * 60 * 1000;
                st.p2p_peers.retain(|_, v| v.get("p2pAt").and_then(|x| x.as_i64()).unwrap_or(0) >= cutoff);
                st.p2p_peers.values().cloned().collect()
            })
            .unwrap_or_default();
        for ep in p2p_extra {
            let ecid = ep.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
            if ecid.is_empty() || ecid == my_cid {
                continue;
            }
            if let Some(ex) = peers.iter_mut().find(|x| x.get("clientId").and_then(|v| v.as_str()) == Some(ecid)) {
                let ex_url = ex.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let new_url = ep.get("url").and_then(|v| v.as_str()).unwrap_or("");
                if !new_url.is_empty() && (ex_url.is_empty() || ep.get("p2pAt").and_then(|v| v.as_i64()).unwrap_or(0) > ex.get("serverTs").and_then(|v| v.as_i64()).unwrap_or(0)) {
                    ex["url"] = json!(new_url);
                }
            } else {
                peers.push(json!({
                    "clientId": ecid,
                    "hostname": ep.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز"),
                    "ipv4": ep.get("ipv4").or_else(|| ep.get("ip")).and_then(|v| v.as_str()).unwrap_or("-"),
                    "url": ep.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                    "serverTs": srv_now,
                    "isSelf": false,
                    "isHost": ep.get("role").and_then(|v| v.as_str()) == Some("host"),
                    "cost": "p2p",
                    "latMs": "متاح للاتصال"
                }));
            }
        }
        // Always ensure self is present in the peer list (never disappears when other devices join)
        if !peers.iter().any(|p| p.get("isSelf").and_then(|v| v.as_bool()) == Some(true)) {
            peers.insert(
                0,
                json!({
                    "clientId": my_cid,
                    "hostname": host_name(),
                    "ipv4": my_vip,
                    "url": my_url,
                    "serverTs": srv_now,
                    "isSelf": true,
                    "isHost": my_mode == "host",
                    "cost": "local",
                    "latMs": "0 ms"
                }),
            );
        }
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_millis(4500))
            .build()
            .unwrap_or_default();
        let busy_ids = crate::share::active_share_client_ids();
        let futs = peers.into_iter().map(|mut p| {
            let client = client.clone();
            let busy_ids = busy_ids.clone();
            async move {
                let is_self = p.get("isSelf").and_then(|v| v.as_bool()).unwrap_or(false);
                let cid = p.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let url = p.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if is_self {
                    p["latMs"] = json!("0 ms");
                    p["connectedToMe"] = json!(false);
                    return Some(p);
                }
                if url.is_empty() {
                    p["latMs"] = json!("جاري التجهيز...");
                    p["connectedToMe"] = json!(busy_ids.contains(&cid));
                    return Some(p);
                }
                let fail_key = format!("{cid}|{url}");
                let t0 = now_ms();
                let ok = client
                    .get(format!("{url}/share/info"))
                    .send()
                    .await
                    .map(|r| r.status().is_success())
                    .unwrap_or(false);
                if ok {
                    if let Ok(mut st) = VNET_STATE.lock() {
                        st.fail_counts.remove(&fail_key);
                    }
                    p["latMs"] = json!(format!("{} ms", now_ms() - t0));
                    p["connectedToMe"] = json!(busy_ids.contains(&cid));
                    Some(p)
                } else {
                    let p_ts = p.get("serverTs").and_then(|v| v.as_i64()).unwrap_or(0);
                    if p_ts > 0 && (srv_now - p_ts) < 35_000 {
                        p["latMs"] = json!("جاري التجهيز...");
                        p["connectedToMe"] = json!(busy_ids.contains(&cid));
                        Some(p)
                    } else {
                        let fails = VNET_STATE
                            .lock()
                            .map(|mut st| {
                                let e = st.fail_counts.entry(fail_key).or_insert(0);
                                *e += 1;
                                *e
                            })
                            .unwrap_or(4);
                        if fails < 4 {
                            p["latMs"] = json!("-");
                            p["connectedToMe"] = json!(busy_ids.contains(&cid));
                            Some(p)
                        } else {
                            None
                        }
                    }
                }
            }
        });
        let alive: Vec<Value> = futures_util::future::join_all(futs).await.into_iter().flatten().collect();
        // Announce our presence directly to reachable peers via P2P so everyone sees us even if ntfy.sh rate-limits POST
        if !my_url.is_empty() {
            let vname = vnet.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let vsec = vnet.get("secret").and_then(|v| v.as_str()).unwrap_or("");
            let ann_body = json!({
                "sec": vnet_secret_hash(vname, vsec),
                "clientId": my_cid,
                "hostname": host_name(),
                "ip": my_vip,
                "url": my_url,
                "role": if my_mode == "host" { "host" } else { "join" },
                "ts": now_ms()
            });
            let ann_futs = alive.iter().filter_map(|p| {
                let is_self = p.get("isSelf").and_then(|v| v.as_bool()).unwrap_or(false);
                let purl = p.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if is_self || purl.is_empty() {
                    return None;
                }
                let cl = client.clone();
                let body = ann_body.clone();
                Some(async move {
                    let _ = cl.post(format!("{purl}/share/vnet/announce")).json(&body).send().await;
                })
            });
            let _ = futures_util::future::join_all(ann_futs).await;
        }
        let host_node = alive.iter().find(|p| {
            p.get("isHost").and_then(|v| v.as_bool()) == Some(true)
                && !p.get("url").and_then(|v| v.as_str()).unwrap_or("").is_empty()
        });
        if let Ok(mut st) = VNET_STATE.lock() {
            st.host_reachable = host_node.is_some();
            st.host_name = host_node
                .and_then(|h| h.get("hostname"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            st.peers = alive;
        }
        notify_vnet_update();
    }
    if let Ok(mut st) = VNET_STATE.lock() {
        st.polling = false;
    }
}

pub fn notify_vnet_update() {
    let payload = get_vnet_status_payload();
    if let Ok(st) = VNET_STATE.lock() {
        if let Some(ref app) = st.app {
            let _ = app.emit("vnet:update", payload);
        }
    }
}

pub fn get_vnet_status_payload() -> Value {
    let c = read_connect_cfg();
    let v = c.get("vnet").cloned().unwrap_or_else(|| json!({"enabled": false, "panelOn": false, "mode": "host", "name": "", "secret": "", "kicked": [], "savedNetworks": []}));
    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let st = VNET_STATE.lock().unwrap();
    json!({
        "installed": cf_exe_path().exists(),
        "downloading": st.downloading,
        "dlPct": st.dl_pct,
        "running": st.running,
        "error": st.error,
        "myIp": if st.my_ip.is_empty() { vnet_virtual_ip(cid) } else { st.my_ip.clone() },
        "myHost": host_name(),
        "tunnelReady": !st.tunnel_url.is_empty(),
        "tunnelUrl": st.tunnel_url,
        "peers": st.peers,
        "hostReachable": st.host_reachable,
        "hostName": st.host_name,
        "cfg": {
            "enabled": v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(false),
            "panelOn": v.get("panelOn").and_then(|x| x.as_bool()).unwrap_or_else(|| v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(false)),
            "mode": v.get("mode").and_then(|x| x.as_str()).unwrap_or("host"),
            "name": v.get("name").and_then(|x| x.as_str()).unwrap_or(""),
            "secret": v.get("secret").and_then(|x| x.as_str()).unwrap_or(""),
            "kicked": v.get("kicked").cloned().unwrap_or_else(|| json!([])),
            "savedNetworks": v.get("savedNetworks").cloned().unwrap_or_else(|| json!([]))
        }
    })
}

pub async fn start_vnet(override_cfg: Value, is_auto_start: bool) -> Value {
    let mut c = read_connect_cfg();
    let mut cfg = c.get("vnet").cloned().unwrap_or_else(|| json!({"enabled": false, "mode": "host", "name": "", "secret": "", "kicked": [], "savedNetworks": []}));
    if let (Some(co), Some(oo)) = (cfg.as_object_mut(), override_cfg.as_object()) {
        for (k, v) in oo {
            co.insert(k.clone(), v.clone());
        }
    }
    let name = cfg.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let secret = cfg.get("secret").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if name.is_empty() || secret.is_empty() {
        return json!({"ok": false, "error": "أدخل اسم الشبكة وكلمة السر أولاً"});
    }
    stop_vnet(false).await;
    let mode = cfg.get("mode").and_then(|v| v.as_str()).unwrap_or("host").to_string();
    let skip_verify = cfg.get("skipVerify").and_then(|v| v.as_bool()).unwrap_or(false);
    if mode == "join" && !is_auto_start && !skip_verify {
        let chk = fetch_vnet_mesh(&cfg).await;
        if chk.get("badSecret").and_then(|v| v.as_bool()) == Some(true) {
            let err = chk.get("error").and_then(|v| v.as_str()).unwrap_or("كلمة سر الشبكة غير صحيحة");
            if let Ok(mut st) = VNET_STATE.lock() {
                st.error = err.to_string();
            }
            return json!({"ok": false, "error": err});
        }
    }

    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let my_vip = vnet_virtual_ip(&cid);
    let my_gen = {
        let Ok(mut st) = VNET_STATE.lock() else {
            return json!({"ok": false});
        };
        st.running = true;
        st.my_ip = my_vip.clone();
        st.error.clear();
        st.peers = vec![json!({
            "clientId": cid,
            "hostname": host_name(),
            "ipv4": my_vip,
            "url": "",
            "serverTs": now_ms(),
            "isSelf": true,
            "isHost": mode == "host",
            "cost": "local",
            "latMs": "0 ms",
            "connectedToMe": false
        })];
        st.gen += 1;
        st.gen
    };

    let mut saved = cfg.get("savedNetworks").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let ex_idx = saved.iter().position(|n| n.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase() == name.to_lowercase());
    let is_creator = match ex_idx {
        Some(i) => saved[i].get("isCreator").and_then(|v| v.as_bool()).unwrap_or(false) || mode == "host",
        None => mode == "host",
    };
    let rec = json!({"name": name, "secret": secret, "isCreator": is_creator, "updatedAt": now_ms()});
    if let Some(i) = ex_idx {
        saved[i] = rec;
    } else {
        saved.insert(0, rec);
    }
    cfg["enabled"] = json!(true);
    cfg["panelOn"] = json!(true);
    cfg["mode"] = json!(if is_creator { "host" } else { "join" });
    cfg["savedNetworks"] = Value::Array(saved);
    if let Some(o) = cfg.as_object_mut() {
        o.remove("skipVerify");
    }
    c["vnet"] = cfg.clone();
    let _ = write_connect_cfg(&c);
    notify_vnet_update();

    let cfg_t = cfg.clone();
    tokio::spawn(async move {
        match spawn_cloudflared_tunnel().await {
            Ok(_url) => {
                if let Ok(mut st) = VNET_STATE.lock() {
                    st.error.clear();
                }
                let _ = publish_self_presence(&cfg_t).await;
                notify_vnet_update();
            }
            Err(e) => {
                if let Ok(mut st) = VNET_STATE.lock() {
                    if st.gen == my_gen {
                        st.error = e;
                    }
                }
                notify_vnet_update();
            }
        }
    });

    // Heartbeat & poll loop (publishes to ntfy.sh every 12 min to stay well below 250/day limit, plus P2P announce every poll)
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let mut tick = 0u64;
        loop {
            let (still, need_tunnel) = VNET_STATE
                .lock()
                .map(|mut s| {
                    let alive = s.running && s.gen == my_gen;
                    if let Some(ref mut p) = s.proc {
                        if let Ok(Some(_)) = p.try_wait() {
                            s.proc = None;
                            s.tunnel_url.clear();
                        }
                    }
                    let need = alive && s.proc.is_none() && !s.downloading && tick >= 2 && tick % 4 == 0;
                    (alive, need)
                })
                .unwrap_or((false, false));
            if !still {
                break;
            }
            if need_tunnel {
                let cfg_r = read_connect_cfg().get("vnet").cloned();
                if let Some(v) = cfg_r {
                    if spawn_cloudflared_tunnel().await.is_ok() {
                        if let Ok(mut st) = VNET_STATE.lock() {
                            st.error.clear();
                        }
                        let _ = publish_self_presence(&v).await;
                        notify_vnet_update();
                    }
                }
            }
            poll_vnet_health().await;
            // Publish to ntfy.sh every 90 ticks (~12 minutes = max 120 msgs/day vs 250/day quota)
            if tick > 0 && tick % 90 == 0 {
                if let Some(v) = read_connect_cfg().get("vnet").cloned() {
                    let _ = publish_self_presence(&v).await;
                }
            }
            tick += 1;
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
        }
    });

    json!({"ok": true})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_vnet_aes_gcm_roundtrip_and_wrong_secret() {
        let msg = json!({"type": "node", "clientId": "abc123", "hostname": "PC-1"});
        let enc = vnet_encrypt(&msg, "hawazintime", "secret123").unwrap();
        let dec = vnet_decrypt(&enc, "hawazintime", "secret123").unwrap();
        assert_eq!(dec["clientId"], "abc123");
        assert!(vnet_decrypt(&enc, "hawazintime", "wrongpass").is_err());
    }
}
