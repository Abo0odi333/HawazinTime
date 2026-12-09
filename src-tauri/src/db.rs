use crate::logic::{day_key, now_ms};
use once_cell::sync::Lazy;
use rand::RngCore;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

pub const PROTECTED_SETTINGS: &[&str] = &[
    "license",
    "sharedClients",
    "theme",
    "lang",
    "dashLayout",
    "homeSide",
    "appLock",
    "timeFormat",
    "perfMode",
    "minimizeToTray",
    "desktopNotif",
    "autoDownloadUpdates",
    "lanShareEnabled",
];

pub fn data_dir() -> PathBuf {
    let base = dirs::document_dir().unwrap_or_else(|| PathBuf::from("."));
    let dir = base.join("HawazinTime");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn db_file() -> PathBuf {
    data_dir().join("db.json")
}

pub fn connect_file() -> PathBuf {
    data_dir().join("connect.json")
}

pub fn backups_dir() -> PathBuf {
    let d = data_dir().join("backups");
    let _ = fs::create_dir_all(&d);
    d
}

pub struct DbState {
    pub file_rev: u64,
    pub last_known_student_count: usize,
    pub last_bak_copy_ts: i64,
    pub read_cache: Option<(u64, Value)>,
    pub snapshots: Vec<(String, Value, String)>, // (loadId, db, hostRev)
    pub load_seq: u64,
    pub last_remote_load: Option<(String, String)>, // (key, loadId)
    pub rev_snaps: Vec<(u64, Value)>,               // (shareRev, db)
    pub share_rev: u64,
    pub boot_id: String,
}

pub static DB_STATE: Lazy<Mutex<DbState>> = Lazy::new(|| {
    Mutex::new(DbState {
        file_rev: 0,
        last_known_student_count: 0,
        last_bak_copy_ts: 0,
        read_cache: None,
        snapshots: Vec::new(),
        load_seq: 0,
        last_remote_load: None,
        rev_snaps: Vec::new(),
        share_rev: 1,
        boot_id: random_hex(4),
    })
});

pub fn read_db_file() -> Option<Value> {
    let path = db_file();
    let parsed = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .or_else(|| {
            let bak = data_dir().join("db.json.bak");
            fs::read_to_string(&bak)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        });
    if let Some(ref db) = parsed {
        if let Some(arr) = db.get("students").and_then(|v| v.as_array()) {
            if let Ok(mut st) = DB_STATE.lock() {
                st.last_known_student_count = arr.len();
            }
        }
    }
    parsed
}

pub fn read_db_cached() -> Option<Value> {
    let rev_before = if let Ok(st) = DB_STATE.lock() {
        if let Some((rev, ref db)) = st.read_cache {
            if rev == st.file_rev {
                return Some(db.clone());
            }
        }
        st.file_rev
    } else {
        0
    };
    let db = read_db_file();
    if let (Some(ref d), Ok(mut st)) = (&db, DB_STATE.lock()) {
        if st.file_rev == rev_before {
            st.read_cache = Some((rev_before, d.clone()));
        }
    }
    db
}

pub fn strip_internal_keys(db: &Value) -> Value {
    if let Some(obj) = db.as_object() {
        let mut clean = serde_json::Map::new();
        for (k, v) in obj {
            if !k.starts_with('_') {
                clean.insert(k.clone(), v.clone());
            }
        }
        Value::Object(clean)
    } else {
        db.clone()
    }
}

pub fn write_db_file(db: &Value) -> Result<u64, String> {
    let clean = strip_internal_keys(db);
    let json_str = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
    let path = db_file();
    let mut rand_buf = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut rand_buf);
    let suffix = format!(
        "{}.{}.{:02x}{:02x}{:02x}{:02x}",
        std::process::id(),
        now_ms(),
        rand_buf[0],
        rand_buf[1],
        rand_buf[2],
        rand_buf[3]
    );
    let tmp = data_dir().join(format!("db.json.{suffix}.tmp"));
    fs::write(&tmp, &json_str).map_err(|e| e.to_string())?;

    let mut st = DB_STATE.lock().map_err(|e| e.to_string())?;
    let now = now_ms();
    if st.last_known_student_count > 0 && path.exists() && (now - st.last_bak_copy_ts > 30_000) {
        st.last_bak_copy_ts = now;
        let _ = fs::copy(&path, data_dir().join("db.json.bak"));
    }
    if let Err(e) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    st.file_rev += 1;
    st.share_rev += 1;
    if let Some(arr) = clean.get("students").and_then(|v| v.as_array()) {
        st.last_known_student_count = arr.len();
    }
    let f_rev = st.file_rev;
    let s_rev = st.share_rev;
    st.read_cache = Some((f_rev, clean.clone()));
    st.rev_snaps.push((s_rev, clean));
    if st.rev_snaps.len() > 4 {
        st.rev_snaps.remove(0);
    }
    Ok(s_rev)
}

