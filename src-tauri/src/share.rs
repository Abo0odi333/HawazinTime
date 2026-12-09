use crate::adms::{
    build_cutoff_timezone_cmds, flush_adms_db_now, get_adms_status_payload, get_adms_timezone,
    notify_adms_progress, probe_adms_device_impl, queue_adms_all, queue_adms_cmd,
    queue_full_sync_to_sn, queue_students_to_sns, resolve_target_sns, ADMS_STATE,
};
use crate::db::{
    append_activity_log, current_share_rev, get_rev_snapshot, get_share_auth_cfg,
    is_auto_push_enabled, is_client_connected_cfg, is_host_activated, random_hex, read_connect_cfg,
    read_db_cached, read_db_file, write_connect_cfg, write_db_file, PROTECTED_SETTINGS,
};
use crate::logic::{apply_db_patch, compute_db_patch, now_ms};
use crate::system::{get_local_ips, host_name};
use axum::extract::{ConnectInfo, Query};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::Router;
use flate2::write::GzEncoder;
use flate2::Compression;
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::net::SocketAddr;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

pub const SHARE_HTTP_PORT: u16 = 47821;
pub const SHARE_UDP_PORT: u16 = 47822;

pub struct ShareState {
    pub host_id: String,
    pub requests: HashMap<String, Value>,
    pub peers: HashMap<String, Value>,
    pub client_seen: HashMap<String, i64>,
    pub client_req: Option<Value>,
    pub sync_gen: u64,
    pub app: Option<AppHandle>,
    pub app_version: String,
}

pub static SHARE_STATE: Lazy<Mutex<ShareState>> = Lazy::new(|| {
    Mutex::new(ShareState {
        host_id: random_hex(6),
        requests: HashMap::new(),
        peers: HashMap::new(),
        client_seen: HashMap::new(),
        client_req: None,
        sync_gen: 0,
        app: None,
        app_version: "2.0.0".to_string(),
    })
});

pub fn set_app_handle(app: AppHandle, version: String) {
    if let Ok(mut st) = SHARE_STATE.lock() {
        st.app = Some(app);
        st.app_version = version;
    }
}

pub fn host_base_url(host_ip: &str, host_port: u16) -> String {
    let s = host_ip.trim().trim_end_matches('/');
    if s.starts_with("http://") || s.starts_with("https://") {
        s.to_string()
    } else {
        format!("http://{s}:{host_port}")
    }
}

pub fn active_share_client_ids() -> HashSet<String> {
    let mut ids = HashSet::new();
    let now = now_ms();
    if let Ok(st) = SHARE_STATE.lock() {
        for (cid, &ts) in &st.client_seen {
            if now - ts < 20_000 {
                ids.insert(cid.clone());
            }
        }
    }
    ids
}

fn reverse_connect_block(other_client_id: &str) -> Option<String> {
    let c = is_client_connected_cfg()?;
    let hcid = c.get("hostClientId").and_then(|v| v.as_str()).unwrap_or("");
    if !hcid.is_empty() && hcid == other_client_id {
        let hnm = c.get("hostName").and_then(|v| v.as_str()).unwrap_or("جهازك");
        return Some(format!("هذا الجهاز متصل بلوحتك حالياً ({hnm}) — لا يمكن الاتصال بالاتجاهين في نفس الوقت"));
    }
    let hnm = c.get("hostName").and_then(|v| v.as_str()).unwrap_or("جهاز آخر");
    Some(format!("هذا الجهاز متصل بلوحة «{hnm}» حالياً — افصل أولاً قبل الاتصال بلوحته"))
}

