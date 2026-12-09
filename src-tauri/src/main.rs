#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adms;
mod db;
mod excel;
mod logic;
mod share;
mod sms;
mod system;
mod telegram;

use base64::Engine;
use serde_json::{json, Value};
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

static IS_QUITTING: AtomicBool = AtomicBool::new(false);

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let was_hidden = !w.is_visible().unwrap_or(true);
        if was_hidden {
            let _ = app.emit("app:replaySplash", ());
        }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
async fn db_load(app: AppHandle) -> Value {
    adms::flush_adms_db_now();
    if let Some(c) = db::is_client_connected_cfg() {
        let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
        let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(share::SHARE_HTTP_PORT as u64) as u16;
        let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("");
        let ver = app.package_info().version.to_string();
        let key = format!("remote:{}", share::host_base_url(ip, port));
        let prev = db::DB_STATE.lock().ok().and_then(|st| {
            let (lk, lid) = st.last_remote_load.as_ref()?;
            if lk != &key {
                return None;
            }
            st.snapshots.iter().find(|(id, _, _)| id == lid).map(|(_, d, hr)| (d.clone(), hr.clone()))
        });
        let since = prev
            .as_ref()
            .filter(|(_, hr)| !hr.is_empty())
            .map(|(_, hr)| format!("?since={hr}"))
            .unwrap_or_default();
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap_or_default();
        let url = format!("{}/share/db{since}", share::host_base_url(ip, port));
        if let Ok(res) = client
            .get(&url)
            .header("x-share-token", token)
            .header("x-app-version", &ver)
            .send()
            .await
        {
            let status = res.status().as_u16();
            if res.status().is_success() {
                let host_rev = res.headers().get("x-db-rev").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                if let Ok(j) = res.json::<Value>().await {
                    if j.get("_unchanged").and_then(|v| v.as_bool()) == Some(true) {
                        if let Some((prev_db, _)) = prev {
                            return db::remember_db_snapshot(&key, prev_db, &host_rev);
                        }
                    }
                    if let Some(delta) = j.get("_delta") {
                        if let Some((mut next_db, _)) = prev {
                            if let Some(o) = next_db.as_object_mut() {
                                o.remove("_loadId");
                            }
                            logic::apply_db_patch(&mut next_db, delta, &[]);
                            return db::remember_db_snapshot(&key, next_db, &host_rev);
                        }
                    }
                    return db::remember_db_snapshot(&key, j, &host_rev);
                }
            } else if status == 426 {
                let j = res.json::<Value>().await.unwrap_or_else(|_| json!({}));
                let hv = j.get("hostVersion").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let _ = app.emit("share:versionMismatch", json!({"hostVersion": hv, "clientVersion": ver}));
                return json!({"_versionMismatch": true, "hostVersion": hv});
            } else if status == 401 {
                return json!({"_unauthorized": true});
            }
        }
        return json!({"_remoteOffline": true});
    }
    match db::read_db_file() {
        Some(d) => db::remember_db_snapshot("local", d, ""),
        None => Value::Null,
    }
}

#[tauri::command]
async fn db_save(app: AppHandle, db: Value) -> bool {
    adms::flush_adms_db_now();
    let load_id = db.get("_loadId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let base = if !load_id.is_empty() {
        db::get_snapshot(&load_id).map(|(d, _)| d)
    } else {
        None
    };
    if let Some(c) = db::is_client_connected_cfg() {
        let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
        let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(share::SHARE_HTTP_PORT as u64) as u16;
        let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("");
        let ver = app.package_info().version.to_string();
        let (patch, changes) = logic::compute_db_patch(base.as_ref(), &db, db::PROTECTED_SETTINGS);
        if changes == 0 {
            return true;
        }
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()
            .unwrap_or_default();
        let res = client
            .post(format!("{}/share/db", share::host_base_url(ip, port)))
            .header("x-share-token", token)
            .header("x-app-version", &ver)
            .json(&patch)
            .send()
            .await;
        if let Ok(r) = res {
            if r.status().is_success() {
                let new_rev = r
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|j| j.get("rev").map(|v| v.to_string()))
                    .unwrap_or_default();
                db::update_snapshot(&load_id, &db, &new_rev);
                return true;
            }
        }
        return false;
    }
    let to_write = if let (Some(base_db), Some(mut cur)) = (base, db::read_db_file()) {
        let (patch, changes) = logic::compute_db_patch(Some(&base_db), &db, &[]);
        if changes == 0 {
            return true;
        }
        logic::apply_db_patch(&mut cur, &patch, &[]);
        cur
    } else {
        db::strip_internal_keys(&db)
    };
    let ok = db::write_db_file(&to_write).is_ok();
    if ok {
        db::update_snapshot(&load_id, &to_write, "");
    }
    ok
}

