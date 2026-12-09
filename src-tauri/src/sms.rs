use crate::db::{append_activity_log, read_db_cached, read_db_file, write_db_file};
use crate::logic::{build_report, day_key, fmt_min, is_off_day, now_ms, parse_day, value_to_str};
use chrono::{Datelike, Local, Timelike};
use serde_json::{json, Value};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_SMS_API_BASE: &str = "https://app.mobile.net.sa/api/v1";

pub struct SmsConfig {
    pub enabled: bool,
    pub api_base: String,
    pub token: String,
    pub sender: String,
    pub auto_late_enabled: bool,
    pub auto_absent_enabled: bool,
    pub auto_send_time: String,
    pub late_template: String,
    pub absent_template: String,
    pub last_sent_late_date: String,
    pub last_sent_absent_date: String,
}

pub fn get_sms_config(db: &Value) -> SmsConfig {
    let cur = db.pointer("/settings/sms");
    let str_or = |k: &str, def: &str| {
        cur.and_then(|v| v.get(k))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| def.to_string())
    };
    SmsConfig {
        enabled: cur.and_then(|v| v.get("enabled")).and_then(|v| v.as_bool()).unwrap_or(false),
        api_base: str_or("apiBase", DEFAULT_SMS_API_BASE).trim_end_matches('/').to_string(),
        token: cur.and_then(|v| v.get("token")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
        sender: cur.and_then(|v| v.get("sender")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
        auto_late_enabled: cur.and_then(|v| v.get("autoLateEnabled")).and_then(|v| v.as_bool()).unwrap_or(false),
        auto_absent_enabled: cur.and_then(|v| v.get("autoAbsentEnabled")).and_then(|v| v.as_bool()).unwrap_or(false),
        auto_send_time: str_or("autoSendTime", "08:35"),
        late_template: str_or(
            "lateTemplate",
            "تأخر الطالب {الاسم} {اليوم} لمدة {التأخير}.",
        ),
        absent_template: str_or(
            "absentTemplate",
            "تغيب الطالب {الاسم} {اليوم}.",
        ),
        last_sent_late_date: cur
            .and_then(|v| v.get("lastSentLateDate"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        last_sent_absent_date: cur
            .and_then(|v| v.get("lastSentAbsentDate"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }
}

fn ar_day_name(day_str: &str) -> &'static str {
    let names = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
    parse_day(day_str)
        .map(|d| names[d.weekday().num_days_from_sunday() as usize])
        .unwrap_or("")
}

fn norm_sa_phone(raw: &str) -> String {
    let mut digits: String = raw
        .chars()
        .map(|c| match c {
            '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4',
            '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
            _ => c,
        })
        .filter(|c| c.is_ascii_digit())
        .collect();
    if digits.starts_with("00966") {
        digits = digits[2..].to_string();
    } else if digits.starts_with("05") && digits.len() == 10 {
        digits = format!("966{}", &digits[1..]);
    } else if digits.starts_with('5') && digits.len() == 9 {
        digits = format!("966{digits}");
    }
    digits
}

fn extract_balance_num(v: &Value) -> Option<String> {
    let try_val = |x: &Value| -> Option<String> {
        if let Some(n) = x.as_i64() {
            return Some(n.to_string());
        }
        if let Some(f) = x.as_f64() {
            return if f.fract() == 0.0 {
                Some(format!("{}", f as i64))
            } else {
                Some(format!("{f:.2}"))
            };
        }
        if let Some(s) = x.as_str() {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        None
    };
    for ptr in [
        "/balance",
        "/points",
        "/credits",
        "/data/balance",
        "/data/points",
        "/data/credits",
        "/data/sms_balance",
        "/result/balance",
    ] {
        if let Some(found) = v.pointer(ptr).and_then(try_val) {
            return Some(found);
        }
    }
    None
}

pub async fn sms_get_balance(api_base: &str, token: &str) -> Value {
    let base = if api_base.trim().is_empty() {
        DEFAULT_SMS_API_BASE
    } else {
        api_base.trim().trim_end_matches('/')
    };
    let tok = token.trim();
    if tok.is_empty() {
        return json!({"ok": false, "error": "أدخل مفتاح الربط (Token) أولاً"});
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .unwrap_or_default();
    let url = format!("{base}/get-balance");
    let mut res = match client
        .get(&url)
        .header("Authorization", format!("Bearer {tok}"))
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("تعذر الاتصال بخادم الرسائل: {e}")}),
    };
    if res.status().as_u16() == 405 {
        if let Ok(r2) = client
            .post(&url)
            .header("Authorization", format!("Bearer {tok}"))
            .header("Accept", "application/json")
            .send()
            .await
        {
            res = r2;
        }
    }
    let status = res.status().as_u16();
    let txt = res.text().await.unwrap_or_default();
    if status >= 400 {
        let msg = serde_json::from_str::<Value>(&txt)
            .ok()
            .and_then(|j| j.get("message").or_else(|| j.get("error")).and_then(|v| v.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| format!("فشل التحقق من الرصيد (رمز {status})"));
        return json!({"ok": false, "error": msg});
    }
    if let Ok(j) = serde_json::from_str::<Value>(&txt) {
        if let Some(bal) = extract_balance_num(&j) {
            return json!({"ok": true, "balance": bal, "raw": j});
        }
        return json!({"ok": true, "balance": txt.trim(), "raw": j});
    }
    json!({"ok": true, "balance": txt.trim()})
}

pub async fn sms_send_one(api_base: &str, token: &str, sender: &str, phone: &str, message: &str) -> Result<(), String> {
    let base = if api_base.trim().is_empty() {
        DEFAULT_SMS_API_BASE
    } else {
        api_base.trim().trim_end_matches('/')
    };
    let clean_phone = norm_sa_phone(phone);
    if clean_phone.len() < 9 {
        return Err("رقم الجوال غير صالح".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_default();
    let body = json!({
        "senderName": sender.trim(),
        "messageBody": message,
        "number": clean_phone,
        "sendAtOption": "Now"
    });
    let res = client
        .post(format!("{base}/send"))
        .header("Authorization", format!("Bearer {}", token.trim()))
        .header("Accept", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let txt = res.text().await.unwrap_or_default();
    if status >= 400 {
        let msg = serde_json::from_str::<Value>(&txt)
            .ok()
            .and_then(|j| j.get("message").or_else(|| j.get("error")).and_then(|v| v.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| format!("فشل الإرسال (رمز {status})"));
        return Err(msg);
    }
    Ok(())
}

pub fn append_sms_log(db: &mut Value, kind: &str, name: &str, phone: &str, message: &str, ok: bool, error: &str) {
    let status = if ok { "ok" } else { "err" };
    let id = format!("sms-{}-{}", now_ms(), phone);
    insert_sms_log_entry(db, &id, kind, name, phone, message, status, error);
}

fn insert_sms_log_entry(db: &mut Value, id: &str, kind: &str, name: &str, phone: &str, message: &str, status: &str, error: &str) {
    let Some(obj) = db.as_object_mut() else {
        return;
    };
    let arr = obj
        .entry("smsLogs".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Some(list) = arr.as_array_mut() {
        list.insert(
            0,
            json!({
                "id": id,
                "ts": now_ms(),
                "kind": kind,
                "name": name,
                "phone": phone,
                "message": message,
                "status": status,
                "error": error
            }),
        );
        if list.len() > 500 {
            list.truncate(500);
        }
    }
}

fn update_sms_log_entry(db: &mut Value, id: &str, status: &str, error: &str) {
    if let Some(list) = db.get_mut("smsLogs").and_then(|v| v.as_array_mut()) {
        for it in list.iter_mut() {
            if it.get("id").and_then(|v| v.as_str()) == Some(id) {
                if let Some(o) = it.as_object_mut() {
                    o.insert("status".to_string(), json!(status));
                    o.insert("error".to_string(), json!(error));
                }
                break;
            }
        }
    }
}

fn mutate_db_sms(app: Option<&AppHandle>, f: impl FnOnce(&mut Value)) {
    crate::adms::flush_adms_db_now();
    if let Some(mut fresh) = read_db_file() {
        f(&mut fresh);
        let _ = write_db_file(&fresh);
        if let Some(a) = app {
            let _ = a.emit("db:reload", ());
        }
    }
}

pub async fn sms_send_batch(kind: &str, db: &mut Value, app: Option<&AppHandle>) -> Value {
    let cfg = get_sms_config(db);
    if !cfg.enabled {
        return json!({"ok": false, "error": "رسائل SMS غير مفعّلة"});
    }
    if cfg.token.is_empty() || cfg.sender.is_empty() {
        return json!({"ok": false, "error": "أدخل مفتاح الربط (Token) واسم المرسل أولاً"});
    }
    let today = day_key(now_ms());
    let day_ar = ar_day_name(&today);
    let rows = build_report(db, &today, &today, now_ms(), false);
    let mut phones: HashMap<String, String> = HashMap::new();
    if let Some(arr) = db.get("students").and_then(|v| v.as_array()) {
        for s in arr {
            let id = value_to_str(s.get("id").unwrap_or(&Value::Null));
            let ph = s.get("phone").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if !id.is_empty() && !ph.is_empty() {
                phones.insert(id, ph);
            }
        }
    }
    let target_status = if kind == "late" { "late" } else { "absent" };
    let tmpl = if kind == "late" { cfg.late_template.clone() } else { cfg.absent_template.clone() };

    let mut queue: Vec<(String, String, String, String)> = Vec::new();
    let mut skipped_no_phone = 0usize;
    let base_ts = now_ms();

    for (idx, r) in rows.iter().filter(|x| x.status == target_status).enumerate() {
        let Some(raw_ph) = phones.get(&r.id) else {
            skipped_no_phone += 1;
            continue;
        };
        let clean = norm_sa_phone(raw_ph);
        if clean.len() < 9 {
            skipped_no_phone += 1;
            continue;
        }
        let late_str = if r.late_min > 0 { fmt_min(r.late_min) } else { "-".to_string() };
        let msg = tmpl
            .replace("{الاسم}", &r.name)
            .replace("{اليوم}", day_ar)
            .replace("{التأخير}", &late_str)
            .replace("{التاريخ}", &today);
        let log_id = format!("sms-{base_ts}-{idx}");
        queue.push((log_id, r.name.clone(), clean, msg));
    }

    if !queue.is_empty() {
        let initial_rows = queue.clone();
        mutate_db_sms(app, |fresh| {
            for (log_id, name, clean, msg) in &initial_rows {
                insert_sms_log_entry(fresh, log_id, target_status, name, clean, msg, "sending", "");
            }
        });
    }

    let mut sent = 0usize;
    let mut failed = 0usize;
    let mut last_err = String::new();

    for (log_id, _name, clean, msg) in queue {
        match sms_send_one(&cfg.api_base, &cfg.token, &cfg.sender, &clean, &msg).await {
            Ok(()) => {
                sent += 1;
                mutate_db_sms(app, |fresh| update_sms_log_entry(fresh, &log_id, "ok", ""));
            }
            Err(e) => {
                failed += 1;
                let e_clone = e.clone();
                mutate_db_sms(app, |fresh| update_sms_log_entry(fresh, &log_id, "err", &e_clone));
                last_err = e;
            }
        }
    }
    json!({
        "ok": failed == 0 || sent > 0,
        "sent": sent,
        "failed": failed,
        "skippedNoPhone": skipped_no_phone,
        "error": if sent == 0 && failed > 0 { last_err } else { String::new() }
    })
}

pub async fn sms_send_custom(kind: &str, recipients: &[Value], db: &mut Value, app: Option<&AppHandle>) -> Value {
    let cfg = get_sms_config(db);
    if !cfg.enabled {
        return json!({"ok": false, "error": "رسائل SMS غير مفعّلة — فعّلها من النظام ← رسائل SMS"});
    }
    if cfg.token.is_empty() || cfg.sender.is_empty() {
        return json!({"ok": false, "error": "أدخل مفتاح الربط (Token) واسم المرسل أولاً من النظام ← رسائل SMS"});
    }
    let target_kind = if kind == "late" { "late" } else { "absent" };
    let tmpl = if target_kind == "late" { cfg.late_template.clone() } else { cfg.absent_template.clone() };
    let fallback_day = day_key(now_ms());

    let mut queue: Vec<(String, String, String, String)> = Vec::new();
    let mut skipped_no_phone = 0usize;
    let base_ts = now_ms();

    for (idx, rec) in recipients.iter().enumerate() {
        let name = rec.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let raw_ph = rec.get("phone").and_then(|v| v.as_str()).unwrap_or("").trim();
        let clean = norm_sa_phone(raw_ph);
        if clean.len() < 9 {
            skipped_no_phone += 1;
            continue;
        }
        let date_s = rec
            .get("date")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&fallback_day);
        let day_ar = ar_day_name(date_s);
        let late_min = rec.get("lateMin").and_then(|v| v.as_i64()).unwrap_or(0);
        let late_str = if late_min > 0 { fmt_min(late_min) } else { "-".to_string() };
        let msg = tmpl
            .replace("{الاسم}", &name)
            .replace("{اليوم}", day_ar)
            .replace("{التأخير}", &late_str)
            .replace("{التاريخ}", date_s);
        let log_id = format!("sms-{base_ts}-{idx}");
        queue.push((log_id, name, clean, msg));
    }

    if !queue.is_empty() {
        let initial_rows = queue.clone();
        mutate_db_sms(app, |fresh| {
            for (log_id, name, clean, msg) in &initial_rows {
                insert_sms_log_entry(fresh, log_id, target_kind, name, clean, msg, "sending", "");
            }
        });
    }

    let mut sent = 0usize;
    let mut failed = 0usize;
    let mut last_err = String::new();

    for (log_id, _name, clean, msg) in queue {
        match sms_send_one(&cfg.api_base, &cfg.token, &cfg.sender, &clean, &msg).await {
            Ok(()) => {
                sent += 1;
                mutate_db_sms(app, |fresh| update_sms_log_entry(fresh, &log_id, "ok", ""));
            }
            Err(e) => {
                failed += 1;
                let e_clone = e.clone();
                mutate_db_sms(app, |fresh| update_sms_log_entry(fresh, &log_id, "err", &e_clone));
                last_err = e;
            }
        }
    }
    json!({
        "ok": failed == 0 || sent > 0,
        "sent": sent,
        "failed": failed,
        "skippedNoPhone": skipped_no_phone,
        "error": if sent == 0 && failed > 0 { last_err } else { String::new() }
    })
}

pub async fn check_daily_auto_sms(app: &AppHandle) {
    if crate::db::is_client_connected_cfg().is_some() {
        return;
    }
    let Some(cached) = read_db_cached() else {
        return;
    };
    let cfg = get_sms_config(&cached);
    if !cfg.enabled || cfg.token.is_empty() || cfg.sender.is_empty() {
        return;
    }
    if !cfg.auto_late_enabled && !cfg.auto_absent_enabled {
        return;
    }
    let now = Local::now();
    let today = day_key(now.timestamp_millis());
    let settings = cached.get("settings").cloned().unwrap_or_else(|| json!({}));
    if is_off_day(&today, &settings) {
        return;
    }
    let cur_hm = format!("{:02}:{:02}", now.hour(), now.minute());
    if cur_hm < cfg.auto_send_time {
        return;
    }

    let need_late = cfg.auto_late_enabled && cfg.last_sent_late_date != today;
    let need_absent = cfg.auto_absent_enabled && cfg.last_sent_absent_date != today;
    if !need_late && !need_absent {
        return;
    }

    let Some(mut db) = read_db_file() else {
        return;
    };
    if let Some(o) = db.pointer_mut("/settings/sms").and_then(|v| v.as_object_mut()) {
        if need_late {
            o.insert("lastSentLateDate".to_string(), json!(today));
        }
        if need_absent {
            o.insert("lastSentAbsentDate".to_string(), json!(today));
        }
    }
    let _ = write_db_file(&db);

    let mut log_msgs: Vec<String> = Vec::new();
    if need_late {
        let r = sms_send_batch("late", &mut db, Some(app)).await;
        let sent = r.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
        if sent > 0 {
            log_msgs.push(format!("SMS تلقائي (تأخير): تم إرسال {sent} رسالة"));
        }
    }
    if need_absent {
        let r = sms_send_batch("absent", &mut db, Some(app)).await;
        let sent = r.get("sent").and_then(|v| v.as_u64()).unwrap_or(0);
        if sent > 0 {
            log_msgs.push(format!("SMS تلقائي (غياب): تم إرسال {sent} رسالة"));
        }
    }
    if !log_msgs.is_empty() {
        mutate_db_sms(Some(app), |fresh| {
            for m in &log_msgs {
                append_activity_log(fresh, "sys", m);
            }
        });
    }
}