fn is_lan_share_enabled(db: Option<&Value>) -> bool {
    is_host_activated(db)
        && db
            .and_then(|d| d.pointer("/settings/lanShareEnabled"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
}

pub fn notify_share_update() {
    let payload = get_share_status_payload();
    if let Ok(st) = SHARE_STATE.lock() {
        if let Some(ref app) = st.app {
            let _ = app.emit("share:update", payload);
        }
    }
}

pub fn get_share_status_payload() -> Value {
    let db = read_db_cached();
    let now = now_ms();
    let c = read_connect_cfg();
    let clients = db
        .as_ref()
        .and_then(|d| d.pointer("/settings/sharedClients"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let (pass_only, pass) = get_share_auth_cfg(db.as_ref());
    let active_ids = active_share_client_ids();
    let mut peers: Vec<Value> = SHARE_STATE
        .lock()
        .map(|mut st| {
            st.peers.retain(|_, p| now - p.get("lastSeen").and_then(|v| v.as_i64()).unwrap_or(0) < 18_000);
            st.peers
                .values()
                .map(|p| {
                    let mut p2 = p.clone();
                    let pcid = p2.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
                    p2["connectedToMe"] = json!(active_ids.contains(pcid));
                    p2
                })
                .collect()
        })
        .unwrap_or_default();
    peers.sort_by(|a, b| {
        let na = a.get("hostName").and_then(|v| v.as_str()).unwrap_or("");
        let nb = b.get("hostName").and_then(|v| v.as_str()).unwrap_or("");
        na.cmp(nb)
    });
    let reqs: Vec<Value> = SHARE_STATE
        .lock()
        .map(|st| {
            st.requests
                .values()
                .filter(|r| now - r.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(0) < 300_000)
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let app_ver = SHARE_STATE.lock().map(|s| s.app_version.clone()).unwrap_or_else(|_| "2.0.0".into());

    json!({
        "port": SHARE_HTTP_PORT,
        "hostName": host_name(),
        "hostVersion": app_ver,
        "ips": get_local_ips(),
        "activated": is_host_activated(db.as_ref()),
        "lanEnabled": is_lan_share_enabled(db.as_ref()),
        "connectMode": {
            "enabled": c.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "hostIp": c.get("hostIp").and_then(|v| v.as_str()).unwrap_or(""),
            "hostPort": c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(SHARE_HTTP_PORT as u64),
            "hostName": c.get("hostName").and_then(|v| v.as_str()).unwrap_or(""),
            "hostClientId": c.get("hostClientId").and_then(|v| v.as_str()).unwrap_or(""),
            "token": c.get("token").and_then(|v| v.as_str()).unwrap_or(""),
            "savedHosts": c.get("savedHosts").and_then(|v| v.as_array()).cloned().unwrap_or_default()
        },
        "auth": {"passwordOnly": pass_only, "password": pass},
        "peers": peers,
        "requests": reqs,
        "clients": clients.iter().filter(|cl| {
            let cid = cl.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
            active_ids.contains(cid)
        }).map(|cl| json!({
            "clientId": cl.get("clientId").and_then(|v| v.as_str()).unwrap_or(""),
            "clientName": cl.get("clientName").and_then(|v| v.as_str()).unwrap_or(""),
            "ip": cl.get("ip").and_then(|v| v.as_str()).unwrap_or(""),
            "approvedAt": cl.get("approvedAt").and_then(|v| v.as_i64()).unwrap_or(0)
        })).collect::<Vec<_>>()
    })
}

pub async fn proxy_adms_to_host(action: &str, payload: Value) -> Value {
    let Some(c) = is_client_connected_cfg() else {
        return json!({"ok": false, "error": "غير متصل بجهاز رئيسي"});
    };
    let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
    let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(SHARE_HTTP_PORT as u64) as u16;
    let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("");
    let ver = SHARE_STATE.lock().map(|s| s.app_version.clone()).unwrap_or_else(|_| "2.0.0".into());
    let timeout_secs = if action.starts_with("sms") { 120 } else { 15 };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .unwrap_or_default();
    match client
        .post(format!("{}/share/adms/action", host_base_url(ip, port)))
        .header("x-share-token", token)
        .header("x-app-version", ver)
        .json(&json!({"action": action, "payload": payload}))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or_else(|_| json!({"ok": false})),
        _ => json!({"ok": false, "error": "تعذر التواصل مع الجهاز الرئيسي"}),
    }
}

pub fn stop_client_sync_stream() {
    if let Ok(mut st) = SHARE_STATE.lock() {
        st.sync_gen += 1;
    }
}

pub fn start_client_sync_stream() {
    stop_client_sync_stream();
    let Some(c) = is_client_connected_cfg() else {
        return;
    };
    let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(SHARE_HTTP_PORT as u64) as u16;
    let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let (my_gen, app_opt, ver) = {
        let Ok(mut st) = SHARE_STATE.lock() else {
            return;
        };
        st.sync_gen += 1;
        (st.sync_gen, st.app.clone(), st.app_version.clone())
    };

    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .unwrap_or_default();
        let mut last_rev = String::new();
        let mut offline_reported = false;
        loop {
            let alive = SHARE_STATE.lock().map(|s| s.sync_gen == my_gen).unwrap_or(false);
            if !alive {
                break;
            }
            let url = format!("{}/share/rev", host_base_url(&ip, port));
            match client
                .get(&url)
                .header("x-share-token", &token)
                .header("x-app-version", &ver)
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => {
                    if offline_reported {
                        offline_reported = false;
                        if let Some(ref app) = app_opt {
                            let _ = app.emit("share:hostOffline", false);
                        }
                    }
                    if let Ok(j) = r.json::<Value>().await {
                        let rev = j.get("rev").map(|v| v.to_string()).unwrap_or_default();
                        if !last_rev.is_empty() && rev != last_rev {
                            if let Some(ref app) = app_opt {
                                let _ = app.emit("db:reload", ());
                            }
                        }
                        if !rev.is_empty() {
                            last_rev = rev;
                        }
                    }
                }
                Ok(r) if r.status().as_u16() == 401 => {
                    let mut cfg = read_connect_cfg();
                    cfg["enabled"] = json!(false);
                    cfg["token"] = json!("");
                    let _ = write_connect_cfg(&cfg);
                    if let Some(ref app) = app_opt {
                        let _ = app.emit("share:revoked", json!({"error": "تم إلغاء صلاحية الاتصال من الجهاز الرئيسي"}));
                    }
                    break;
                }
                Ok(r) if r.status().as_u16() == 426 => {
                    let j = r.json::<Value>().await.unwrap_or_else(|_| json!({}));
                    if let Some(ref app) = app_opt {
                        let _ = app.emit("share:versionMismatch", json!({"hostVersion": j.get("hostVersion").and_then(|v| v.as_str()).unwrap_or(""), "clientVersion": ver}));
                    }
                }
                _ => {
                    if !offline_reported {
                        offline_reported = true;
                        if let Some(ref app) = app_opt {
                            let _ = app.emit("share:hostOffline", true);
                        }
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        }
    });
}

fn auth_client_headers(headers: &HeaderMap) -> Result<(Value, String), (StatusCode, String)> {
    let token = headers.get("x-share-token").and_then(|v| v.to_str().ok()).unwrap_or("");
    let c_ver = headers.get("x-app-version").and_then(|v| v.to_str().ok()).unwrap_or("");
    let h_ver = SHARE_STATE.lock().map(|s| s.app_version.clone()).unwrap_or_else(|_| "2.0.0".into());
    if !c_ver.is_empty() && c_ver != h_ver {
        return Err((
            StatusCode::UPGRADE_REQUIRED,
            json!({"ok": false, "error": "version_mismatch", "hostVersion": h_ver, "clientVersion": c_ver}).to_string(),
        ));
    }
    let Some(db) = read_db_cached() else {
        return Err((StatusCode::UNAUTHORIZED, json!({"ok": false, "error": "Unauthorized"}).to_string()));
    };
    let client = db
        .pointer("/settings/sharedClients")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|x| x.get("token").and_then(|t| t.as_str()) == Some(token)))
        .cloned();
    let Some(cl) = client else {
        return Err((StatusCode::UNAUTHORIZED, json!({"ok": false, "error": "Unauthorized"}).to_string()));
    };
    let cid = cl.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if let Some(blk) = reverse_connect_block(&cid) {
        return Err((StatusCode::CONFLICT, json!({"ok": false, "error": blk, "busy": true}).to_string()));
    }
    if let Ok(mut st) = SHARE_STATE.lock() {
        st.client_seen.insert(cid.clone(), now_ms());
    }
    Ok((db, cid))
}

pub fn start_share_server() {
    start_lan_discovery();
    tokio::spawn(async move {
        let app = Router::new()
            .route("/share/info", get(share_info))
            .route("/share/rev", get(share_rev))
            .route("/share/db", get(share_db_get).post(share_db_post))
            .route("/share/adms/status", get(share_adms_status))
            .route("/share/adms/action", post(share_adms_action))
            .route("/share/lan/connect", post(share_lan_connect_handler));

        let addr = SocketAddr::from(([0, 0, 0, 0], SHARE_HTTP_PORT));
        if let Ok(listener) = tokio::net::TcpListener::bind(addr).await {
            let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await;
        }
    });
}

fn subnet_broadcasts() -> Vec<String> {
    let mut out = vec![format!("255.255.255.255:{SHARE_UDP_PORT}")];
    for ip in get_local_ips() {
        let parts: Vec<&str> = ip.split('.').collect();
        if parts.len() == 4 {
            let b = format!("{}.{}.{}.255:{SHARE_UDP_PORT}", parts[0], parts[1], parts[2]);
            if !out.contains(&b) {
                out.push(b);
            }
        }
    }
    out
}

pub fn start_lan_discovery() {
    // Listener on UDP 47822
    tokio::spawn(async move {
        let Ok(sock) = tokio::net::UdpSocket::bind(("0.0.0.0", SHARE_UDP_PORT)).await else {
            return;
        };
        let _ = sock.set_broadcast(true);
        let mut buf = [0u8; 2048];
        loop {
            let Ok((n, from)) = sock.recv_from(&mut buf).await else {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                continue;
            };
            let Ok(j) = serde_json::from_slice::<Value>(&buf[..n]) else {
                continue;
            };
            if j.get("type").and_then(|v| v.as_str()) != Some("ht-lan") {
                continue;
            }
            let my_cid = read_connect_cfg()
                .get("clientId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let my_hid = SHARE_STATE.lock().map(|s| s.host_id.clone()).unwrap_or_default();
            let pcid = j.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
            let phid = j.get("hostId").and_then(|v| v.as_str()).unwrap_or("");
            if (!pcid.is_empty() && pcid == my_cid) || (!phid.is_empty() && phid == my_hid) {
                continue;
            }
            let ip = from.ip().to_string();
            let hname = j.get("hostName").and_then(|v| v.as_str()).unwrap_or("جهاز").to_string();
            let port = j.get("port").and_then(|v| v.as_u64()).unwrap_or(SHARE_HTTP_PORT as u64) as u16;
            let ver = j.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let key = if !pcid.is_empty() { pcid.to_string() } else { ip.clone() };
            let mut changed = false;
            if let Ok(mut st) = SHARE_STATE.lock() {
                let is_new = !st.peers.contains_key(&key);
                st.peers.insert(
                    key,
                    json!({
                        "hostId": phid,
                        "clientId": pcid,
                        "hostName": hname,
                        "ip": ip,
                        "port": port,
                        "version": ver,
                        "lastSeen": now_ms()
                    }),
                );
                if is_new {
                    changed = true;
                }
            }
            if changed {
                notify_share_update();
            }
        }
    });

    // Broadcaster every 3 seconds when sharing is activated
    tokio::spawn(async move {
        let Ok(sock) = tokio::net::UdpSocket::bind("0.0.0.0:0").await else {
            return;
        };
        let _ = sock.set_broadcast(true);
        loop {
            let db = read_db_cached();
            if is_lan_share_enabled(db.as_ref()) {
                let c = read_connect_cfg();
                let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
                let (hid, ver) = SHARE_STATE
                    .lock()
                    .map(|s| (s.host_id.clone(), s.app_version.clone()))
                    .unwrap_or_else(|_| (String::new(), "2.0.5".into()));
                let pkt = json!({
                    "type": "ht-lan",
                    "hostId": hid,
                    "clientId": cid,
                    "hostName": host_name(),
                    "port": SHARE_HTTP_PORT,
                    "version": ver
                })
                .to_string();
                for dest in subnet_broadcasts() {
                    let _ = sock.send_to(pkt.as_bytes(), &dest).await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
    });
}

async fn share_info() -> impl IntoResponse {
    let db = read_db_cached();
    let c = read_connect_cfg();
    let (hid, hver) = SHARE_STATE
        .lock()
        .map(|s| (s.host_id.clone(), s.app_version.clone()))
        .unwrap_or_else(|_| (String::new(), "2.0.0".into()));
    (
        StatusCode::OK,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        json!({
            "ok": true,
            "hostId": hid,
            "hostClientId": c.get("clientId").and_then(|v| v.as_str()).unwrap_or(""),
            "hostName": host_name(),
            "hostVersion": hver,
            "port": SHARE_HTTP_PORT,
            "activated": is_host_activated(db.as_ref()),
            "ips": get_local_ips()
        })
        .to_string(),
    )
}

async fn share_rev(headers: HeaderMap) -> impl IntoResponse {
    if let Err((st, body)) = auth_client_headers(&headers) {
        return (st, [(axum::http::header::CONTENT_TYPE, "application/json")], body);
    }
    let rev = crate::db::current_share_rev_tag();
    (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], json!({"rev": rev}).to_string())
}

async fn share_db_get(headers: HeaderMap, Query(_q): Query<HashMap<String, String>>) -> impl IntoResponse {
    let (db, _cid) = match auth_client_headers(&headers) {
        Ok(x) => x,
        Err((st, body)) => return (st, HeaderMap::new(), body.into_bytes()),
    };
    let rev = crate::db::current_share_rev_tag();
    let mut out_hdr = HeaderMap::new();
    out_hdr.insert("content-type", HeaderValue::from_static("application/json"));
    if let Ok(v) = HeaderValue::from_str(&rev) {
        out_hdr.insert("x-db-rev", v);
    }
    let payload_bytes = serde_json::to_vec(&db).unwrap_or_default();

    let accepts_gz = headers
        .get("accept-encoding")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.contains("gzip"))
        .unwrap_or(false);
    if accepts_gz {
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        if enc.write_all(&payload_bytes).is_ok() {
            if let Ok(gz) = enc.finish() {
                out_hdr.insert("content-encoding", HeaderValue::from_static("gzip"));
                return (StatusCode::OK, out_hdr, gz);
            }
        }
    }
    (StatusCode::OK, out_hdr, payload_bytes)
}

async fn share_db_post(headers: HeaderMap, body: String) -> impl IntoResponse {
    if let Err((st, b)) = auth_client_headers(&headers) {
        return (st, [(axum::http::header::CONTENT_TYPE, "application/json")], b);
    }
    flush_adms_db_now();
    let incoming: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(_) => return (StatusCode::BAD_REQUEST, [(axum::http::header::CONTENT_TYPE, "application/json")], json!({"ok": false}).to_string()),
    };
    let mut cur = read_db_file().unwrap_or_else(|| json!({}));
    if incoming.get("_patch").and_then(|v| v.as_i64()) == Some(2) {
        apply_db_patch(&mut cur, &incoming, PROTECTED_SETTINGS);
    } else {
        let (patch, _) = compute_db_patch(None, &incoming, PROTECTED_SETTINGS);
        apply_db_patch(&mut cur, &patch, PROTECTED_SETTINGS);
    }
    if let Err(e) = write_db_file(&cur) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            json!({"ok": false, "error": e}).to_string(),
        );
    }
    if let Ok(st) = SHARE_STATE.lock() {
        if let Some(ref app) = st.app {
            let _ = app.emit("db:reload", ());
        }
    }
    (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], json!({"ok": true, "rev": crate::db::current_share_rev_tag()}).to_string())
}

async fn share_adms_status(headers: HeaderMap) -> impl IntoResponse {
    if let Err((st, b)) = auth_client_headers(&headers) {
        return (st, [(axum::http::header::CONTENT_TYPE, "application/json")], b);
    }
    (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], get_adms_status_payload().to_string())
}