#[tauri::command]
async fn device_push_users(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("pushUsers", opts).await;
    }
    let cur = db::read_db_cached();
    let manual = opts.get("manual").and_then(|v| v.as_bool()).unwrap_or(false);
    if !manual && !db::is_auto_push_enabled(cur.as_ref()) {
        return json!({"ok": true, "skipped": true, "okCount": 0, "failCount": 0, "queued": 0});
    }
    let sns = adms::resolve_target_sns(Some(&opts), cur.as_ref());
    let users = opts.get("users").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let inc = opts.get("includeTemplates").and_then(|v| v.as_bool()).unwrap_or(false);
    let queued = adms::queue_students_to_sns(&sns, &users, cur.as_ref(), inc);
    json!({"ok": !sns.is_empty(), "okCount": sns.len(), "count": sns.len(), "failCount": 0, "queued": queued})
}

#[tauri::command]
async fn device_delete_users(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("deleteUsers", opts).await;
    }
    let cur = db::read_db_cached();
    if !db::is_auto_push_enabled(cur.as_ref()) {
        return json!({"ok": true, "skipped": true, "okCount": 0, "failCount": 0, "queued": 0});
    }
    let mut queued = 0;
    if let Some(ids) = opts.get("userIds").and_then(|v| v.as_array()) {
        for id in ids {
            let sid = logic::value_to_str(id);
            queued += adms::queue_adms_all(&format!("DATA DELETE USERINFO PIN={sid}"), None);
        }
    }
    let sns = adms::resolve_target_sns(None, cur.as_ref());
    json!({"ok": !sns.is_empty(), "okCount": sns.len(), "failCount": 0, "queued": queued})
}

#[tauri::command]
async fn device_push_user_photo(opts: Value) -> Value {
    let uid = opts.get("userId").map(logic::value_to_str).unwrap_or_default();
    let data_url = opts.get("dataUrl").and_then(|v| v.as_str()).unwrap_or("");
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("pushUserPhoto", opts).await;
    }
    if uid.is_empty() {
        return json!({"ok": false});
    }
    if data_url.is_empty() {
        let q = adms::queue_adms_all(&format!("DATA DELETE USERPIC PIN={uid}"), None);
        return json!({"ok": q > 0, "queued": q});
    }
    if let Some((_, b64)) = data_url.split_once(',') {
        if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
            let q = adms::queue_adms_all(
                &format!("DATA UPDATE USERPIC PIN={uid}\tFileName={uid}.jpg\tSize={}\tContent={b64}", raw.len()),
                None,
            );
            return json!({"ok": q > 0, "queued": q});
        }
    }
    json!({"ok": false})
}

#[tauri::command]
async fn adms_status(app: AppHandle) -> Value {
    if let Some(c) = db::is_client_connected_cfg() {
        let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
        let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(share::SHARE_HTTP_PORT as u64) as u16;
        let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("");
        let ver = app.package_info().version.to_string();
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(6)).build().unwrap_or_default();
        if let Ok(r) = client
            .get(format!("{}/share/adms/status", share::host_base_url(ip, port)))
            .header("x-share-token", token)
            .header("x-app-version", &ver)
            .send()
            .await
        {
            if r.status().is_success() {
                if let Ok(j) = r.json::<Value>().await {
                    return j;
                }
            }
        }
    }
    adms::get_adms_status_payload()
}

#[tauri::command]
fn adms_restart() -> Value {
    adms::start_adms_server();
    adms::get_adms_status_payload()
}