pub fn remember_db_snapshot(key: &str, mut db: Value, host_rev: &str) -> Value {
    if !db.is_object() {
        return db;
    }
    if let Ok(mut st) = DB_STATE.lock() {
        st.load_seq += 1;
        let id = format!("{key}#{}", st.load_seq);
        if let Some(obj) = db.as_object_mut() {
            obj.insert("_loadId".to_string(), Value::String(id.clone()));
        }
        st.snapshots.push((id.clone(), db.clone(), host_rev.to_string()));
        if st.snapshots.len() > 4 {
            st.snapshots.remove(0);
        }
        if !host_rev.is_empty() {
            st.last_remote_load = Some((key.to_string(), id));
        }
    }
    db
}

pub fn get_snapshot(load_id: &str) -> Option<(Value, String)> {
    DB_STATE.lock().ok().and_then(|st| {
        st.snapshots
            .iter()
            .find(|(id, _, _)| id == load_id)
            .map(|(_, db, hr)| (db.clone(), hr.clone()))
    })
}

pub fn update_snapshot(load_id: &str, db: &Value, host_rev: &str) {
    if load_id.is_empty() {
        return;
    }
    if let Ok(mut st) = DB_STATE.lock() {
        for (id, snap, hr) in st.snapshots.iter_mut() {
            if id == load_id {
                *snap = db.clone();
                if !host_rev.is_empty() {
                    *hr = host_rev.to_string();
                }
                break;
            }
        }
    }
}

pub fn clear_remote_snapshots() {
    if let Ok(mut st) = DB_STATE.lock() {
        st.last_remote_load = None;
        st.snapshots.retain(|(id, _, _)| !id.starts_with("remote:"));
    }
}