async fn share_adms_action(headers: HeaderMap, body: String) -> impl IntoResponse {
    let (cur, _cid) = match auth_client_headers(&headers) {
        Ok(x) => x,
        Err((st, b)) => return (st, [(axum::http::header::CONTENT_TYPE, "application/json")], b),
    };
    let req_v: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
    let act = req_v.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let pl = req_v.get("payload").cloned().unwrap_or_else(|| json!({}));
    let res = match act {
        "pushToDevices" => {
            let sns = resolve_target_sns(Some(&pl), Some(&cur));
            let mut queued = 0;
            for sn in &sns {
                queued += queue_full_sync_to_sn(sn, &cur);
            }
            notify_adms_progress();
            json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
        }
        "pullFromDevices" => {
            let sns = resolve_target_sns(Some(&pl), Some(&cur));
            if let Ok(mut st) = ADMS_STATE.lock() {
                st.pull_until = now_ms() + 5 * 60 * 1000;
            }
            let mut queued = 0;
            for sn in &sns {
                for cmd in ["DATA QUERY USERINFO", "DATA QUERY FINGERTMP", "DATA QUERY BIODATA", "DATA QUERY USERPIC", "CHECK"] {
                    if queue_adms_cmd(sn, cmd) {
                        queued += 1;
                    }
                }
            }
            notify_adms_progress();
            json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
        }
        "syncTime" => {
            let sns = resolve_target_sns(Some(&pl), Some(&cur));
            let tz = pl.get("timezone").and_then(|v| v.as_i64()).map(|n| n as i32).unwrap_or_else(|| get_adms_timezone(Some(&cur)));
            let mut queued = 0;
            for sn in &sns {
                if queue_adms_cmd(sn, &format!("SET OPTION TimeZone={tz}")) {
                    queued += 1;
                }
                if queue_adms_cmd(sn, "CHECK") {
                    queued += 1;
                }
            }
            notify_adms_progress();
            json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued, "timezone": tz})
        }
        "syncCutoff" => {
            let sns = resolve_target_sns(Some(&pl), Some(&cur));
            let cmds = build_cutoff_timezone_cmds(Some(&cur));
            let mut queued = 0;
            for sn in &sns {
                for cmd in &cmds {
                    if queue_adms_cmd(sn, cmd) {
                        queued += 1;
                    }
                }
            }
            notify_adms_progress();
            json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
        }
        "probeDevice" => probe_adms_device_impl(&pl).await,
        "reboot" => {
            if let Some(sn) = pl.get("sn").and_then(|v| v.as_str()) {
                queue_adms_cmd(sn, "REBOOT");
                notify_adms_progress();
                json!({"ok": true})
            } else {
                json!({"ok": false})
            }
        }
        "pushUsers" => {
            let manual = pl.get("manual").and_then(|v| v.as_bool()).unwrap_or(false);
            if !manual && !is_auto_push_enabled(Some(&cur)) {
                json!({"ok": true, "skipped": true, "okCount": 0, "failCount": 0, "queued": 0})
            } else {
                let sns = resolve_target_sns(Some(&pl), Some(&cur));
                let users = pl.get("users").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                let inc = pl.get("includeTemplates").and_then(|v| v.as_bool()).unwrap_or(false);
                let queued = queue_students_to_sns(&sns, &users, Some(&cur), inc);
                json!({"ok": !sns.is_empty(), "okCount": sns.len(), "count": sns.len(), "failCount": 0, "queued": queued})
            }
        }
        "deleteUsers" => {
            if !is_auto_push_enabled(Some(&cur)) {
                json!({"ok": true, "skipped": true, "okCount": 0, "failCount": 0, "queued": 0})
            } else {
                let mut queued = 0;
                if let Some(ids) = pl.get("userIds").and_then(|v| v.as_array()) {
                    for id in ids {
                        let sid = crate::logic::value_to_str(id);
                        queued += queue_adms_all(&format!("DATA DELETE USERINFO PIN={sid}"), None);
                    }
                }
                json!({"ok": queued > 0, "okCount": queued, "failCount": 0, "queued": queued})
            }
        }
        "pushUserPhoto" => {
            let uid = pl.get("userId").map(crate::logic::value_to_str).unwrap_or_default();
            let data_url = pl.get("dataUrl").and_then(|v| v.as_str()).unwrap_or("");
            if uid.is_empty() {
                json!({"ok": false})
            } else if data_url.is_empty() {
                let q = queue_adms_all(&format!("DATA DELETE USERPIC PIN={uid}"), None);
                json!({"ok": q > 0, "queued": q})
            } else if let Some((_, b64)) = data_url.split_once(',') {
                if let Ok(raw) = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64) {
                    let q = queue_adms_all(
                        &format!("DATA UPDATE USERPIC PIN={uid}\tFileName={uid}.jpg\tSize={}\tContent={b64}", raw.len()),
                        None,
                    );
                    json!({"ok": q > 0, "queued": q})
                } else {
                    json!({"ok": false})
                }
            } else {
                json!({"ok": false})
            }
        }
        "cancelCmd" => {
            let id = pl.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
            let ok = ADMS_STATE
                .lock()
                .map(|mut st| {
                    let mut found_sn = None;
                    if let Some(e) = st.cmd_log.iter_mut().find(|x| x.id == id && x.status == "pending") {
                        e.status = "cancelled".into();
                        found_sn = Some(e.sn.clone());
                    }
                    if let Some(sn) = found_sn {
                        if let Some(q) = st.queues.get_mut(&sn) {
                            q.retain(|x| x.id != id);
                        }
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            if ok {
                notify_adms_progress();
            }
            json!({"ok": ok})
        }
        "cancelAll" => {
            let target_sn = pl.get("sn").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let cancelled = ADMS_STATE
                .lock()
                .map(|mut st| {
                    let mut n = 0usize;
                    for (sn, q) in st.queues.iter_mut() {
                        if !target_sn.is_empty() && sn != &target_sn {
                            continue;
                        }
                        n += q.len();
                        q.clear();
                    }
                    for e in st.cmd_log.iter_mut() {
                        if e.status == "pending" && (target_sn.is_empty() || e.sn == target_sn) {
                            e.status = "cancelled".into();
                        }
                    }
                    n
                })
                .unwrap_or(0);
            notify_adms_progress();
            json!({"ok": true, "cancelled": cancelled})
        }
        "smsSendBatch" => {
            let kind = pl.get("kind").and_then(|v| v.as_str()).unwrap_or("late").to_string();
            let Some(mut d) = read_db_file() else {
                return (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], json!({"ok": false, "error": "تعذر قراءة قاعدة البيانات"}).to_string());
            };
            let app_opt = SHARE_STATE.lock().ok().and_then(|s| s.app.clone());
            let r = crate::sms::sms_send_batch(&kind, &mut d, app_opt.as_ref()).await;
            let sent = r.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
            if sent > 0 {
                flush_adms_db_now();
                if let Some(mut fresh) = read_db_file() {
                    let lbl = if kind == "late" { "تأخير" } else { "غياب" };
                    append_activity_log(&mut fresh, "sys", &format!("SMS يدوي ({lbl}): تم إرسال {sent} رسالة"));
                    let _ = write_db_file(&fresh);
                    if let Some(ref app) = app_opt {
                        let _ = app.emit("db:reload", ());
                    }
                }
            }
            r
        }
        "smsSendCustom" => {
            let kind = pl.get("kind").and_then(|v| v.as_str()).unwrap_or("late").to_string();
            let recipients = pl.get("recipients").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let Some(mut d) = read_db_file() else {
                return (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], json!({"ok": false, "error": "تعذر قراءة قاعدة البيانات"}).to_string());
            };
            let app_opt = SHARE_STATE.lock().ok().and_then(|s| s.app.clone());
            let r = crate::sms::sms_send_custom(&kind, &recipients, &mut d, app_opt.as_ref()).await;
            let sent = r.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
            if sent > 0 {
                flush_adms_db_now();
                if let Some(mut fresh) = read_db_file() {
                    let lbl = if kind == "late" { "تأخير" } else { "غياب" };
                    append_activity_log(&mut fresh, "sys", &format!("SMS من التقرير ({lbl}): تم إرسال {sent} رسالة"));
                    let _ = write_db_file(&fresh);
                    if let Some(ref app) = app_opt {
                        let _ = app.emit("db:reload", ());
                    }
                }
            }
            r
        }
        "smsSendTest" => {
            let api_base = pl.get("apiBase").and_then(|v| v.as_str()).unwrap_or("");
            let token = pl.get("token").and_then(|v| v.as_str()).unwrap_or("");
            let sender = pl.get("sender").and_then(|v| v.as_str()).unwrap_or("");
            let phone = pl.get("phone").and_then(|v| v.as_str()).unwrap_or("");
            let message = pl.get("message").and_then(|v| v.as_str()).unwrap_or("");
            if token.trim().is_empty() || sender.trim().is_empty() {
                json!({"ok": false, "error": "أدخل مفتاح الربط (Token) واسم المرسل أولاً"})
            } else {
                let res = crate::sms::sms_send_one(api_base, token, sender, phone, message).await;
                if let Some(mut d) = read_db_file() {
                    match &res {
                        Ok(()) => crate::sms::append_sms_log(&mut d, "test", "رسالة تجريبية", phone, message, true, ""),
                        Err(e) => crate::sms::append_sms_log(&mut d, "test", "رسالة تجريبية", phone, message, false, e),
                    }
                    let _ = write_db_file(&d);
                    if let Ok(st) = SHARE_STATE.lock() {
                        if let Some(ref app) = st.app {
                            let _ = app.emit("db:reload", ());
                        }
                    }
                }
                match res {
                    Ok(()) => json!({"ok": true}),
                    Err(e) => json!({"ok": false, "error": e}),
                }
            }
        }
        "tgRestart" => {
            crate::telegram::start_telegram_bot().await;
            crate::telegram::get_tg_status()
        }
        "tgStatus" => crate::telegram::get_tg_status(),
        _ => json!({"ok": false, "error": "Unknown ADMS action"}),
    };
    (StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "application/json")], res.to_string())
}

