use crate::db::{read_connect_cfg, write_connect_cfg};
use crate::logic::now_ms;
use crate::system::{get_local_ips, host_name};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use iroh::endpoint::{presets, Connection};
use iroh::{Endpoint, EndpointId, SecretKey};
use once_cell::sync::Lazy;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const IROH_ALPN: &[u8] = b"hawazintime-http/1";
pub const IROH_PROXY_PORT: u16 = 47828;

pub struct VnetState {
    pub running: bool,
    pub downloading: bool,
    pub dl_pct: i64,
    pub error: String,
    pub tunnel_url: String, // "iroh://<endpoint_id>"
    pub my_node_id: String,
    pub my_ip: String,
    pub peers: Vec<Value>,
    pub host_reachable: bool,
    pub host_name: String,
    pub endpoint: Option<Endpoint>,
    pub conn_cache: HashMap<String, Connection>,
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
        dl_pct: 100,
        error: String::new(),
        tunnel_url: String::new(),
        my_node_id: String::new(),
        my_ip: String::new(),
        peers: Vec::new(),
        host_reachable: false,
        host_name: String::new(),
        endpoint: None,
        conn_cache: HashMap::new(),
        gen: 0,
        polling: false,
        connecting: false,
        fail_counts: HashMap::new(),
        p2p_peers: HashMap::new(),
        app: None,
    })
});

pub fn set_app_handle(app: AppHandle) {
    if let Ok(mut st) = VNET_STATE.lock() {
        st.app = Some(app);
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

fn iroh_secret_key_for_cid(cid: &str) -> SecretKey {
    let mut h = Sha256::new();
    h.update(format!("ht-iroh-v1:{cid}").as_bytes());
    let d = h.finalize();
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&d);
    SecretKey::from_bytes(&bytes)
}

pub fn iroh_proxy_url(raw_url: &str) -> String {
    if let Some(id) = raw_url.strip_prefix("iroh://") {
        let clean = id.trim().trim_matches('/');
        if !clean.is_empty() {
            return format!("http://127.0.0.1:{IROH_PROXY_PORT}/p/{clean}");
        }
    }
    raw_url.to_string()
}

pub fn vnet_encrypt(obj: &Value, name: &str, secret: &str) -> Result<String, String> {
    let key = vnet_key(name, secret);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);
    let plain = serde_json::to_vec(obj).map_err(|e| e.to_string())?;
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
        .map_err(|_| "bad secret".to_string())?;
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
        let kh = k.get("hostname").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
        let ki = k.get("ip").and_then(|v| v.as_str()).unwrap_or("");
        (!h.is_empty() && !kh.is_empty() && kh == h) || (!nip.is_empty() && !ki.is_empty() && norm_ip(ki) == nip)
    })
}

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
            st.p2p_peers.insert(cid.clone(), peer.clone());
        }
    }
    if !left {
        remember_known_peer(&peer);
    }
}

