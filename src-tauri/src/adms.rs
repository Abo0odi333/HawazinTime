use crate::db::{
    append_activity_log, count_student_templates, is_auto_push_enabled, read_db_cached,
    read_db_file, write_db_file,
};
use crate::logic::{now_ms, value_to_str};
use crate::system::get_local_ips;
use axum::extract::{ConnectInfo, Query};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;
use base64::Engine;
use chrono::{Local, NaiveDateTime, TimeZone};
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::sync::oneshot;

#[derive(Clone, Debug)]
pub struct AdmsCmdEntry {
    pub id: u64,
    pub sn: String,
    pub body: String,
    pub cmd: String,
    pub label: String,
    pub status: String,
    pub created_at: i64,
    pub sent_at: i64,
    pub done_at: i64,
}

pub struct AdmsState {
    pub running: bool,
    pub port: u16,
    pub error: String,
    pub connected_sns: HashSet<String>,
    pub synced_sns: HashSet<String>,
    pub last_seen: HashMap<String, i64>,
    pub alerted_offline: HashSet<String>,
    pub queues: HashMap<String, Vec<AdmsCmdEntry>>,
    pub cmd_log: Vec<AdmsCmdEntry>,
    pub cmd_seq: u64,
    pub pull_until: i64,
    pub shutdown_tx: Option<oneshot::Sender<()>>,
    pub dirty_db: Option<Value>,
    pub dirty_first_ts: i64,
    pub pending_punch_log: usize,
    pub server_gen: u64,
    pub app: Option<AppHandle>,
}

static ADMS_DB_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

pub static ADMS_STATE: Lazy<Mutex<AdmsState>> = Lazy::new(|| {
    Mutex::new(AdmsState {
        running: false,
        port: 80,
        error: String::new(),
        connected_sns: HashSet::new(),
        synced_sns: HashSet::new(),
        last_seen: HashMap::new(),
        alerted_offline: HashSet::new(),
        queues: HashMap::new(),
        cmd_log: Vec::new(),
        cmd_seq: 1,
        pull_until: 0,
        shutdown_tx: None,
        dirty_db: None,
        dirty_first_ts: 0,
        pending_punch_log: 0,
        server_gen: 0,
        app: None,
    })
});

pub fn set_app_handle(app: AppHandle) {
    if let Ok(mut st) = ADMS_STATE.lock() {
        st.app = Some(app);
    }
}

pub fn describe_adms_cmd(cmd_body: &str) -> String {
    let s = cmd_body.trim();
    let pin = s
        .split(['\t', ' '])
        .find_map(|p| {
            let lower = p.to_lowercase();
            if lower.starts_with("pin=") {
                Some(p[4..].to_string())
            } else {
                None
            }
        })
        .unwrap_or_default();
    let up = s.to_uppercase();
    if up.starts_with("DATA UPDATE USERINFO") {
        format!("رفع/تحديث طالب ({pin})")
    } else if up.starts_with("DATA UPDATE USERPIC") {
        format!("رفع صورة طالب ({pin})")
    } else if up.starts_with("DATA DELETE USERPIC") {
        format!("حذف صورة طالب ({pin})")
    } else if up.starts_with("DATA UPDATE FINGERTMP") {
        format!("نسخ بصمة طالب ({pin})")
    } else if up.starts_with("DATA UPDATE BIODATA") {
        format!("نسخ بصمة حيوية لطالب ({pin})")
    } else if up.starts_with("DATA DELETE USERINFO") {
        format!("حذف طالب ({pin})")
    } else if up.starts_with("DATA QUERY USERINFO") {
        "سحب قائمة الطلاب والأسماء".into()
    } else if up.starts_with("DATA QUERY FINGERTMP") {
        "سحب قوالب بصمات الأصابع".into()
    } else if up.starts_with("DATA QUERY BIODATA") {
        "سحب البصمات الحيوية (BIODATA)".into()
    } else if up.starts_with("DATA QUERY USERPIC") {
        "سحب صور الطلاب".into()
    } else if up.starts_with("SET OPTION TIMEZONE=") {
        "ضبط المنطقة الزمنية للجهاز".into()
    } else if up.starts_with("DATA UPDATE TIMEZONE") || up.starts_with("DATA UPDATE ACCGROUP") {
        "تحديث الحد الزمني للتبصيم".into()
    } else if up.starts_with("DATA QUERY ATTLOG") || up == "CHECK" {
        "سحب سجلات البصمات".into()
    } else if up == "REBOOT" {
        "إعادة تشغيل الجهاز".into()
    } else if up == "INFO" {
        "فحص حالة وعدّادات الجهاز".into()
    } else {
        s.chars().take(48).collect()
    }
}

pub fn notify_adms_progress() {
    let payload = get_adms_status_payload();
    if let Ok(st) = ADMS_STATE.lock() {
        if let Some(ref app) = st.app {
            let _ = app.emit("adms:progress", payload);
        }
    }
}

pub fn queue_adms_cmd(sn: &str, cmd_body: &str) -> bool {
    if sn.is_empty() || cmd_body.is_empty() {
        return false;
    }
    let Ok(mut st) = ADMS_STATE.lock() else {
        return false;
    };
    let q = st.queues.entry(sn.to_string()).or_default();
    if q.iter().any(|x| x.status == "pending" && x.body == cmd_body) {
        return true;
    }
    let id = st.cmd_seq;
    st.cmd_seq += 1;
    let entry = AdmsCmdEntry {
        id,
        sn: sn.to_string(),
        body: cmd_body.to_string(),
        cmd: format!("C:{id}:{cmd_body}"),
        label: describe_adms_cmd(cmd_body),
        status: "pending".to_string(),
        created_at: now_ms(),
        sent_at: 0,
        done_at: 0,
    };
    let q = st.queues.entry(sn.to_string()).or_default();
    q.push(entry.clone());
    if q.len() > 25_000 {
        let excess = q.len() - 25_000;
        q.drain(0..excess);
    }
    st.cmd_log.insert(0, entry);
    if st.cmd_log.len() > 300 {
        st.cmd_log.truncate(300);
    }
    true
}