async fn share_lan_connect_handler(ConnectInfo(addr): ConnectInfo<SocketAddr>, body: String) -> impl IntoResponse {
    let req_v: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
    let cur_db = read_db_cached();
    if !is_lan_share_enabled(cur_db.as_ref()) {
        return (
            StatusCode::FORBIDDEN,
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            json!({"ok": false, "error": "مشاركة الصلاحية غير مفعّلة على هذا الجهاز"}).to_string(),
        );
    }
    let cid = req_v.get("clientId").and_then(|v| v.as_str()).unwrap_or("");
    let cname = req_v.get("clientName").and_then(|v| v.as_str()).unwrap_or("جهاز");
    let cip = addr.ip().to_string();
    if let Some(blk) = reverse_connect_block(cid) {
        return (
            StatusCode::CONFLICT,
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            json!({"ok": false, "error": blk}).to_string(),
        );
    }
    let token = random_hex(16);
    if let Some(mut db) = read_db_file() {
        if let Some(o) = db.as_object_mut() {
            let s = o.entry("settings".to_string()).or_insert_with(|| json!({}));
            if let Some(so) = s.as_object_mut() {
                let sc = so.entry("sharedClients".to_string()).or_insert_with(|| json!([]));
                if let Some(arr) = sc.as_array_mut() {
                    arr.retain(|x| x.get("clientId").and_then(|v| v.as_str()) != Some(cid));
                    arr.push(json!({"clientId": cid, "clientName": cname, "ip": cip, "token": token, "approvedAt": now_ms()}));
                }
            }
        }
        append_activity_log(&mut db, "sys", &format!("اتصال مباشر من الشبكة المحلية: {cname} ({cip})"));
        let _ = write_db_file(&db);
        if let Ok(st) = SHARE_STATE.lock() {
            if let Some(ref app) = st.app {
                let _ = app.emit("db:reload", ());
            }
        }
    }
    let c = read_connect_cfg();
    let hver = SHARE_STATE.lock().map(|s| s.app_version.clone()).unwrap_or_else(|_| "2.0.5".into());
    notify_share_update();
    (
        StatusCode::OK,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        json!({
            "ok": true,
            "token": token,
            "hostName": host_name(),
            "hostClientId": c.get("clientId").and_then(|v| v.as_str()).unwrap_or(""),
            "hostVersion": hver
        })
        .to_string(),
    )
}