#[tauri::command]
async fn adms_sync_all(opts: Value) -> Value {
    adms_push_to_devices(opts).await
}

#[tauri::command]
async fn adms_push_to_devices(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("pushToDevices", opts).await;
    }
    let Some(cur) = db::read_db_cached() else {
        return json!({"ok": false, "count": 0, "queued": 0});
    };
    let sns = adms::resolve_target_sns(Some(&opts), Some(&cur));
    let mut queued = 0;
    for sn in &sns {
        queued += adms::queue_full_sync_to_sn(sn, &cur);
    }
    adms::notify_adms_progress();
    json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
}

#[tauri::command]
async fn adms_pull_from_devices(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("pullFromDevices", opts).await;
    }
    let cur = db::read_db_cached();
    let sns = adms::resolve_target_sns(Some(&opts), cur.as_ref());
    if let Ok(mut st) = adms::ADMS_STATE.lock() {
        st.pull_until = logic::now_ms() + 5 * 60 * 1000;
    }
    let mut queued = 0;
    for sn in &sns {
        for cmd in ["DATA QUERY USERINFO", "DATA QUERY FINGERTMP", "DATA QUERY BIODATA", "DATA QUERY USERPIC", "CHECK"] {
            if adms::queue_adms_cmd(sn, cmd) {
                queued += 1;
            }
        }
    }
    adms::notify_adms_progress();
    json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
}

#[tauri::command]
async fn adms_sync_time(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("syncTime", opts).await;
    }
    let cur = db::read_db_cached();
    let sns = adms::resolve_target_sns(Some(&opts), cur.as_ref());
    let tz = opts.get("timezone").and_then(|v| v.as_i64()).map(|n| n as i32).unwrap_or_else(|| adms::get_adms_timezone(cur.as_ref()));
    let mut queued = 0;
    for sn in &sns {
        if adms::queue_adms_cmd(sn, &format!("SET OPTION TimeZone={tz}")) {
            queued += 1;
        }
        if adms::queue_adms_cmd(sn, "CHECK") {
            queued += 1;
        }
    }
    adms::notify_adms_progress();
    json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued, "timezone": tz})
}

#[tauri::command]
async fn adms_sync_cutoff(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("syncCutoff", opts).await;
    }
    let cur = db::read_db_cached();
    let sns = adms::resolve_target_sns(Some(&opts), cur.as_ref());
    let cmds = adms::build_cutoff_timezone_cmds(cur.as_ref());
    let mut queued = 0;
    for sn in &sns {
        for cmd in &cmds {
            if adms::queue_adms_cmd(sn, cmd) {
                queued += 1;
            }
        }
    }
    adms::notify_adms_progress();
    json!({"ok": !sns.is_empty(), "count": sns.len(), "queued": queued})
}

#[tauri::command]
async fn adms_cancel_cmd(id: u64) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("cancelCmd", json!({"id": id})).await;
    }
    let ok = adms::ADMS_STATE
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
        adms::notify_adms_progress();
    }
    json!({"ok": ok})
}

#[tauri::command]
async fn adms_cancel_all(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("cancelAll", opts).await;
    }
    let target_sn = opts.get("sn").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let cancelled = adms::ADMS_STATE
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
    adms::notify_adms_progress();
    json!({"ok": true, "cancelled": cancelled})
}

#[tauri::command]
async fn adms_reboot(sn: String) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("reboot", json!({"sn": sn})).await;
    }
    if sn.is_empty() {
        return json!({"ok": false});
    }
    adms::queue_adms_cmd(&sn, "REBOOT");
    adms::notify_adms_progress();
    json!({"ok": true})
}

#[tauri::command]
async fn adms_probe_device(opts: Value) -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("probeDevice", opts).await;
    }
    adms::probe_adms_device_impl(&opts).await
}

#[tauri::command]
async fn net_get_info() -> Value {
    tokio::task::spawn_blocking(system::net_get_info)
        .await
        .unwrap_or_else(|_| json!({"ok": false, "error": "تعذر قراءة إعدادات الشبكة"}))
}

#[tauri::command]
async fn net_set_static_ip(opts: Value) -> Value {
    tokio::task::spawn_blocking(move || system::net_set_static_ip(&opts))
        .await
        .unwrap_or_else(|_| json!({"ok": false, "error": "تعذر تثبيت عنوان IP"}))
}