fn remember_known_peer(peer: &Value) {
    let cid = peer.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let raw_url = peer
        .get("rawUrl")
        .or_else(|| peer.get("url"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let node_id = raw_url
        .strip_prefix("iroh://")
        .or_else(|| raw_url.strip_prefix(&format!("http://127.0.0.1:{IROH_PROXY_PORT}/p/")))
        .unwrap_or("")
        .trim_matches('/');
    if cid.is_empty() || node_id.is_empty() {
        return;
    }
    let mut c = read_connect_cfg();
    let net_name = c.pointer("/vnet/name").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
    if net_name.is_empty() {
        return;
    }
    let Some(vo) = c.get_mut("vnet").and_then(|v| v.as_object_mut()) else {
        return;
    };
    let kp = vo.entry("knownPeers".to_string()).or_insert_with(|| json!([]));
    if let Some(arr) = kp.as_array_mut() {
        let hn = peer.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز");
        let ip = peer.get("ipv4").or_else(|| peer.get("ip")).and_then(|v| v.as_str()).unwrap_or("-");
        let is_host = peer.get("isHost").and_then(|v| v.as_bool()) == Some(true)
            || peer.get("role").and_then(|v| v.as_str()) == Some("host");
        let existing = arr.iter().position(|x| {
            x.get("clientId").and_then(|v| v.as_str()) == Some(cid)
                && x.get("net").and_then(|v| v.as_str()) == Some(net_name.as_str())
        });
        let entry = json!({
            "net": net_name,
            "clientId": cid,
            "hostname": hn,
            "ipv4": ip,
            "nodeId": node_id,
            "isHost": is_host,
            "seenAt": now_ms()
        });
        let changed = match existing {
            Some(i) => {
                let same = arr[i].get("nodeId").and_then(|v| v.as_str()) == Some(node_id)
                    && arr[i].get("hostname").and_then(|v| v.as_str()) == Some(hn);
                arr[i] = entry;
                !same
            }
            None => {
                arr.push(entry);
                if arr.len() > 60 {
                    arr.remove(0);
                }
                true
            }
        };
        if changed {
            let _ = write_connect_cfg(&c);
        }
    }
}

/// Start the local HTTP-to-Iroh reverse proxy on 127.0.0.1:47828 (once at app startup).
/// Any request to http://127.0.0.1:47828/p/<endpoint_id>/<path> is tunneled over Iroh QUIC
/// directly to the remote peer's local Share HTTP server (127.0.0.1:47821).
pub fn start_iroh_proxy_server() {
    tokio::spawn(async move {
        let Ok(listener) = TcpListener::bind(("127.0.0.1", IROH_PROXY_PORT)).await else {
            return;
        };
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                continue;
            };
            tokio::spawn(async move {
                let _ = handle_iroh_proxy_conn(socket).await;
            });
        }
    });
}

async fn get_or_dial_iroh_conn(node_id_str: &str) -> Result<Connection, String> {
    let ep = {
        let st = VNET_STATE.lock().map_err(|_| "lock".to_string())?;
        if let Some(c) = st.conn_cache.get(node_id_str) {
            if c.close_reason().is_none() {
                return Ok(c.clone());
            }
        }
        st.endpoint.clone().ok_or_else(|| "Iroh endpoint not running".to_string())?
    };
    let eid = EndpointId::from_str(node_id_str).map_err(|e| e.to_string())?;
    let conn = tokio::time::timeout(std::time::Duration::from_secs(12), ep.connect(eid, IROH_ALPN))
        .await
        .map_err(|_| "timeout".to_string())?
        .map_err(|e| e.to_string())?;
    if let Ok(mut st) = VNET_STATE.lock() {
        st.conn_cache.insert(node_id_str.to_string(), conn.clone());
    }
    Ok(conn)
}