pub fn resolve_target_sns(opts: Option<&Value>, db: Option<&Value>) -> Vec<String> {
    if let Some(o) = opts {
        if let Some(arr) = o.get("sns").and_then(|v| v.as_array()) {
            let list: Vec<String> = arr
                .iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect();
            if !list.is_empty() {
                let mut uniq = Vec::new();
                for s in list {
                    if !uniq.contains(&s) {
                        uniq.push(s);
                    }
                }
                return uniq;
            }
        }
        if let Some(sn) = o.get("sn").and_then(|v| v.as_str()) {
            let s = sn.trim();
            if !s.is_empty() {
                return vec![s.to_string()];
            }
        }
    }
    let mut set = HashSet::new();
    if let Ok(st) = ADMS_STATE.lock() {
        for sn in &st.connected_sns {
            set.insert(sn.clone());
        }
    }
    if let Some(d) = db {
        if let Some(devs) = d.get("devices").and_then(|v| v.as_array()) {
            for dev in devs {
                if let Some(sn) = dev.get("sn").and_then(|v| v.as_str()) {
                    if !sn.trim().is_empty() {
                        set.insert(sn.trim().to_string());
                    }
                }
            }
        }
    }
    set.into_iter().collect()
}

pub fn queue_adms_all(cmd_body: &str, exclude_sn: Option<&str>) -> usize {
    let db = read_db_cached();
    let sns = resolve_target_sns(None, db.as_ref());
    let mut queued = 0;
    for sn in sns {
        if exclude_sn == Some(sn.as_str()) {
            continue;
        }
        if queue_adms_cmd(&sn, cmd_body) {
            queued += 1;
        }
    }
    notify_adms_progress();
    queued
}