pub fn append_activity_log(db: &mut Value, kind: &str, text: &str) {
    let Some(obj) = db.as_object_mut() else {
        return;
    };
    let logs = obj
        .entry("logs".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Some(arr) = logs.as_array_mut() {
        arr.insert(0, json!({"ts": now_ms(), "type": kind, "text": text}));
        if arr.len() > 250 {
            arr.truncate(250);
        }
    }
}

pub fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

static CONNECT_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn write_connect_cfg_locked(cfg: &Value) -> Result<(), String> {
    let s = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    let path = connect_file();
    let tmp = data_dir().join(format!("connect.json.{}.{}.tmp", std::process::id(), now_ms()));
    fs::write(&tmp, s).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

pub fn read_connect_cfg() -> Value {
    let _guard = CONNECT_LOCK.lock();
    let path = connect_file();
    let existed = path.exists();
    let parsed = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let mut cfg = parsed.clone().unwrap_or_else(|| {
        json!({
            "enabled": false,
            "hostIp": "",
            "hostPort": 47821,
            "hostName": "",
            "token": "",
            "clientId": "",
            "savedHosts": []
        })
    });
    let need_cid = cfg
        .get("clientId")
        .and_then(|v| v.as_str())
        .map(|s| s.is_empty())
        .unwrap_or(true);
    if need_cid {
        if let Some(obj) = cfg.as_object_mut() {
            obj.insert("clientId".to_string(), Value::String(random_hex(8)));
        }
        if !existed || parsed.is_some() {
            let _ = write_connect_cfg_locked(&cfg);
        }
    }
    cfg
}

pub fn write_connect_cfg(cfg: &Value) -> Result<(), String> {
    let _guard = CONNECT_LOCK.lock();
    write_connect_cfg_locked(cfg)
}

pub fn is_client_connected_cfg() -> Option<Value> {
    let c = read_connect_cfg();
    let en = c.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let ip = c.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
    let tk = c.get("token").and_then(|v| v.as_str()).unwrap_or("");
    if en && !ip.is_empty() && !tk.is_empty() {
        Some(c)
    } else {
        None
    }
}

pub fn run_daily_auto_backup() {
    let src = db_file();
    if !src.exists() {
        return;
    }
    let bdir = backups_dir();
    let today = day_key(now_ms());
    let dest = bdir.join(format!("HawazinTime-auto-{today}.json"));
    if !dest.exists() {
        let _ = fs::copy(&src, &dest);
    }
    if let Ok(rd) = fs::read_dir(&bdir) {
        let mut auto_files: Vec<String> = rd
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|f| f.starts_with("HawazinTime-auto-") && f.ends_with(".json"))
            .collect();
        auto_files.sort();
        while auto_files.len() > 7 {
            let old = auto_files.remove(0);
            let _ = fs::remove_file(bdir.join(old));
        }
    }
}

pub fn list_backups() -> Value {
    let bdir = backups_dir();
    let mut items: Vec<(i64, Value)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&bdir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.ends_with(".json") {
                continue;
            }
            let path = e.path();
            if let Ok(meta) = e.metadata() {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let (students, punches) = fs::read_to_string(&path)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .map(|v| {
                        let s = v.get("students").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
                        let p = v.get("punches").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
                        (s, p)
                    })
                    .unwrap_or((0, 0));
                items.push((
                    mtime,
                    json!({
                        "name": name,
                        "size": meta.len(),
                        "mtime": mtime,
                        "students": students,
                        "punches": punches,
                        "auto": name.starts_with("HawazinTime-auto-")
                    }),
                ));
            }
        }
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    let list: Vec<Value> = items.into_iter().map(|(_, v)| v).collect();
    json!({
        "ok": true,
        "dir": bdir.to_string_lossy(),
        "list": list
    })
}