async fn handle_iroh_proxy_conn(mut client: TcpStream) -> Result<(), String> {
    // Read HTTP request headers up to \r\n\r\n
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        if buf.len() > 65536 {
            return Err("headers too large".into());
        }
        let n = client.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("eof".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let hdr_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = hdr_str.split("\r\n");
    let first_line = lines.next().unwrap_or("");
    let parts: Vec<&str> = first_line.split_whitespace().collect();
    if parts.len() < 3 {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        return Ok(());
    }
    let method = parts[0];
    let raw_target = parts[1];
    let http_ver = parts[2];

    // Expected: /p/<node_id>/<rest...>
    let Some(after_p) = raw_target.strip_prefix("/p/") else {
        let _ = client.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        return Ok(());
    };
    let (node_id, rest_path) = match after_p.find('/') {
        Some(idx) => (&after_p[..idx], &after_p[idx..]),
        None => (after_p, "/"),
    };

    let mut content_length: usize = 0;
    let mut rewritten = format!("{method} {rest_path} {http_ver}\r\n");
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let lower = line.to_lowercase();
        if lower.starts_with("connection:") {
            continue;
        }
        if lower.starts_with("content-length:") {
            if let Some(v) = line.split_once(':').map(|(_, v)| v.trim()) {
                content_length = v.parse::<usize>().unwrap_or(0);
            }
        }
        rewritten.push_str(line);
        rewritten.push_str("\r\n");
    }
    rewritten.push_str("Connection: close\r\n\r\n");

    let conn = match get_or_dial_iroh_conn(node_id).await {
        Ok(c) => c,
        Err(_) => {
            let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            return Ok(());
        }
    };

    let (mut send, mut recv) = match conn.open_bi().await {
        Ok(pair) => pair,
        Err(_) => {
            // Connection may have gone stale; evict and retry once
            if let Ok(mut st) = VNET_STATE.lock() {
                st.conn_cache.remove(node_id);
            }
            let conn2 = match get_or_dial_iroh_conn(node_id).await {
                Ok(c) => c,
                Err(_) => {
                    let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    return Ok(());
                }
            };
            conn2.open_bi().await.map_err(|e| e.to_string())?
        }
    };

    send.write_all(rewritten.as_bytes()).await.map_err(|e| e.to_string())?;
    let already_body = &buf[header_end..];
    if !already_body.is_empty() {
        send.write_all(already_body).await.map_err(|e| e.to_string())?;
    }
    if content_length > already_body.len() {
        let mut remaining = content_length - already_body.len();
        let mut chunk = [0u8; 8192];
        while remaining > 0 {
            let to_read = remaining.min(chunk.len());
            let n = client.read(&mut chunk[..to_read]).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            send.write_all(&chunk[..n]).await.map_err(|e| e.to_string())?;
            remaining -= n;
        }
    }
    let _ = send.finish();

    let _ = tokio::io::copy(&mut recv, &mut client).await;
    let _ = client.shutdown().await;
    Ok(())
}