#[tauri::command]
async fn net_set_dhcp(opts: Value) -> Value {
    let ad = opts.get("adapter").and_then(|v| v.as_str()).unwrap_or("").to_string();
    tokio::task::spawn_blocking(move || system::net_set_dhcp(&ad))
        .await
        .unwrap_or_else(|_| json!({"ok": false, "error": "تعذر التغيير إلى DHCP"}))
}

#[tauri::command]
fn share_status() -> Value {
    share::get_share_status_payload()
}

#[tauri::command]
fn share_accept_req(client_id: String) -> Value {
    let pin = format!("{:06}", (rand::random::<u32>() % 900_000) + 100_000);
    if let Ok(mut st) = share::SHARE_STATE.lock() {
        if let Some(r) = st.requests.get_mut(&client_id) {
            r["status"] = json!("pin_ready");
            r["pin"] = json!(pin);
        }
    }
    share::notify_share_update();
    json!({"ok": true, "pin": pin})
}

#[tauri::command]
fn share_reject_req(client_id: String) -> Value {
    if let Ok(mut st) = share::SHARE_STATE.lock() {
        if let Some(r) = st.requests.get_mut(&client_id) {
            r["status"] = json!("rejected");
        }
    }
    share::notify_share_update();
    json!({"ok": true})
}

#[tauri::command]
fn share_revoke_client(client_id: String) -> Value {
    if let Ok(mut st) = share::SHARE_STATE.lock() {
        st.client_seen.remove(&client_id);
    }
    if let Some(mut d) = db::read_db_file() {
        if let Some(arr) = d.pointer_mut("/settings/sharedClients").and_then(|v| v.as_array_mut()) {
            arr.retain(|x| x.get("clientId").and_then(|v| v.as_str()) != Some(client_id.as_str()));
        }
        let _ = db::write_db_file(&d);
    }
    share::notify_share_update();
    json!({"ok": true})
}

#[tauri::command]
fn share_set_connect_mode(app: AppHandle, enabled: bool) -> Value {
    let mut c = db::read_connect_cfg();
    if !enabled {
        c["enabled"] = json!(false);
        c["token"] = json!("");
        c["hostIp"] = json!("");
        c["hostName"] = json!("");
        c["hostClientId"] = json!("");
        share::stop_client_sync_stream();
        let _ = db::write_connect_cfg(&c);
        share::notify_share_update();
        let _ = app.emit("db:reload", ());
    }
    json!({"ok": true})
}

#[tauri::command]
fn share_reconnect_saved(app: AppHandle, host_ip: String) -> Value {
    let mut c = db::read_connect_cfg();
    let found = c
        .get("savedHosts")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|x| x.get("hostIp").and_then(|v| v.as_str()) == Some(host_ip.as_str())).cloned());
    if let Some(h) = found {
        c["enabled"] = json!(true);
        c["hostIp"] = h["hostIp"].clone();
        c["hostPort"] = h["hostPort"].clone();
        c["hostName"] = h["hostName"].clone();
        c["token"] = h["token"].clone();
        let _ = db::write_connect_cfg(&c);
        db::clear_remote_snapshots();
        share::start_client_sync_stream();
        share::notify_share_update();
        let _ = app.emit("db:reload", ());
        return json!({"ok": true});
    }
    json!({"ok": false, "error": "الجهاز غير موجود في القائمة المحفوظة"})
}

#[tauri::command]
fn share_forget_saved(host_ip: String) -> Value {
    let mut c = db::read_connect_cfg();
    if let Some(arr) = c.get_mut("savedHosts").and_then(|v| v.as_array_mut()) {
        arr.retain(|x| x.get("hostIp").and_then(|v| v.as_str()) != Some(host_ip.as_str()));
    }
    let _ = db::write_connect_cfg(&c);
    share::notify_share_update();
    json!({"ok": true})
}