pub fn queue_students_to_sns(sns: &[String], users: &[Value], db: Option<&Value>, include_templates: bool) -> usize {
    let mut by_id: HashMap<String, Value> = HashMap::new();
    if let Some(d) = db {
        if let Some(arr) = d.get("students").and_then(|v| v.as_array()) {
            for s in arr {
                let id = value_to_str(s.get("id").unwrap_or(&Value::Null));
                if !id.is_empty() {
                    by_id.insert(id, s.clone());
                }
            }
        }
    }
    let fp_tpls = db.and_then(|d| d.get("fpTemplates")).and_then(|v| v.as_object());
    let bio_tpls = db.and_then(|d| d.get("bioTemplates")).and_then(|v| v.as_object());

    let mut queued = 0;
    for st in users {
        let id = value_to_str(st.get("id").unwrap_or(&Value::Null));
        if id.is_empty() {
            continue;
        }
        let full = by_id.get(&id).unwrap_or(st);
        let nm = st
            .get("name")
            .or_else(|| full.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or(&id)
            .replace(['\t', '\r', '\n'], " ");
        let is_admin = st
            .get("isAdmin")
            .or_else(|| full.get("isAdmin"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let pri = if is_admin { 14 } else { 0 };
        let card = st
            .get("card")
            .or_else(|| full.get("card"))
            .map(value_to_str)
            .unwrap_or_default();
        let photo = st
            .get("photo")
            .or_else(|| full.get("photo"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        for sn in sns {
            if queue_adms_cmd(
                sn,
                &format!("DATA UPDATE USERINFO PIN={id}\tName={nm}\tPri={pri}\tPasswd=\tCard={card}\tGrp=1\tTZ=0000000100000000"),
            ) {
                queued += 1;
            }
            if let Some((_, b64)) = photo.split_once(',') {
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
                    if queue_adms_cmd(
                        sn,
                        &format!("DATA UPDATE USERPIC PIN={id}\tFileName={id}.jpg\tSize={}\tContent={b64}", raw.len()),
                    ) {
                        queued += 1;
                    }
                }
            }
            if include_templates {
                if let Some(tpls) = fp_tpls {
                    for tp in tpls.values() {
                        let tid = value_to_str(tp.get("id").unwrap_or(&Value::Null));
                        let tmp = tp.get("tmp").and_then(|v| v.as_str()).unwrap_or("");
                        if tid == id && !tmp.is_empty() {
                            let fid = value_to_str(tp.get("fid").unwrap_or(&json!("0")));
                            let sz = tp.get("size").and_then(|v| v.as_u64()).unwrap_or(tmp.len() as u64);
                            if queue_adms_cmd(
                                sn,
                                &format!("DATA UPDATE FINGERTMP PIN={tid}\tFID={fid}\tSize={sz}\tValid=1\tTMP={tmp}"),
                            ) {
                                queued += 1;
                            }
                        }
                    }
                }
                if let Some(bios) = bio_tpls {
                    for bt in bios.values() {
                        let tid = value_to_str(bt.get("id").unwrap_or(&Value::Null));
                        let tmp = bt.get("tmp").and_then(|v| v.as_str()).unwrap_or("");
                        if tid == id && !tmp.is_empty() {
                            let no = value_to_str(bt.get("no").unwrap_or(&json!("0")));
                            let idx = value_to_str(bt.get("index").unwrap_or(&json!("0")));
                            let val = value_to_str(bt.get("valid").unwrap_or(&json!("1")));
                            let dur = value_to_str(bt.get("duress").unwrap_or(&json!("0")));
                            let tp = value_to_str(bt.get("type").unwrap_or(&json!("1")));
                            let maj = value_to_str(bt.get("majorVer").unwrap_or(&json!("10")));
                            let min = value_to_str(bt.get("minorVer").unwrap_or(&json!("0")));
                            let fmt = value_to_str(bt.get("format").unwrap_or(&json!("0")));
                            if queue_adms_cmd(
                                sn,
                                &format!("DATA UPDATE BIODATA Pin={tid}\tNo={no}\tIndex={idx}\tValid={val}\tDuress={dur}\tType={tp}\tMajorVer={maj}\tMinorVer={min}\tFormat={fmt}\tTmp={tmp}"),
                            ) {
                                queued += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    notify_adms_progress();
    queued
}

pub fn queue_full_sync_to_sn(sn: &str, db: &Value) -> usize {
    let students = db.get("students").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    queue_students_to_sns(&[sn.to_string()], &students, Some(db), true)
}

pub fn get_adms_timezone(db: Option<&Value>) -> i32 {
    db.and_then(|d| d.get("settings"))
        .and_then(|v| v.get("adms"))
        .and_then(|v| v.get("timezone"))
        .and_then(|v| v.as_i64())
        .map(|n| n as i32)
        .unwrap_or(3)
}

pub fn build_cutoff_timezone_cmds(db: Option<&Value>) -> Vec<String> {
    let enabled = db
        .and_then(|d| d.get("settings"))
        .and_then(|v| v.get("deviceCutoffEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let parse_hhmm = |s: &str| -> u64 {
        let mut it = s.split(':');
        let h = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
        let m = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
        h * 100 + m
    };
    let encode_window = |from_s: &str, to_s: &str| -> u64 {
        (parse_hhmm(from_s) << 16) + parse_hhmm(to_s)
    };
    let def_shift_id = db
        .and_then(|d| d.get("settings"))
        .and_then(|v| v.get("defaultShift"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let shifts = db.and_then(|d| d.get("shifts")).and_then(|v| v.as_array());
    let def_sh = shifts.and_then(|arr| {
        arr.iter()
            .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(def_shift_id))
            .or_else(|| arr.first())
    });
    let custom_start = db
        .and_then(|d| d.pointer("/settings/deviceCutoffStart"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let custom_end = db
        .and_then(|d| d.pointer("/settings/deviceCutoffEnd"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let prep = custom_start.unwrap_or_else(|| {
        def_sh.and_then(|s| s.get("prep")).and_then(|v| v.as_str()).unwrap_or("06:15")
    });
    let late_to = custom_end.unwrap_or_else(|| {
        def_sh.and_then(|s| s.get("lateTo")).and_then(|v| v.as_str()).unwrap_or("08:30")
    });
    let wk: HashSet<usize> = db
        .and_then(|d| d.get("settings"))
        .and_then(|v| v.get("weekend"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_u64().map(|n| n as usize)).collect())
        .unwrap_or_else(|| [5, 6].into_iter().collect());

    let (start_s, end_s) = if enabled { (prep, late_to) } else { ("00:00", "23:59") };
    let open_win = encode_window(start_s, end_s);
    let start_num = parse_hhmm(start_s);
    let end_num = parse_hhmm(end_s);
    let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let mut parts: Vec<String> = days
        .iter()
        .enumerate()
        .map(|(idx, dn)| {
            let w = if enabled && wk.contains(&idx) { 0 } else { open_win };
            format!("{dn}Time1={w}\t{dn}Time2=0\t{dn}Time3=0")
        })
        .collect();
    for h in 1..=3 {
        parts.push(format!("Hol{h}Time1=0\tHol{h}Time2=0\tHol{h}Time3=0"));
    }
    let acc_parts: Vec<String> = days
        .iter()
        .enumerate()
        .map(|(idx, dn)| {
            let (st, en) = if enabled && wk.contains(&idx) { (0, 0) } else { (start_num, end_num) };
            format!("{dn}Start={st:04}\t{dn}End={en:04}")
        })
        .collect();
    let body = parts.join("\t");
    let acc_body = acc_parts.join("\t");
    vec![
        format!("DATA UPDATE timezone TimezoneId=1\t{body}"),
        format!("DATA UPDATE TIMEZONE TimezoneId=1\t{body}"),
        format!("DATA UPDATE AccTimeZone UID=1\t{acc_body}"),
        "DATA UPDATE AccGroup ID=1\tVerify=0\tValidHoliday=0\tTZ=1;1;0;0".to_string(),
        "RELOAD OPTIONS".to_string(),
    ]
}

pub fn flush_adms_db_now() {
    let (to_write, app_opt) = {
        let Ok(mut st) = ADMS_STATE.lock() else {
            return;
        };
        st.dirty_first_ts = 0;
        let Some(mut db) = st.dirty_db.take() else {
            return;
        };
        if st.pending_punch_log > 0 {
            let n = st.pending_punch_log;
            st.pending_punch_log = 0;
            append_activity_log(&mut db, "sync", &format!("ADMS: استلام {n} بصمة فورية من أجهزة البصمة"));
        }
        (db, st.app.clone())
    };
    if write_db_file(&to_write).is_ok() {
        if let Some(app) = app_opt {
            let _ = app.emit("db:reload", ());
        }
    }
}

fn schedule_adms_flush() {
    let need_immediate = {
        let Ok(mut st) = ADMS_STATE.lock() else {
            return;
        };
        let now = now_ms();
        if st.dirty_first_ts == 0 {
            st.dirty_first_ts = now;
        }
        now - st.dirty_first_ts >= 1500
    };
    if need_immediate {
        flush_adms_db_now();
        return;
    }
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        let should = ADMS_STATE
            .lock()
            .map(|st| st.dirty_db.is_some())
            .unwrap_or(false);
        if should {
            flush_adms_db_now();
        }
    });
}

fn parse_kv_line(line: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for part in line.split('\t') {
        if let Some((k, v)) = part.split_once('=') {
            out.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    out
}

fn touch_adms_device(db: &mut Value, sn: &str, req_ip: &str) -> (String, String) {
    let ip = req_ip.trim_start_matches("::ffff:").to_string();
    let Some(db_obj) = db.as_object_mut() else {
        return (sn.to_string(), sn.to_string());
    };
    let devs = db_obj
        .entry("devices".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Some(arr) = devs.as_array_mut() {
        if let Some(dev) = arr.iter_mut().find(|d| d.get("sn").and_then(|v| v.as_str()) == Some(sn)) {
            if let Some(obj) = dev.as_object_mut() {
                obj.insert("status".into(), "online".into());
                obj.insert("lastSync".into(), now_ms().into());
                let cur_ip = obj.get("ip").and_then(|v| v.as_str()).unwrap_or("");
                if !ip.is_empty() && ip != "127.0.0.1" && (cur_ip.is_empty() || cur_ip == "0.0.0.0") {
                    obj.insert("ip".into(), ip.into());
                }
                let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or(sn).to_string();
                let nm = obj.get("name").and_then(|v| v.as_str()).unwrap_or(sn).to_string();
                return (id, nm);
            }
        }
        let short_name = sn.chars().rev().take(4).collect::<String>().chars().rev().collect::<String>();
        let id = format!("adms-{sn}");
        arr.push(json!({
            "id": id,
            "name": short_name,
            "ip": if ip.is_empty() { "0.0.0.0" } else { &ip },
            "port": 4370,
            "sn": sn,
            "area": "ADMS",
            "status": "online",
            "lastLogTs": 0,
            "lastSync": now_ms(),
            "userCount": 0,
            "logCount": 0
        }));
        append_activity_log(db, "sync", &format!("ADMS: اتصال جهاز بصمة جديد ({sn})"));
        return (id, short_name);
    }
    (sn.to_string(), sn.to_string())
}

fn handle_adms_post_data(sn: &str, table: &str, raw_body: &str, req_ip: &str) {
    let _db_guard = ADMS_DB_LOCK.lock();
    let (mut db, was_dirty, pull_active, app_opt) = {
        let Ok(mut st) = ADMS_STATE.lock() else {
            return;
        };
        let taken = st.dirty_db.take();
        let was_d = taken.is_some();
        let db_opt = taken.or_else(read_db_file);
        let Some(d) = db_opt else {
            return;
        };
        (d, was_d, now_ms() < st.pull_until, st.app.clone())
    };

    let (dev_id, _dev_name) = touch_adms_device(&mut db, sn, req_ip);
    let mut dirty = false;
    let mut new_punches = 0usize;
    let mut broadcasts: Vec<String> = Vec::new();
    let lines: Vec<&str> = raw_body.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();

    if table == "ATTLOG" {
        let mut punch_keys: HashSet<String> = HashSet::new();
        if let Some(arr) = db.get("punches").and_then(|v| v.as_array()) {
            for p in arr {
                if let Some(a) = p.as_array() {
                    if a.len() >= 2 {
                        punch_keys.insert(format!("{}|{}", value_to_str(&a[0]), a[1].as_i64().unwrap_or(0)));
                    }
                }
            }
        }
        let def_dept = db
            .get("departments")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|d| d.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let mut existing_ids: HashSet<String> = db
            .get("students")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|s| value_to_str(s.get("id").unwrap_or(&Value::Null))).collect())
            .unwrap_or_default();

        for line in lines {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 2 {
                continue;
            }
            let pin = cols[0].trim();
            let ts_str = cols[1].trim();
            let ts_ms = NaiveDateTime::parse_from_str(ts_str, "%Y-%m-%d %H:%M:%S")
                .ok()
                .and_then(|ndt| Local.from_local_datetime(&ndt).single())
                .map(|dt| dt.timestamp_millis());
            let Some(ts) = ts_ms else {
                continue;
            };
            if pin.is_empty() {
                continue;
            }
            let k = format!("{pin}|{ts}");
            if punch_keys.contains(&k) {
                continue;
            }
            punch_keys.insert(k);
            if let Some(arr) = db.as_object_mut().and_then(|o| {
                o.entry("punches".to_string())
                    .or_insert_with(|| Value::Array(Vec::new()))
                    .as_array_mut()
            }) {
                arr.push(json!([pin, ts, dev_id]));
            }
            if !existing_ids.contains(pin) {
                existing_ids.insert(pin.to_string());
                if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                    arr.push(json!({
                        "id": pin,
                        "name": format!("طالب {pin}"),
                        "dept": def_dept,
                        "shift": "",
                        "fromDevice": true,
                        "onDevice": true
                    }));
                }
            }
            dirty = true;
            new_punches += 1;
            if let Some(ref app) = app_opt {
                let _ = app.emit("device:rtPunch", json!({"deviceId": dev_id, "userId": pin, "timeMs": ts}));
            }
        }
        if new_punches > 0 {
            if let Some(devs) = db.get_mut("devices").and_then(|v| v.as_array_mut()) {
                if let Some(d) = devs.iter_mut().find(|x| x.get("sn").and_then(|v| v.as_str()) == Some(sn)) {
                    let cur = d.get("logCount").and_then(|v| v.as_u64()).unwrap_or(0);
                    d["logCount"] = json!(cur + new_punches as u64);
                }
            }
        }
    } else if matches!(
        table,
        "OPERLOG" | "USER" | "USERINFO" | "FINGERTMP" | "USERPIC" | "BIODATA" | "BIOPHOTO"
    ) {
        let def_dept = db
            .get("departments")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|d| d.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(o) = db.as_object_mut() {
            o.entry("fpTemplates".to_string()).or_insert_with(|| json!({}));
            o.entry("bioTemplates".to_string()).or_insert_with(|| json!({}));
        }

        for line in lines {
            if line.starts_with("USER ") || line.starts_with("USERINFO ") {
                if !pull_active {
                    continue;
                }
                let rest = line
                    .strip_prefix("USERINFO ")
                    .or_else(|| line.strip_prefix("USER "))
                    .unwrap_or("");
                let kv = parse_kv_line(rest);
                let Some(pin) = kv.get("PIN").filter(|s| !s.is_empty()) else {
                    continue;
                };
                let nm = kv.get("Name").cloned().unwrap_or_default();
                let pri = kv.get("Pri").and_then(|v| v.parse::<i32>().ok()).unwrap_or(0);
                let card = kv.get("Card").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
                let cnt = count_student_templates(&db, pin);

                if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                    if let Some(st) = arr.iter_mut().find(|s| value_to_str(s.get("id").unwrap_or(&Value::Null)) == *pin) {
                        st["onDevice"] = json!(true);
                        let cur_nm = st.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if !nm.is_empty() && (cur_nm.is_empty() || cur_nm == format!("طالب {pin}")) {
                            st["name"] = json!(nm);
                            dirty = true;
                        }
                        if pri == 14 && st.get("isAdmin").and_then(|v| v.as_bool()) != Some(true) {
                            st["isAdmin"] = json!(true);
                            dirty = true;
                        }
                        if cnt > 0 && st.get("fpCount").and_then(|v| v.as_u64()) != Some(cnt as u64) {
                            st["fpCount"] = json!(cnt);
                            dirty = true;
                        }
                    } else {
                        let mut ns = json!({
                            "id": pin,
                            "name": if nm.is_empty() { format!("طالب {pin}") } else { nm },
                            "dept": def_dept,
                            "shift": "",
                            "card": card,
                            "isAdmin": pri == 14,
                            "fromDevice": true,
                            "onDevice": true
                        });
                        if cnt > 0 {
                            ns["fpCount"] = json!(cnt);
                        }
                        arr.push(ns);
                        dirty = true;
                    }
                }
            } else if line.starts_with("FP ") || line.starts_with("FINGERTMP ") {
                let rest = line
                    .strip_prefix("FINGERTMP ")
                    .or_else(|| line.strip_prefix("FP "))
                    .unwrap_or("");
                let kv = parse_kv_line(rest);
                let pin = kv.get("PIN").cloned().unwrap_or_default();
                let fid = kv.get("FID").cloned().unwrap_or_else(|| "0".into());
                let tmp = kv.get("TMP").cloned().unwrap_or_default();
                if pin.is_empty() || tmp.is_empty() {
                    continue;
                }
                let sz = kv.get("Size").and_then(|v| v.parse::<usize>().ok()).unwrap_or(tmp.len());
                let key = format!("{pin}|{fid}");
                let changed = db
                    .get("fpTemplates")
                    .and_then(|m| m.get(&key))
                    .and_then(|v| v.get("tmp"))
                    .and_then(|v| v.as_str())
                    != Some(tmp.as_str());
                if let Some(m) = db.get_mut("fpTemplates").and_then(|v| v.as_object_mut()) {
                    m.insert(key, json!({"id": pin, "fid": fid, "size": sz, "valid": 1, "tmp": tmp}));
                }
                let cnt = count_student_templates(&db, &pin);
                if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                    if let Some(st) = arr.iter_mut().find(|s| value_to_str(s.get("id").unwrap_or(&Value::Null)) == pin) {
                        st["onDevice"] = json!(true);
                        if st.get("fpCount").and_then(|v| v.as_u64()) != Some(cnt as u64) {
                            st["fpCount"] = json!(cnt);
                            dirty = true;
                        }
                    }
                }
                if changed {
                    dirty = true;
                    broadcasts.push(format!("DATA UPDATE FINGERTMP PIN={pin}\tFID={fid}\tSize={sz}\tValid=1\tTMP={tmp}"));
                }
            } else if line.starts_with("BIODATA ") {
                let rest = line.strip_prefix("BIODATA ").unwrap_or("");
                let kv = parse_kv_line(rest);
                let pin = kv.get("Pin").or_else(|| kv.get("PIN")).cloned().unwrap_or_default();
                let tp = kv.get("Type").cloned().unwrap_or_else(|| "1".into());
                let no = kv.get("No").or_else(|| kv.get("FID")).cloned().unwrap_or_else(|| "0".into());
                let tmp = kv.get("Tmp").or_else(|| kv.get("TMP")).cloned().unwrap_or_default();
                if pin.is_empty() || tmp.is_empty() {
                    continue;
                }
                let idx = kv.get("Index").cloned().unwrap_or_else(|| "0".into());
                let val = kv.get("Valid").cloned().unwrap_or_else(|| "1".into());
                let dur = kv.get("Duress").cloned().unwrap_or_else(|| "0".into());
                let maj = kv.get("MajorVer").cloned().unwrap_or_else(|| "10".into());
                let min = kv.get("MinorVer").cloned().unwrap_or_else(|| "0".into());
                let fmt = kv.get("Format").cloned().unwrap_or_else(|| "0".into());
                let key = format!("{pin}|{tp}|{no}");
                let changed = db
                    .get("bioTemplates")
                    .and_then(|m| m.get(&key))
                    .and_then(|v| v.get("tmp"))
                    .and_then(|v| v.as_str())
                    != Some(tmp.as_str());
                if let Some(m) = db.get_mut("bioTemplates").and_then(|v| v.as_object_mut()) {
                    m.insert(
                        key,
                        json!({"id": pin, "type": tp, "no": no, "index": idx, "valid": val, "duress": dur, "majorVer": maj, "minorVer": min, "format": fmt, "tmp": tmp}),
                    );
                }
                let cnt = count_student_templates(&db, &pin);
                if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                    if let Some(st) = arr.iter_mut().find(|s| value_to_str(s.get("id").unwrap_or(&Value::Null)) == pin) {
                        st["onDevice"] = json!(true);
                        if st.get("fpCount").and_then(|v| v.as_u64()) != Some(cnt as u64) {
                            st["fpCount"] = json!(cnt);
                            dirty = true;
                        }
                    }
                }
                if changed {
                    dirty = true;
                    broadcasts.push(format!("DATA UPDATE BIODATA Pin={pin}\tNo={no}\tIndex={idx}\tValid={val}\tDuress={dur}\tType={tp}\tMajorVer={maj}\tMinorVer={min}\tFormat={fmt}\tTmp={tmp}"));
                }
            } else if line.starts_with("USERPIC ") || line.starts_with("BIOPHOTO ") {
                let rest = line
                    .strip_prefix("USERPIC ")
                    .or_else(|| line.strip_prefix("BIOPHOTO "))
                    .unwrap_or("");
                let kv = parse_kv_line(rest);
                let pin = kv
                    .get("PIN")
                    .cloned()
                    .or_else(|| kv.get("FileName").map(|f| f.split('.').next().unwrap_or("").to_string()))
                    .unwrap_or_default();
                let content = kv.get("Content").cloned().unwrap_or_default();
                if pin.is_empty() || content.is_empty() {
                    continue;
                }
                if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                    if let Some(st) = arr.iter_mut().find(|s| value_to_str(s.get("id").unwrap_or(&Value::Null)) == pin) {
                        let has_photo = st.get("photo").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                        if pull_active || !has_photo {
                            st["photo"] = json!(format!("data:image/jpeg;base64,{content}"));
                            dirty = true;
                        }
                    }
                }
            }
        }
    }

    if dirty || was_dirty {
        if let Ok(mut st) = ADMS_STATE.lock() {
            st.dirty_db = Some(db);
            st.pending_punch_log += new_punches;
        }
        schedule_adms_flush();
    }
    for cmd in broadcasts {
        queue_adms_all(&cmd, Some(sn));
    }
}

pub fn get_adms_status_payload() -> Value {
    let now = now_ms();
    let Ok(st) = ADMS_STATE.lock() else {
        return json!({"running": false, "port": 80, "ips": get_local_ips(), "connected": [], "devices": [], "totalPending": 0, "pullActive": false, "cmdLog": [], "error": ""});
    };
    let mut sns: HashSet<String> = HashSet::new();
    for s in &st.connected_sns {
        sns.insert(s.clone());
    }
    for s in st.last_seen.keys() {
        sns.insert(s.clone());
    }
    for s in st.queues.keys() {
        sns.insert(s.clone());
    }
    let mut total_pending = 0usize;
    let mut devices = Vec::new();
    let mut connected = Vec::new();
    for sn in sns {
        let last_seen = st.last_seen.get(&sn).copied().unwrap_or(0);
        let online = last_seen > 0 && (now - last_seen) <= 90_000 && !st.alerted_offline.contains(&sn);
        let pend = st
            .queues
            .get(&sn)
            .map(|q| q.iter().filter(|x| x.status == "pending").count())
            .unwrap_or(0);
        let recent_sent = st
            .cmd_log
            .iter()
            .any(|x| x.sn == sn && x.status == "sent" && (now - x.sent_at) <= 15_000);
        let transferring = online && (pend > 0 || recent_sent || now < st.pull_until);
        total_pending += pend;
        if online {
            connected.push(sn.clone());
        }
        devices.push(json!({
            "sn": sn,
            "lastSeen": last_seen,
            "pending": pend,
            "online": online,
            "transferring": transferring,
            "state": if !online { "offline" } else if transferring { "transferring" } else { "online" },
            "offline": !online
        }));
    }
    let cmd_log: Vec<Value> = st
        .cmd_log
        .iter()
        .take(120)
        .map(|x| {
            json!({
                "id": x.id,
                "sn": x.sn,
                "label": x.label,
                "status": x.status,
                "createdAt": x.created_at,
                "sentAt": x.sent_at,
                "doneAt": x.done_at
            })
        })
        .collect();
    json!({
        "running": st.running,
        "port": st.port,
        "ips": get_local_ips(),
        "connected": connected,
        "devices": devices,
        "totalPending": total_pending,
        "pullActive": now < st.pull_until,
        "cmdLog": cmd_log,
        "error": st.error
    })
}

pub fn stop_adms_server() {
    if let Ok(mut st) = ADMS_STATE.lock() {
        st.running = false;
        if let Some(tx) = st.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

pub fn start_adms_server() {
    stop_adms_server();
    if let Some(mut db) = read_db_file() {
        let mut ch = false;
        if let Some(devs) = db.get_mut("devices").and_then(|v| v.as_array_mut()) {
            for d in devs {
                if d.get("status").and_then(|v| v.as_str()) != Some("offline") {
                    d["status"] = json!("offline");
                    ch = true;
                }
            }
        }
        if ch {
            let _ = write_db_file(&db);
        }
    }
    let db = read_db_cached();
    let enabled = db
        .as_ref()
        .and_then(|d| d.get("settings"))
        .and_then(|v| v.get("adms"))
        .and_then(|v| v.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if !enabled {
        if let Ok(mut st) = ADMS_STATE.lock() {
            st.error.clear();
        }
        return;
    }
    let port = db
        .as_ref()
        .and_then(|d| d.get("settings"))
        .and_then(|v| v.get("adms"))
        .and_then(|v| v.get("port"))
        .and_then(|v| v.as_u64())
        .unwrap_or(80)
        .clamp(1, 65535) as u16;

    let (tx, rx) = oneshot::channel::<()>();
    let my_gen = if let Ok(mut st) = ADMS_STATE.lock() {
        st.port = port;
        st.error.clear();
        st.shutdown_tx = Some(tx);
        st.server_gen += 1;
        st.server_gen
    } else {
        return;
    };

    tauri::async_runtime::spawn(async move {
        // Give previous listener a brief moment to release the port on restart
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        let app = Router::new()
            .route("/iclock/cdata", get(adms_cdata_get).post(adms_cdata_post))
            .route("/iclock/getrequest", get(adms_getrequest))
            .route("/iclock/devicecmd", post(adms_devicecmd))
            .fallback(get(|| async { "HawazinTime ADMS Server Running" }));

        let addr = SocketAddr::from(([0, 0, 0, 0], port));
        match tokio::net::TcpListener::bind(addr).await {
            Ok(listener) => {
                if let Ok(mut st) = ADMS_STATE.lock() {
                    if st.server_gen != my_gen {
                        return;
                    }
                    st.running = true;
                    st.error.clear();
                }
                notify_adms_progress();
                let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
                    .with_graceful_shutdown(async {
                        let _ = rx.await;
                    })
                    .await;
                if let Ok(mut st) = ADMS_STATE.lock() {
                    if st.server_gen == my_gen {
                        st.running = false;
                    }
                }
                notify_adms_progress();
            }
            Err(e) => {
                if let Ok(mut st) = ADMS_STATE.lock() {
                    if st.server_gen == my_gen {
                        st.running = false;
                        st.error = if e.kind() == std::io::ErrorKind::AddrInUse {
                            format!("المنفذ {port} مستخدم بالفعل")
                        } else {
                            e.to_string()
                        };
                    }
                }
                notify_adms_progress();
            }
        }
    });
}

fn mark_sn_seen(sn: &str, req_ip: &str) {
    if sn.is_empty() {
        return;
    }
    let was_alerted = {
        let Ok(mut st) = ADMS_STATE.lock() else {
            return;
        };
        st.connected_sns.insert(sn.to_string());
        st.last_seen.insert(sn.to_string(), now_ms());
        st.alerted_offline.remove(sn)
    };
    if was_alerted {
        let _db_guard = ADMS_DB_LOCK.lock();
        flush_adms_db_now();
        if let Some(mut cur_db) = read_db_file() {
            let (_id, nm) = touch_adms_device(&mut cur_db, sn, req_ip);
            append_activity_log(&mut cur_db, "sync", &format!("ADMS: عودة اتصال جهاز البصمة {nm} ({sn})"));
            let _ = write_db_file(&cur_db);
            let sn_s = sn.to_string();
            let nm_s = nm.clone();
            tokio::spawn(async move {
                crate::telegram::send_alert_all(&format!("✅ عاد اتصال جهاز البصمة «{nm_s}» (SN: {sn_s})")).await;
            });
            if let Ok(st) = ADMS_STATE.lock() {
                if let Some(ref app) = st.app {
                    let _ = app.emit("db:reload", ());
                }
            }
        }
    }
}

async fn adms_cdata_get(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
) -> (StatusCode, String) {
    let sn = q.get("SN").cloned().unwrap_or_default();
    let ip = addr.ip().to_string();
    mark_sn_seen(&sn, &ip);
    let mut tz = 3;
    if !sn.is_empty() {
        let _db_guard = ADMS_DB_LOCK.lock();
        flush_adms_db_now();
        if let Some(mut cur_db) = read_db_file() {
            touch_adms_device(&mut cur_db, &sn, &ip);
            tz = get_adms_timezone(Some(&cur_db));
            let _ = write_db_file(&cur_db);
            let need_sync = ADMS_STATE
                .lock()
                .map(|mut st| st.synced_sns.insert(sn.clone()))
                .unwrap_or(false);
            if need_sync && is_auto_push_enabled(Some(&cur_db)) {
                queue_full_sync_to_sn(&sn, &cur_db);
            }
            if let Ok(st) = ADMS_STATE.lock() {
                if let Some(ref app) = st.app {
                    let _ = app.emit("db:reload", ());
                }
            }
        }
    }
    let reply = format!(
        "GET OPTION FROM: {sn}\nATTLOGStamp=0\nOPERLOGStamp=0\nATTPHOTOStamp=0\nErrorDelay=30\nDelay=5\nTransTimes=00:00;14:05\nTransInterval=1\nTransFlag=TransData AttLog\tOpLog\tAttPhoto\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tUserPic\tBioData\nTimeZone={tz}\nRealtime=1\nEncrypt=0\n"
    );
    (StatusCode::OK, reply)
}

async fn adms_cdata_post(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
    body: String,
) -> (StatusCode, String) {
    let sn = q.get("SN").cloned().unwrap_or_default();
    let table = q.get("table").cloned().unwrap_or_default().to_uppercase();
    let ip = addr.ip().to_string();
    mark_sn_seen(&sn, &ip);
    handle_adms_post_data(&sn, &table, &body, &ip);
    (StatusCode::OK, "OK".to_string())
}

async fn adms_getrequest(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
) -> (StatusCode, String) {
    let sn = q.get("SN").cloned().unwrap_or_default();
    mark_sn_seen(&sn, &addr.ip().to_string());
    let picked = {
        let Ok(mut st) = ADMS_STATE.lock() else {
            return (StatusCode::OK, "OK".to_string());
        };
        let mut out = Vec::new();
        let mut sent_updates: Vec<(u64, i64)> = Vec::new();
        if let Some(queue) = st.queues.get_mut(&sn) {
            while !queue.is_empty() && out.len() < 15 {
                let mut item = queue.remove(0);
                if item.status == "pending" {
                    item.status = "sent".to_string();
                    item.sent_at = now_ms();
                    out.push(item.cmd.clone());
                    sent_updates.push((item.id, item.sent_at));
                }
            }
        }
        for (id, sent_at) in sent_updates {
            if let Some(log_it) = st.cmd_log.iter_mut().find(|x| x.id == id) {
                log_it.status = "sent".to_string();
                log_it.sent_at = sent_at;
            }
        }
        out
    };
    if !picked.is_empty() {
        notify_adms_progress();
        return (StatusCode::OK, format!("{}\n", picked.join("\n")));
    }
    (StatusCode::OK, "OK".to_string())
}

async fn adms_devicecmd(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
    body: String,
) -> (StatusCode, String) {
    let sn = q.get("SN").cloned().unwrap_or_default();
    let ip = addr.ip().to_string();
    mark_sn_seen(&sn, &ip);
    let mut updated = false;
    if let Ok(mut st) = ADMS_STATE.lock() {
        for part in body.split(['&', '\n', '\r', '\t', ' ']) {
            if let Some(val) = part.strip_prefix("ID=").or_else(|| part.strip_prefix("id=")) {
                if let Ok(cid) = val.trim().parse::<u64>() {
                    if let Some(entry) = st.cmd_log.iter_mut().find(|x| x.id == cid) {
                        if entry.status != "cancelled" {
                            entry.status = "done".to_string();
                            entry.done_at = now_ms();
                            updated = true;
                        }
                    }
                }
            }
        }
    }
    // Parse INFO counters (UserCount / FPCount / TransactionCount / AttLogCount)
    let find_num = |key: &str| -> Option<u64> {
        let low = body.to_lowercase();
        let needle = format!("{}=", key.to_lowercase());
        let pos = low.find(&needle)?;
        let rest = &low[pos + needle.len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse::<u64>().ok()
    };
    let u_cnt = find_num("UserCount");
    let f_cnt = find_num("FPCount");
    let t_cnt = find_num("TransactionCount").or_else(|| find_num("AttLogCount"));
    if !sn.is_empty() && (u_cnt.is_some() || f_cnt.is_some() || t_cnt.is_some()) {
        let _db_guard = ADMS_DB_LOCK.lock();
        let db_opt = ADMS_STATE
            .lock()
            .ok()
            .and_then(|mut st| st.dirty_db.take())
            .or_else(read_db_file);
        if let Some(mut cur_db) = db_opt {
            touch_adms_device(&mut cur_db, &sn, &ip);
            if let Some(devs) = cur_db.get_mut("devices").and_then(|v| v.as_array_mut()) {
                if let Some(dev) = devs.iter_mut().find(|d| d.get("sn").and_then(|v| v.as_str()) == Some(sn.as_str())) {
                    if let Some(u) = u_cnt {
                        dev["userCount"] = json!(u);
                    }
                    if let Some(f) = f_cnt {
                        dev["fpCount"] = json!(f);
                    }
                    if let Some(t) = t_cnt {
                        dev["logCount"] = json!(t);
                    }
                }
            }
            if let Ok(mut st) = ADMS_STATE.lock() {
                st.dirty_db = Some(cur_db);
            }
            schedule_adms_flush();
        }
    }
    if updated {
        notify_adms_progress();
    }
    (StatusCode::OK, "OK".to_string())
}

pub async fn probe_adms_device_impl(opts: &Value) -> Value {
    let sn = opts.get("sn").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let ip = opts.get("ip").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let port = opts.get("port").and_then(|v| v.as_u64()).unwrap_or(4370) as u16;
    let now = now_ms();
    let adms_online = ADMS_STATE
        .lock()
        .map(|st| {
            let ls = st.last_seen.get(&sn).copied().unwrap_or(0);
            !sn.is_empty() && ls > 0 && (now - ls) <= 90_000 && !st.alerted_offline.contains(&sn)
        })
        .unwrap_or(false);
    if adms_online {
        queue_adms_cmd(&sn, "INFO");
        notify_adms_progress();
        return json!({"ok": true, "online": true, "admsOnline": true, "message": "الجهاز متصل بسيرفر ADMS — تم طلب تحديث عدد الطلاب والبصمات بدون مزامنة"});
    }
    let lan_ok = if !ip.is_empty() && ip != "0.0.0.0" {
        tokio::time::timeout(std::time::Duration::from_secs(2), TcpStream::connect((ip.as_str(), port)))
            .await
            .map(|r| r.is_ok())
            .unwrap_or(false)
    } else {
        false
    };
    if !sn.is_empty() {
        queue_adms_cmd(&sn, "INFO");
        notify_adms_progress();
    }
    if lan_ok {
        json!({"ok": true, "online": false, "lanReachable": true, "message": format!("الجهاز متاح على الشبكة ({ip}) لكنه غير متصل بسيرفر ADMS بعد — تأكد من إعدادات السيرفر السحابي في الجهاز")})
    } else {
        let label = if ip.is_empty() { sn } else { ip };
        json!({"ok": false, "online": false, "lanReachable": false, "message": format!("تعذر الوصول للجهاز ({label}) — تأكد من تشغيله وتوصيله بالشبكة")})
    }
}

pub async fn check_adms_heartbeat() {
    let overdue: Vec<String> = {
        let Ok(st) = ADMS_STATE.lock() else {
            return;
        };
        if !st.running || st.last_seen.is_empty() {
            return;
        }
        let now = now_ms();
        st.last_seen
            .iter()
            .filter(|(sn, &ts)| now - ts > 300_000 && !st.alerted_offline.contains(*sn))
            .map(|(sn, _)| sn.clone())
            .collect()
    };
    if overdue.is_empty() {
        return;
    }
    let alerts = {
        let _db_guard = ADMS_DB_LOCK.lock();
        flush_adms_db_now();
        let Some(mut db) = read_db_file() else {
            return;
        };
        let mut alerts = Vec::new();
        for sn in overdue {
            if let Ok(mut st) = ADMS_STATE.lock() {
                st.alerted_offline.insert(sn.clone());
            }
            let mut nm = sn.clone();
            if let Some(devs) = db.get_mut("devices").and_then(|v| v.as_array_mut()) {
                if let Some(dev) = devs.iter_mut().find(|d| d.get("sn").and_then(|v| v.as_str()) == Some(sn.as_str())) {
                    dev["status"] = json!("offline");
                    if let Some(n) = dev.get("name").and_then(|v| v.as_str()) {
                        nm = n.to_string();
                    }
                }
            }
            append_activity_log(&mut db, "sync", &format!("تنبيه: انقطع اتصال جهاز البصمة {nm} ({sn})"));
            alerts.push(format!("⚠️ تنبيه: انقطع اتصال جهاز البصمة «{nm}» (SN: {sn}) عن السيرفر!"));
        }
        let _ = write_db_file(&db);
        if let Ok(st) = ADMS_STATE.lock() {
            if let Some(ref app) = st.app {
                let _ = app.emit("db:reload", ());
            }
        }
        alerts
    };
    for msg in alerts {
        crate::telegram::send_alert_all(&msg).await;
    }
}