async fn start_iroh_endpoint(cid: &str, my_gen: u64) -> Result<String, String> {
    let sk = iroh_secret_key_for_cid(cid);
    let ep = Endpoint::builder(presets::N0)
        .secret_key(sk)
        .alpns(vec![IROH_ALPN.to_vec()])
        .bind()
        .await
        .map_err(|e| format!("تعذر تشغيل Iroh: {e}"))?;

    // Wait briefly for relay/address registration (max 10s)
    let _ = tokio::time::timeout(std::time::Duration::from_secs(10), ep.online()).await;

    let node_id = ep.id().to_string();
    let iroh_url = format!("iroh://{node_id}");

    // Store endpoint & spawn accept loop
    let still_active = {
        let Ok(mut st) = VNET_STATE.lock() else {
            ep.close().await;
            return Err("lock".into());
        };
        if !st.running || st.gen != my_gen {
            false
        } else {
            if let Some(old) = st.endpoint.replace(ep.clone()) {
                tokio::spawn(async move {
                    old.close().await;
                });
            }
            st.conn_cache.clear();
            st.my_node_id = node_id.clone();
            st.tunnel_url = iroh_url.clone();
            true
        }
    };
    if !still_active {
        ep.close().await;
        return Err("cancelled".into());
    }

    // Accept incoming Iroh P2P QUIC connections and bridge each bi-stream to 127.0.0.1:47821
    let ep_acc = ep.clone();
    tokio::spawn(async move {
        while let Some(incoming) = ep_acc.accept().await {
            tokio::spawn(async move {
                let Ok(conn) = incoming.await else {
                    return;
                };
                while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                    tokio::spawn(async move {
                        let Ok(mut local) = TcpStream::connect(("127.0.0.1", crate::share::SHARE_HTTP_PORT)).await else {
                            return;
                        };
                        let (mut lr, mut lw) = local.split();
                        let c2l = async {
                            let _ = tokio::io::copy(&mut recv, &mut lw).await;
                            let _ = lw.shutdown().await;
                        };
                        let l2c = async {
                            let _ = tokio::io::copy(&mut lr, &mut send).await;
                            let _ = send.finish();
                        };
                        let _ = tokio::join!(c2l, l2c);
                    });
                }
            });
        }
    });

    Ok(iroh_url)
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
        return json!({"ok": true, "empty": true, "peers": [], "kickedList": [], "serverNow": server_now});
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
                        let raw_url = dec.get("url").and_then(|v| v.as_str()).unwrap_or("");
                        by_id.insert(
                            cid.clone(),
                            json!({
                                "clientId": cid,
                                "hostname": dec.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز"),
                                "ipv4": dec.get("ip").and_then(|v| v.as_str()).unwrap_or("-"),
                                "rawUrl": raw_url,
                                "url": iroh_proxy_url(raw_url),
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
        let raw_url = n.get("rawUrl").and_then(|v| v.as_str()).unwrap_or("");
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
        let rec = json!({
            "clientId": cid,
            "hostname": hn,
            "ipv4": ip,
            "rawUrl": raw_url,
            "url": url,
            "serverTs": ts,
            "isSelf": is_self,
            "isHost": is_host,
            "cost": if is_self { "local" } else if !url.is_empty() { "p2p" } else { "relay" },
            "latMs": if !url.is_empty() { "متاح للاتصال" } else { "جاري التجهيز..." }
        });
        if !is_self && raw_url.starts_with("iroh://") {
            remember_known_peer(&rec);
        }
        peers.push(rec);
    }
    json!({"ok": true, "peers": peers, "kickedList": kicked_list, "serverNow": server_now})
}

pub fn stop_vnet_sync(send_leave: bool) -> Option<Value> {
    let mut leave_cfg = None;
    let mut old_ep = None;
    if let Ok(mut st) = VNET_STATE.lock() {
        if send_leave && st.running {
            leave_cfg = read_connect_cfg().get("vnet").cloned();
        }
        st.gen += 1;
        old_ep = st.endpoint.take();
        st.conn_cache.clear();
        st.running = false;
        st.tunnel_url.clear();
        st.my_node_id.clear();
        st.peers.clear();
        st.my_ip.clear();
        st.host_reachable = false;
        st.host_name.clear();
        st.fail_counts.clear();
        st.p2p_peers.clear();
    }
    if let Some(ep) = old_ep {
        tokio::spawn(async move {
            ep.close().await;
        });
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
    let net_name = vnet.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
    if net_name.is_empty() {
        if let Ok(mut st) = VNET_STATE.lock() {
            st.polling = false;
        }
        return;
    }
    let mesh = fetch_vnet_mesh(&vnet).await;
    let mesh_ok = mesh.get("ok").and_then(|v| v.as_bool()) == Some(true);
    let srv_now = mesh.get("serverNow").and_then(|v| v.as_i64()).unwrap_or_else(now_ms);
    let mut peers = if mesh_ok {
        mesh.get("peers").and_then(|v| v.as_array()).cloned().unwrap_or_default()
    } else {
        Vec::new()
    };

    if mesh_ok {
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
    }

    let my_cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let my_vip = vnet_virtual_ip(&my_cid);
    let my_mode = vnet.get("mode").and_then(|v| v.as_str()).unwrap_or("join");
    let my_raw_url = VNET_STATE.lock().map(|s| s.tunnel_url.clone()).unwrap_or_default();
    let my_proxy_url = iroh_proxy_url(&my_raw_url);

    // 1) Merge peers received directly via Iroh P2P /share/vnet/announce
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
        let raw_u = ep.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let proxy_u = iroh_proxy_url(raw_u);
        if let Some(ex) = peers.iter_mut().find(|x| x.get("clientId").and_then(|v| v.as_str()) == Some(ecid)) {
            if !proxy_u.is_empty() {
                ex["rawUrl"] = json!(raw_u);
                ex["url"] = json!(proxy_u);
            }
        } else {
            peers.push(json!({
                "clientId": ecid,
                "hostname": ep.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز"),
                "ipv4": ep.get("ipv4").or_else(|| ep.get("ip")).and_then(|v| v.as_str()).unwrap_or("-"),
                "rawUrl": raw_u,
                "url": proxy_u,
                "serverTs": srv_now,
                "isSelf": false,
                "isHost": ep.get("role").and_then(|v| v.as_str()) == Some("host"),
                "cost": "p2p",
                "latMs": "متاح للاتصال"
            }));
        }
    }

    // 2) Also probe previously known permanent Iroh peers for this network (works even if ntfy.sh is down!)
    if let Some(karr) = vnet.get("knownPeers").and_then(|v| v.as_array()) {
        for kp in karr {
            if kp.get("net").and_then(|v| v.as_str()) != Some(net_name.as_str()) {
                continue;
            }
            let kcid = kp.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
            let knid = kp.get("nodeId").and_then(|v| v.as_str()).unwrap_or("");
            if kcid.is_empty() || knid.is_empty() || kcid == my_cid {
                continue;
            }
            if !peers.iter().any(|x| x.get("clientId").and_then(|v| v.as_str()) == Some(kcid)) {
                let raw_u = format!("iroh://{knid}");
                peers.push(json!({
                    "clientId": kcid,
                    "hostname": kp.get("hostname").and_then(|v| v.as_str()).unwrap_or("جهاز"),
                    "ipv4": kp.get("ipv4").and_then(|v| v.as_str()).unwrap_or("-"),
                    "rawUrl": raw_u,
                    "url": iroh_proxy_url(&raw_u),
                    "serverTs": 0, // probe only; show only if live
                    "isSelf": false,
                    "isHost": kp.get("isHost").and_then(|v| v.as_bool()).unwrap_or(false),
                    "cost": "p2p",
                    "latMs": "-",
                    "fromCache": true
                }));
            }
        }
    }

    // 3) Always keep self visible in the peer list
    if !peers.iter().any(|p| p.get("isSelf").and_then(|v| v.as_bool()) == Some(true)) {
        peers.insert(
            0,
            json!({
                "clientId": my_cid,
                "hostname": host_name(),
                "ipv4": my_vip,
                "rawUrl": my_raw_url,
                "url": my_proxy_url,
                "serverTs": srv_now,
                "isSelf": true,
                "isHost": my_mode == "host",
                "cost": "local",
                "latMs": "0 ms"
            }),
        );
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(6500))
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
            let from_cache = p.get("fromCache").and_then(|v| v.as_bool()).unwrap_or(false);
            if is_self {
                p["latMs"] = json!("0 ms");
                p["connectedToMe"] = json!(false);
                return Some(p);
            }
            if url.is_empty() {
                if from_cache {
                    return None;
                }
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
            } else if from_cache {
                None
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

    // Announce our permanent iroh:// URL directly to all live peers via Iroh P2P
    if !my_raw_url.is_empty() {
        let vname = vnet.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let vsec = vnet.get("secret").and_then(|v| v.as_str()).unwrap_or("");
        let ann_body = json!({
            "sec": vnet_secret_hash(vname, vsec),
            "clientId": my_cid,
            "hostname": host_name(),
            "ip": my_vip,
            "url": my_raw_url,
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
        st.polling = false;
    }
    notify_vnet_update();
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
        "installed": true,
        "downloading": false,
        "dlPct": 100,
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
    let cid_t = cid.clone();
    tokio::spawn(async move {
        match start_iroh_endpoint(&cid_t, my_gen).await {
            Ok(_url) => {
                if let Ok(mut st) = VNET_STATE.lock() {
                    st.error.clear();
                }
                let _ = publish_self_presence(&cfg_t).await;
                notify_vnet_update();
                poll_vnet_health().await;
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

    // Heartbeat & poll loop (publishes to ntfy.sh every 12 min + P2P Iroh announce every poll)
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let mut tick = 0u64;
        loop {
            let still = VNET_STATE.lock().map(|s| s.running && s.gen == my_gen).unwrap_or(false);
            if !still {
                break;
            }
            poll_vnet_health().await;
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

    #[test]
    fn test_iroh_proxy_url_translation() {
        assert_eq!(
            iroh_proxy_url("iroh://abcdef123456"),
            format!("http://127.0.0.1:{IROH_PROXY_PORT}/p/abcdef123456")
        );
        assert_eq!(iroh_proxy_url("https://example.com"), "https://example.com");
    }
}