#[tauri::command]
async fn share_recheck_host(app: AppHandle) -> Value {
    let Some(mut c) = db::is_client_connected_cfg() else {
        return json!({"ok": false, "error": "غير متصل بجهاز رئيسي"});
    };
    let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let port = c.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(share::SHARE_HTTP_PORT as u64) as u16;
    let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let ver = app.package_info().version.to_string();
    let base = share::host_base_url(&ip, port);
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(8)).build().unwrap_or_default();
    if let Ok(r) = client.get(format!("{base}/share/info")).send().await {
        if let Ok(j) = r.json::<Value>().await {
            let hv = j.get("hostVersion").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let matched = hv.is_empty() || hv == ver;
            if matched {
                // Verify token is still valid on the host; if 401, transparently re-handshake over LAN
                let rev_status = client
                    .get(format!("{base}/share/rev"))
                    .header("x-share-token", &token)
                    .header("x-app-version", &ver)
                    .send()
                    .await
                    .map(|resp| resp.status().as_u16())
                    .unwrap_or(0);
                if rev_status == 401 {
                    if let Ok(rc) = client
                        .post(format!("{base}/share/lan/connect"))
                        .header("x-app-version", &ver)
                        .json(&json!({"clientId": cid, "clientName": system::host_name()}))
                        .send()
                        .await
                    {
                        if let Ok(jd) = rc.json::<Value>().await {
                            if jd.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                                if let Some(new_tk) = jd.get("token").and_then(|v| v.as_str()) {
                                    if !new_tk.is_empty() {
                                        c["token"] = json!(new_tk);
                                        let _ = db::write_connect_cfg(&c);
                                    }
                                }
                            }
                        }
                    }
                }
                db::clear_remote_snapshots();
                share::start_client_sync_stream();
                let _ = app.emit("share:hostOffline", false);
            }
            return json!({
                "ok": true,
                "match": matched,
                "versionMismatch": !matched,
                "hostVersion": hv,
                "clientVersion": ver
            });
        }
    }
    json!({"ok": false, "offline": true, "error": "تعذر الوصول للجهاز الرئيسي"})
}