pub fn create_backup_now() -> Value {
    let src = db_file();
    if !src.exists() {
        return json!({"ok": false, "error": "لا توجد بيانات للنسخ بعد"});
    }
    let dt = chrono::Local::now();
    let stamp = dt.format("%Y-%m-%d_%H-%M-%S").to_string();
    let name = format!("HawazinTime-manual-{stamp}.json");
    match fs::copy(&src, backups_dir().join(&name)) {
        Ok(_) => json!({"ok": true, "name": name}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

pub fn restore_backup_file(name: &str) -> Value {
    let safe = std::path::Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if safe.is_empty() || !safe.ends_with(".json") {
        return json!({"ok": false, "error": "اسم ملف غير صالح"});
    }
    let fp = backups_dir().join(safe);
    if !fp.exists() {
        return json!({"ok": false, "error": "ملف النسخة غير موجود"});
    }
    let raw = match fs::read_to_string(&fp) {
        Ok(s) => s,
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return json!({"ok": false, "error": "ملف النسخة غير صالح"}),
    };
    if parsed.get("students").and_then(|v| v.as_array()).is_none()
        || parsed.get("devices").and_then(|v| v.as_array()).is_none()
    {
        return json!({"ok": false, "error": "ملف النسخة غير صالح"});
    }
    // Safety backup before restore
    let _ = create_backup_now();
    match write_db_file(&parsed) {
        Ok(_) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

pub fn is_auto_push_enabled(db: Option<&Value>) -> bool {
    let owned;
    let d = match db {
        Some(v) => Some(v),
        None => {
            owned = read_db_cached();
            owned.as_ref()
        }
    };
    d.and_then(|v| v.get("settings"))
        .and_then(|v| v.get("adms"))
        .and_then(|v| v.get("autoPush"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

pub fn is_host_activated(db: Option<&Value>) -> bool {
    let Some(exp) = db
        .and_then(|v| v.get("settings"))
        .and_then(|v| v.get("license"))
        .and_then(|v| v.get("expiresAt"))
        .and_then(|v| v.as_i64())
    else {
        return false;
    };
    exp > now_ms()
}

pub fn get_rev_snapshot(rev: u64) -> Option<Value> {
    DB_STATE.lock().ok().and_then(|st| {
        st.rev_snaps
            .iter()
            .find(|(r, _)| *r == rev)
            .map(|(_, db)| db.clone())
    })
}

pub fn current_share_rev() -> u64 {
    DB_STATE.lock().map(|st| st.share_rev).unwrap_or(1)
}

pub fn current_share_rev_tag() -> String {
    DB_STATE
        .lock()
        .map(|st| format!("{}:{}", st.boot_id, st.share_rev))
        .unwrap_or_else(|_| "0:1".to_string())
}

pub fn get_share_auth_cfg(db: Option<&Value>) -> (bool, String) {
    let a = db
        .and_then(|v| v.get("settings"))
        .and_then(|v| v.get("shareAuth"));
    let pass_only = a
        .and_then(|v| v.get("passwordOnly"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let pass = a
        .and_then(|v| v.get("password"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    (pass_only && !pass.is_empty(), pass)
}

pub fn upsert_saved_host(cfg: &mut Value, entry: &Value) {
    let ip = entry.get("hostIp").and_then(|v| v.as_str()).unwrap_or("");
    let tk = entry.get("token").and_then(|v| v.as_str()).unwrap_or("");
    if ip.is_empty() || tk.is_empty() {
        return;
    }
    let Some(obj) = cfg.as_object_mut() else {
        return;
    };
    let arr = obj
        .entry("savedHosts".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Some(list) = arr.as_array_mut() {
        list.retain(|x| x.get("hostIp").and_then(|v| v.as_str()) != Some(ip));
        list.insert(
            0,
            json!({
                "hostIp": ip,
                "hostPort": entry.get("hostPort").and_then(|v| v.as_u64()).unwrap_or(47821),
                "hostName": entry.get("hostName").and_then(|v| v.as_str()).unwrap_or(ip),
                "token": tk,
                "savedAt": now_ms()
            }),
        );
        if list.len() > 10 {
            list.truncate(10);
        }
    }
}

pub fn count_student_templates(db: &Value, pin: &str) -> usize {
    let mut set = std::collections::HashSet::new();
    if let Some(obj) = db.get("fpTemplates").and_then(|v| v.as_object()) {
        for tp in obj.values() {
            let tid = crate::logic::value_to_str(tp.get("id").unwrap_or(&Value::Null));
            let has_tmp = tp.get("tmp").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
            if tid == pin && has_tmp {
                let fid = crate::logic::value_to_str(tp.get("fid").unwrap_or(&Value::Null));
                set.insert(format!("fp:{fid}"));
            }
        }
    }
    if let Some(obj) = db.get("bioTemplates").and_then(|v| v.as_object()) {
        for bt in obj.values() {
            let tid = crate::logic::value_to_str(bt.get("id").unwrap_or(&Value::Null));
            let has_tmp = bt.get("tmp").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
            if tid == pin && has_tmp {
                let tp = crate::logic::value_to_str(bt.get("type").unwrap_or(&Value::Null));
                let no = crate::logic::value_to_str(bt.get("no").unwrap_or(&Value::Null));
                set.insert(format!("bio:{tp}:{no}"));
            }
        }
    }
    set.len()
}

pub fn map_from_students(db: &Value) -> HashMap<String, usize> {
    let mut m = HashMap::new();
    if let Some(arr) = db.get("students").and_then(|v| v.as_array()) {
        for (i, s) in arr.iter().enumerate() {
            let id = crate::logic::value_to_str(s.get("id").unwrap_or(&Value::Null));
            if !id.is_empty() {
                m.insert(id, i);
            }
        }
    }
    m
}