#[tauri::command]
async fn share_lan_connect(app: AppHandle, ip: String, port: Option<u16>, hostname: Option<String>, client_id: Option<String>) -> Value {
    let target_ip = ip.trim().to_string();
    if target_ip.is_empty() {
        return json!({"ok": false, "error": "أدخل عنوان IP للجهاز أولاً"});
    }
    let target_port = port.unwrap_or(share::SHARE_HTTP_PORT);
    let hname = hostname.unwrap_or_default();
    let tcid = client_id.unwrap_or_default();
    if !tcid.is_empty() && share::active_share_client_ids().contains(&tcid) {
        return json!({"ok": false, "error": format!("الجهاز «{}» متصل بلوحتك حالياً — لا يمكن الاتصال بلوحته في نفس الوقت", if hname.is_empty() { &tcid } else { &hname })});
    }
    let mut c = db::read_connect_cfg();
    let cid = c.get("clientId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let ver = app.package_info().version.to_string();
    let base = share::host_base_url(&target_ip, target_port);
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap_or_default();
    let res = match client
        .post(format!("{base}/share/lan/connect"))
        .header("x-app-version", &ver)
        .json(&json!({
            "clientId": cid,
            "clientName": system::host_name()
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return json!({"ok": false, "error": "تعذر الوصول للجهاز، تأكد أنه على نفس الشبكة ومفعّل مشاركة الصلاحية"}),
    };
    let data: Value = res.json().await.unwrap_or_else(|_| json!({}));
    if data.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        return json!({"ok": false, "error": data.get("error").and_then(|v| v.as_str()).unwrap_or("تعذر الاتصال بالجهاز")});
    }
    let token = data.get("token").and_then(|v| v.as_str()).unwrap_or("");
    let hv = data.get("hostVersion").and_then(|v| v.as_str()).unwrap_or("");
    if !hv.is_empty() && hv != ver {
        return json!({"ok": false, "error": format!("إصدار الجهاز الآخر (v{hv}) مختلف عن إصدارك (v{ver}) — حدّث الجهازين لنفس الإصدار")});
    }
    c["enabled"] = json!(true);
    c["hostIp"] = json!(target_ip);
    c["hostPort"] = json!(target_port);
    c["hostName"] = json!(data.get("hostName").and_then(|v| v.as_str()).unwrap_or(&hname));
    c["hostClientId"] = json!(data.get("hostClientId").and_then(|v| v.as_str()).unwrap_or(&tcid));
    c["token"] = json!(token);
    let _ = db::write_connect_cfg(&c);
    db::clear_remote_snapshots();
    telegram::stop_telegram_bot();
    share::start_client_sync_stream();
    share::notify_share_update();
    let _ = app.emit("db:reload", ());
    json!({"ok": true, "hostName": c["hostName"]})
}

#[tauri::command]
async fn file_save(app: AppHandle, name: String, content: String, bom: bool) -> Value {
    let picked = app.dialog().file().set_file_name(&name).blocking_save_file();
    let Some(fp) = picked.and_then(|p| p.into_path().ok()) else {
        return Value::Null;
    };
    let text = if bom { format!("\u{feff}{content}") } else { content };
    match fs::write(&fp, text) {
        Ok(()) => Value::String(fp.to_string_lossy().to_string()),
        Err(_) => Value::Null,
    }
}

#[tauri::command]
async fn file_xlsx(app: AppHandle, name: String, sheets: Vec<Value>) -> Result<Value, String> {
    let picked = app
        .dialog()
        .file()
        .set_file_name(&name)
        .add_filter("Excel", &["xlsx"])
        .blocking_save_file();
    let Some(fp) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(Value::Null);
    };
    excel::save_xlsx_to_path(&fp, &sheets)?;
    Ok(Value::String(fp.to_string_lossy().to_string()))
}

#[tauri::command]
async fn file_open(app: AppHandle) -> Value {
    let picked = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file();
    let Some(fp) = picked.and_then(|p| p.into_path().ok()) else {
        return Value::Null;
    };
    match fs::read_to_string(&fp) {
        Ok(s) => Value::String(s),
        Err(_) => Value::Null,
    }
}

#[tauri::command]
async fn file_open_photo(app: AppHandle) -> Value {
    let picked = app
        .dialog()
        .file()
        .add_filter("Images", &["jpg", "jpeg", "png", "webp"])
        .blocking_pick_file();
    let Some(fp) = picked.and_then(|p| p.into_path().ok()) else {
        return Value::Null;
    };
    let ext = fp.extension().and_then(|s| s.to_str()).unwrap_or("jpeg").to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    match fs::read(&fp) {
        Ok(bytes) => {
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            Value::String(format!("data:{mime};base64,{b64}"))
        }
        Err(_) => Value::Null,
    }
}

#[tauri::command]
async fn file_open_xlsx(app: AppHandle) -> Result<Value, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Excel / CSV", &["xlsx", "xls", "csv"])
        .blocking_pick_file();
    let Some(fp) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(Value::Null);
    };
    let rows = excel::read_xlsx_rows(&fp)?;
    Ok(json!(rows))
}

#[tauri::command]
fn app_data_dir() -> String {
    db::data_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn app_open_backups_dir() {
    let dir = db::backups_dir().to_string_lossy().to_string();
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer.exe").arg(dir).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(dir).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
}

#[tauri::command]
fn backups_list() -> Value {
    db::list_backups()
}

#[tauri::command]
fn backups_create_now() -> Value {
    db::create_backup_now()
}

#[tauri::command]
fn backups_restore_file(app: AppHandle, name: String) -> Value {
    let r = db::restore_backup_file(&name);
    if r.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let _ = app.emit("db:reload", ());
    }
    r
}

#[tauri::command]
fn app_notify(app: AppHandle, title: String, body: String, _page: String) -> bool {
    if let Some(d) = db::read_db_cached() {
        if d.pointer("/settings/desktopNotif").and_then(|v| v.as_bool()) == Some(false) {
            return false;
        }
    }
    app.notification().builder().title(title).body(body).show().is_ok()
}

#[tauri::command]
fn app_get_auto_launch() -> bool {
    system::get_auto_launch()
}

#[tauri::command]
fn app_set_auto_launch(enabled: bool) -> bool {
    system::set_auto_launch(enabled)
}

#[tauri::command]
async fn tg_restart() -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("tgRestart", json!({})).await;
    }
    telegram::start_telegram_bot().await;
    telegram::get_tg_status()
}

#[tauri::command]
async fn tg_status() -> Value {
    if db::is_client_connected_cfg().is_some() {
        return share::proxy_adms_to_host("tgStatus", json!({})).await;
    }
    telegram::get_tg_status()
}

#[tauri::command]
async fn sms_balance(api_base: String, token: String) -> Value {
    sms::sms_get_balance(&api_base, &token).await
}

#[tauri::command]
async fn sms_send_batch(app: AppHandle, kind: String) -> Value {
    if db::is_client_connected_cfg().is_some() {
        let r = share::proxy_adms_to_host("smsSendBatch", json!({"kind": kind})).await;
        let _ = app.emit("db:reload", ());
        return r;
    }
    let Some(mut db) = db::read_db_file() else {
        return json!({"ok": false, "error": "تعذر قراءة قاعدة البيانات"});
    };
    let res = sms::sms_send_batch(&kind, &mut db, Some(&app)).await;
    let sent = res.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
    let failed = res.get("failed").and_then(|v| v.as_u64()).unwrap_or(0);
    if sent > 0 || failed > 0 {
        if sent > 0 {
            let lbl = if kind == "late" { "تأخير" } else { "غياب" };
            db::append_activity_log(&mut db, "sys", &format!("SMS يدوي ({lbl}): تم إرسال {sent} رسالة"));
        }
        let _ = db::write_db_file(&db);
        let _ = app.emit("db:reload", ());
    }
    res
}

#[tauri::command]
async fn sms_send_custom(app: AppHandle, kind: String, recipients: Vec<Value>) -> Value {
    if db::is_client_connected_cfg().is_some() {
        let r = share::proxy_adms_to_host("smsSendCustom", json!({"kind": kind, "recipients": recipients})).await;
        let _ = app.emit("db:reload", ());
        return r;
    }
    let Some(mut db) = db::read_db_file() else {
        return json!({"ok": false, "error": "تعذر قراءة قاعدة البيانات"});
    };
    let res = sms::sms_send_custom(&kind, &recipients, &mut db, Some(&app)).await;
    let sent = res.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
    let failed = res.get("failed").and_then(|v| v.as_u64()).unwrap_or(0);
    if sent > 0 || failed > 0 {
        if sent > 0 {
            let lbl = if kind == "late" { "تأخير" } else { "غياب" };
            db::append_activity_log(&mut db, "sys", &format!("SMS من التقرير ({lbl}): تم إرسال {sent} رسالة"));
        }
        let _ = db::write_db_file(&db);
        let _ = app.emit("db:reload", ());
    }
    res
}

#[tauri::command]
async fn sms_send_test(app: AppHandle, api_base: String, token: String, sender: String, phone: String, message: String) -> Value {
    if db::is_client_connected_cfg().is_some() {
        let r = share::proxy_adms_to_host(
            "smsSendTest",
            json!({"apiBase": api_base, "token": token, "sender": sender, "phone": phone, "message": message}),
        )
        .await;
        let _ = app.emit("db:reload", ());
        return r;
    }
    if token.trim().is_empty() || sender.trim().is_empty() {
        return json!({"ok": false, "error": "أدخل مفتاح الربط (Token) واسم المرسل أولاً"});
    }
    let res = sms::sms_send_one(&api_base, &token, &sender, &phone, &message).await;
    if let Some(mut db) = db::read_db_file() {
        match &res {
            Ok(()) => sms::append_sms_log(&mut db, "test", "رسالة تجريبية", &phone, &message, true, ""),
            Err(e) => sms::append_sms_log(&mut db, "test", "رسالة تجريبية", &phone, &message, false, e),
        }
        let _ = db::write_db_file(&db);
        let _ = app.emit("db:reload", ());
    }
    match res {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn update_check(app: AppHandle) -> Value {
    system::check_update(&app.package_info().version.to_string()).await
}

#[tauri::command]
async fn update_download_only(app: AppHandle, download_url: String, version: String) -> Value {
    system::download_update_only(&app, &download_url, &version).await
}

#[tauri::command]
async fn update_apply_downloaded(app: AppHandle, file_path: String) -> Value {
    if file_path.is_empty() || !std::path::Path::new(&file_path).exists() {
        return json!({"ok": false, "error": "ملف التحديث غير موجود"});
    }
    let is_upd = file_path.to_lowercase().contains("update");
    if let Err(e) = system::launch_installer_exe(&file_path, is_upd) {
        return json!({"ok": false, "error": e});
    }
    IS_QUITTING.store(true, Ordering::SeqCst);
    let app_clone = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        app_clone.exit(0);
    });
    json!({"ok": true, "restarting": true})
}

#[tauri::command]
async fn update_install(app: AppHandle, download_url: String) -> Value {
    IS_QUITTING.store(true, Ordering::SeqCst);
    system::install_update(&app, &download_url).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let ver = app.package_info().version.to_string();
            system::cleanup_old_update_files(&ver);
            adms::set_app_handle(handle.clone());
            telegram::set_app_handle(handle.clone());
            share::set_app_handle(handle.clone(), ver);

            // System Tray
            let open_i = MenuItem::with_id(app, "open", "فتح HawazinTime", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "إغلاق نهائي", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_i, &quit_i])?;
            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("HawazinTime — نظام الحضور والانصراف")
                .menu(&menu)
                .on_menu_event(|app, ev| match ev.id.as_ref() {
                    "open" => show_main_window(app),
                    "quit" => {
                        IS_QUITTING.store(true, Ordering::SeqCst);
                        adms::flush_adms_db_now();
                        app.exit(0);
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
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            // Minimize to tray on close
            if let Some(win) = app.get_webview_window("main") {
                let win_c = win.clone();
                let h_c = handle.clone();
                win.on_window_event(move |ev| {
                    if let WindowEvent::CloseRequested { api, .. } = ev {
                        if !IS_QUITTING.load(Ordering::SeqCst) {
                            let to_tray = db::read_db_cached()
                                .and_then(|d| d.pointer("/settings/minimizeToTray").and_then(|v| v.as_bool()))
                                .unwrap_or(true);
                            if to_tray {
                                api.prevent_close();
                                let _ = h_c.emit("app:lockOnClose", ());
                                let _ = win_c.hide();
                            }
                        }
                    }
                });
            }

            // Background services
            db::run_daily_auto_backup();
            tauri::async_runtime::spawn(async move {
                adms::start_adms_server();
                share::start_share_server();
                share::start_client_sync_stream();
                telegram::start_telegram_bot().await;
            });

            // Periodic background tasks
            let handle_bg = handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut tick: u64 = 0;
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                    tick += 1;
                    adms::check_adms_heartbeat().await;
                    if tick % 2 == 0 {
                        telegram::check_daily_auto_report().await;
                        sms::check_daily_auto_sms(&handle_bg).await;
                    }
                    if tick % 1080 == 0 {
                        db::run_daily_auto_backup();
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_load,
            db_save,
            device_push_users,
            device_delete_users,
            device_push_user_photo,
            adms_status,
            adms_restart,
            adms_sync_all,
            adms_push_to_devices,
            adms_pull_from_devices,
            adms_sync_time,
            adms_sync_cutoff,
            adms_cancel_cmd,
            adms_cancel_all,
            adms_reboot,
            adms_probe_device,
            net_get_info,
            net_set_static_ip,
            net_set_dhcp,
            share_status,
            share_accept_req,
            share_reject_req,
            share_revoke_client,
            share_set_connect_mode,
            share_reconnect_saved,
            share_forget_saved,
            share_recheck_host,
            share_lan_connect,
            file_save,
            file_xlsx,
            file_open,
            file_open_photo,
            file_open_xlsx,
            app_data_dir,
            app_open_backups_dir,
            backups_list,
            backups_create_now,
            backups_restore_file,
            app_notify,
            app_get_auto_launch,
            app_set_auto_launch,
            tg_restart,
            tg_status,
            sms_balance,
            sms_send_batch,
            sms_send_custom,
            sms_send_test,
            app_version,
            update_check,
            update_download_only,
            update_apply_downloaded,
            update_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running HawazinTime");
}
