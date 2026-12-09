use crate::db::{append_activity_log, read_db_cached, read_db_file, write_db_file};
use crate::excel::{build_tg_daily_xlsx, build_tg_monthly_xlsx};
use crate::logic::{build_report, day_key, fmt_min, hm, is_off_day, match_query, now_ms, parse_day, summarize, to_min, value_to_str};
use chrono::{Local, TimeZone, Timelike};
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

#[derive(Clone)]
pub struct PendingStudentAction {
    pub kind: String, // "present" | "absent" | "late" | "always_present"
    pub late_min: i64,
    pub candidates: Vec<(String, String, String)>, // (id, name, dept_name)
}

pub struct TgState {
    pub running: bool,
    pub token: String,
    pub offset: i64,
    pub bot_username: String,
    pub error: String,
    pub awaiting_pass: HashSet<String>,
    pub pending_update: Option<(String, String)>,
    pub pending_actions: HashMap<String, PendingStudentAction>,
    pub gen: u64,
    pub app: Option<AppHandle>,
}

pub static TG_STATE: Lazy<Mutex<TgState>> = Lazy::new(|| {
    Mutex::new(TgState {
        running: false,
        token: String::new(),
        offset: 0,
        bot_username: String::new(),
        error: String::new(),
        awaiting_pass: HashSet::new(),
        pending_update: None,
        pending_actions: HashMap::new(),
        gen: 0,
        app: None,
    })
});

pub fn set_app_handle(app: AppHandle) {
    if let Ok(mut st) = TG_STATE.lock() {
        st.app = Some(app);
    }
}

pub struct TgConfig {
    pub enabled: bool,
    pub token: String,
    pub password: String,
    pub whitelist: Vec<Value>,
    pub auto_report_enabled: bool,
    pub auto_report_time: String,
    pub auto_report_kind: String,
    pub last_auto_report_date: String,
}

pub fn get_tg_config(db: &Value) -> TgConfig {
    let cur = db.get("settings").and_then(|v| v.get("telegram"));
    TgConfig {
        enabled: cur.and_then(|v| v.get("enabled")).and_then(|v| v.as_bool()).unwrap_or(false),
        token: cur.and_then(|v| v.get("token")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
        password: cur.and_then(|v| v.get("password")).and_then(|v| v.as_str()).unwrap_or("HA20ZN30").to_string(),
        whitelist: cur.and_then(|v| v.get("whitelist")).and_then(|v| v.as_array()).cloned().unwrap_or_default(),
        auto_report_enabled: cur.and_then(|v| v.get("autoReportEnabled")).and_then(|v| v.as_bool()).unwrap_or(false),
        auto_report_time: cur.and_then(|v| v.get("autoReportTime")).and_then(|v| v.as_str()).unwrap_or("09:05").to_string(),
        auto_report_kind: cur.and_then(|v| v.get("autoReportKind")).and_then(|v| v.as_str()).unwrap_or("all").to_string(),
        last_auto_report_date: cur.and_then(|v| v.get("lastAutoReportDate")).and_then(|v| v.as_str()).unwrap_or("").to_string(),
    }
}

async fn tg_call(token: &str, method: &str, body: Value) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(35))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post(format!("https://api.telegram.org/bot{token}/{method}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    res.json::<Value>().await.map_err(|e| e.to_string())
}

async fn tg_send_doc(token: &str, chat_id: &str, filename: &str, buffer: Vec<u8>, caption: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(35))
        .build()
        .map_err(|e| e.to_string())?;
    let part = reqwest::multipart::Part::bytes(buffer)
        .file_name(filename.to_string())
        .mime_str("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .map_err(|e| e.to_string())?;
    let form = reqwest::multipart::Form::new()
        .text("chat_id", chat_id.to_string())
        .text("caption", caption.to_string())
        .part("document", part);
    let res = client
        .post(format!("https://api.telegram.org/bot{token}/sendDocument"))
        .multipart(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    res.json::<Value>().await.map_err(|e| e.to_string())
}

pub async fn send_alert_all(text: &str) {
    let Some(db) = read_db_cached() else {
        return;
    };
    let tg = get_tg_config(&db);
    if !tg.enabled || tg.token.is_empty() || tg.whitelist.is_empty() {
        return;
    }
    for u in &tg.whitelist {
        let cid = value_to_str(u.get("id").unwrap_or(&Value::Null));
        if !cid.is_empty() {
            let _ = tg_call(&tg.token, "sendMessage", json!({"chat_id": cid, "text": text})).await;
        }
    }
}

pub fn build_today_summary_text(db: &Value) -> String {
    let today = day_key(now_ms());
    let ab = db.get("settings").and_then(|v| v.get("absenceEnabled")).and_then(|v| v.as_bool()).unwrap_or(true);
    let rows = build_report(db, &today, &today, now_ms(), true);
    let sm = summarize(&rows);
    let tot = db.get("students").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let att = sm.present + sm.late;
    let pct = if tot > 0 { ((att as f64 / tot as f64) * 1000.0).round() / 10.0 } else { 0.0 };
    let mut lines = vec![
        format!("📊 ملخص الحضور ليوم {today}"),
        "━━━━━━━━━━━━━━".to_string(),
        format!("👥 إجمالي الطلاب: {tot}"),
        format!("🟢 إجمالي الحضور: {att}"),
        format!("✅ حضور في الوقت: {}", sm.present),
        format!("⏰ متأخرون: {}", sm.late),
    ];
    if ab {
        lines.push(format!("❌ غائبون: {}", sm.absent));
    }
    lines.push(format!("📈 نسبة الحضور: {pct}%"));
    lines.join("\n")
}

fn build_student_search_text(db: &Value, query: &str) -> String {
    let today = day_key(now_ms());
    let students = db.get("students").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let matches: Vec<&Value> = students
        .iter()
        .filter(|s| {
            let nm = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let id = value_to_str(s.get("id").unwrap_or(&Value::Null));
            match_query(&format!("{nm} {id}"), query)
        })
        .take(6)
        .collect();
    if matches.is_empty() {
        return format!("🔍 لم يتم العثور على طالب مطابق لـ «{query}».");
    }
    let rows = build_report(db, &today, &today, now_ms(), true);
    let by_id: HashMap<String, _> = rows.into_iter().map(|r| (r.id.clone(), r)).collect();
    let mut depts = HashMap::new();
    if let Some(arr) = db.get("departments").and_then(|v| v.as_array()) {
        for d in arr {
            if let (Some(id), Some(nm)) = (d.get("id").and_then(|v| v.as_str()), d.get("name").and_then(|v| v.as_str())) {
                depts.insert(id.to_string(), nm.to_string());
            }
        }
    }
    let mut lines = vec![format!("🔍 نتائج البحث ({}) — {today}:", matches.len())];
    for s in matches {
        let id = value_to_str(s.get("id").unwrap_or(&Value::Null));
        let nm = s.get("name").and_then(|v| v.as_str()).unwrap_or(&id);
        let d_id = s.get("dept").and_then(|v| v.as_str()).unwrap_or("");
        let d_nm = depts.get(d_id).map(|x| x.as_str()).unwrap_or("-");
        let r = by_id.get(&id);
        let st_txt = match r.map(|x| x.status.as_str()) {
            Some("present") => "✅ حاضر في الوقت",
            Some("late") => "⏰ متأخر",
            Some("absent") => "❌ غائب",
            Some("pending") => "⏳ لم يبدأ الدوام",
            _ => "—",
        };
        let extra = r.filter(|x| x.late_min > 0).map(|x| format!(" ({})", fmt_min(x.late_min))).unwrap_or_default();
        let ent = r.and_then(|x| x.first).map(|f| format!(" | الدخول: {}", hm(f))).unwrap_or_default();
        lines.push(format!("\n👤 {nm}\n🆔 {id} — {d_nm}\n{st_txt}{extra}{ent}"));
    }
    lines.join("\n")
}

fn menu_keyboard() -> Value {
    json!({
        "inline_keyboard": [
            [{"text": "📋 ملف التحضير", "callback_data": "rep:all"}, {"text": "✅ ملف الحضور", "callback_data": "rep:present"}],
            [{"text": "⏰ ملف التأخير", "callback_data": "rep:late"}, {"text": "❌ ملف الغياب", "callback_data": "rep:absent"}],
            [{"text": "📊 ملخص اليوم", "callback_data": "rep:summary"}, {"text": "📅 التقرير الشهري", "callback_data": "rep:monthly"}]
        ]
    })
}

const TG_HELP_TEXT: &str = "الأوامر المتاحة:\n• «الحضور» — ملفات تقارير اليوم\n• «ملخص» — ملخص سريع بالأرقام\n• «تقرير شهري» — ملف Excel الشهري\n• «طالب الاسم» — البحث عن حالة طالب\n• «التحديثات» — فحص وتحديث التطبيق";

fn emit_db_reload() {
    if let Ok(st) = TG_STATE.lock() {
        if let Some(ref app) = st.app {
            let _ = app.emit("db:reload", ());
        }
    }
}

fn norm_arabic_digits(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4',
            '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
            _ => c,
        })
        .collect()
}

fn find_matching_students(db: &Value, query: &str) -> Vec<(String, String, String)> {
    let mut depts = HashMap::new();
    if let Some(arr) = db.get("departments").and_then(|v| v.as_array()) {
        for d in arr {
            if let (Some(id), Some(nm)) = (d.get("id").and_then(|v| v.as_str()), d.get("name").and_then(|v| v.as_str())) {
                depts.insert(id.to_string(), nm.to_string());
            }
        }
    }
    let students = db.get("students").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for s in students {
        let nm = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let id = value_to_str(s.get("id").unwrap_or(&Value::Null));
        if match_query(&format!("{nm} {id}"), query) {
            let d_id = s.get("dept").and_then(|v| v.as_str()).unwrap_or("");
            let d_nm = depts.get(d_id).cloned().unwrap_or_else(|| "-".to_string());
            out.push((id, nm.to_string(), d_nm));
            if out.len() >= 10 {
                break;
            }
        }
    }
    out
}

fn shift_time_ms(db: &Value, student_id: &str, today: &str, field: &str, add_min: i32) -> i64 {
    let def_id = db.pointer("/settings/defaultShift").and_then(|v| v.as_str()).unwrap_or("");
    let s_shift = db
        .get("students")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|x| value_to_str(x.get("id").unwrap_or(&Value::Null)) == student_id))
        .and_then(|s| s.get("shift"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let shifts = db.get("shifts").and_then(|v| v.as_array());
    let sh = shifts.and_then(|arr| {
        arr.iter()
            .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(if s_shift.is_empty() { def_id } else { s_shift }))
            .or_else(|| arr.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(def_id)))
            .or_else(|| arr.first())
    });
    let hm_str = sh
        .and_then(|s| s.get(field).or_else(|| s.get("start")).and_then(|v| v.as_str()))
        .unwrap_or(if field == "prep" { "06:15" } else { "07:00" });
    let tot = to_min(hm_str) + add_min;
    let hh = (tot / 60).clamp(0, 23) as u32;
    let mm = (tot % 60).clamp(0, 59) as u32;
    parse_day(today)
        .and_then(|nd| nd.and_hms_opt(hh, mm, 0))
        .and_then(|ndt| Local.from_local_datetime(&ndt).single())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or_else(now_ms)
}

fn execute_secret_student_action(db: &mut Value, kind: &str, late_min: i64, sid: &str, sname: &str, who: &str) -> String {
    let today = day_key(now_ms());
    let key = format!("{sid}|{today}");
    match kind {
        "present" => {
            let at = shift_time_ms(db, sid, &today, "prep", 0);
            if let Some(o) = db.as_object_mut() {
                let ma = o.entry("manualAtt".to_string()).or_insert_with(|| json!({}));
                if let Some(m) = ma.as_object_mut() {
                    m.insert(key, json!({"status": "present", "at": at}));
                }
            }
            append_activity_log(db, "tg", &format!("تيليجرام: حضّر {who} الطالب {sname} ({})", hm(at)));
            let _ = write_db_file(db);
            emit_db_reload();
            format!("✅ تم تحضير الطالب «{sname}» لليوم ({today}) — وقت الدخول: {}", hm(at))
        }
        "absent" => {
            if let Some(o) = db.as_object_mut() {
                let ma = o.entry("manualAtt".to_string()).or_insert_with(|| json!({}));
                if let Some(m) = ma.as_object_mut() {
                    m.insert(key, json!({"status": "absent", "at": now_ms()}));
                }
            }
            append_activity_log(db, "tg", &format!("تيليجرام: غيّب {who} الطالب {sname}"));
            let _ = write_db_file(db);
            emit_db_reload();
            format!("❌ تم تغييب الطالب «{sname}» لليوم ({today}).")
        }
        "late" => {
            let lm = late_min.max(1);
            let at = shift_time_ms(db, sid, &today, "lateFrom", lm as i32);
            if let Some(o) = db.as_object_mut() {
                let ma = o.entry("manualAtt".to_string()).or_insert_with(|| json!({}));
                if let Some(m) = ma.as_object_mut() {
                    m.insert(key, json!({"status": "late", "lateMin": lm, "at": at}));
                }
            }
            append_activity_log(db, "tg", &format!("تيليجرام: سجّل {who} تأخير {lm} د للطالب {sname}"));
            let _ = write_db_file(db);
            emit_db_reload();
            format!("⏰ تم تسجيل الطالب «{sname}» متأخراً لمدة {} — وقت الدخول: {}", fmt_min(lm), hm(at))
        }
        "always_present" => {
            let mut new_val = false;
            if let Some(arr) = db.get_mut("students").and_then(|v| v.as_array_mut()) {
                if let Some(st) = arr.iter_mut().find(|x| value_to_str(x.get("id").unwrap_or(&Value::Null)) == sid) {
                    let cur = st.get("alwaysPresent").and_then(|v| v.as_bool()).unwrap_or(false);
                    new_val = !cur;
                    if let Some(so) = st.as_object_mut() {
                        so.insert("alwaysPresent".to_string(), json!(new_val));
                    }
                }
            }
            let _ = write_db_file(db);
            emit_db_reload();
            if new_val {
                format!("✅ تم تفعيل التحضير الدائم للطالب «{sname}».")
            } else {
                format!("⛔ تم إيقاف التحضير الدائم للطالب «{sname}».")
            }
        }
        _ => "تم.".to_string(),
    }
}

async fn handle_tg_update(token: &str, upd: &Value) {
    let Some(mut db) = read_db_file() else {
        return;
    };
    let tg = get_tg_config(&db);
    if !tg.enabled {
        return;
    }
    let is_whitelisted = |cid: &str| tg.whitelist.iter().any(|u| value_to_str(u.get("id").unwrap_or(&Value::Null)) == cid);

    if let Some(cq) = upd.get("callback_query") {
        let cid = value_to_str(cq.pointer("/message/chat/id").unwrap_or(&Value::Null));
        let data = cq.get("data").and_then(|v| v.as_str()).unwrap_or("");
        let cqid = cq.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if cid.is_empty() {
            return;
        }
        if !is_whitelisted(&cid) {
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "غير مصرح لك، أرسل كلمة المرور أولاً.", "show_alert": true})).await;
            return;
        }
        let who = cq.pointer("/from/first_name").and_then(|v| v.as_str()).unwrap_or(&cid).to_string();
        if data == "upd:cancel" {
            if let Ok(mut st) = TG_STATE.lock() {
                st.pending_update = None;
            }
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "تم الإلغاء"})).await;
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": "❌ تم إلغاء التحديث."})).await;
            return;
        } else if data == "upd:install" {
            let (app_opt, pend) = TG_STATE
                .lock()
                .map(|mut st| (st.app.clone(), st.pending_update.take()))
                .unwrap_or((None, None));
            let Some((ver, url)) = pend else {
                let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "لا يوجد تحديث معلق، أرسل «التحديثات» مرة أخرى."})).await;
                return;
            };
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "جاري التحديث..."})).await;
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("⏳ جاري تحميل وتثبيت التحديث v{ver}...\nسيعيد التطبيق التشغيل تلقائياً بعد الانتهاء.")})).await;
            if let Some(o) = db.as_object_mut() {
                let s = o.entry("settings".to_string()).or_insert_with(|| json!({}));
                if let Some(so) = s.as_object_mut() {
                    let tgo = so.entry("telegram".to_string()).or_insert_with(|| json!({}));
                    if let Some(tmap) = tgo.as_object_mut() {
                        tmap.insert("pendingUpdateNotify".to_string(), json!({
                            "chatId": cid,
                            "targetVersion": ver,
                            "ts": now_ms()
                        }));
                    }
                }
            }
            append_activity_log(&mut db, "tg", &format!("تيليجرام: بدأ {who} تحديث التطبيق إلى v{ver}"));
            let _ = write_db_file(&db);
            emit_db_reload();
            if let Some(app) = app_opt {
                let tok = token.to_string();
                let cid_c = cid.clone();
                tokio::spawn(async move {
                    let r = crate::system::install_update(&app, &url).await;
                    if r.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                        if let Some(mut d2) = read_db_file() {
                            if let Some(tmap) = d2.pointer_mut("/settings/telegram").and_then(|v| v.as_object_mut()) {
                                tmap.remove("pendingUpdateNotify");
                            }
                            let _ = write_db_file(&d2);
                        }
                        let err = r.get("error").and_then(|v| v.as_str()).unwrap_or("تعذر تثبيت التحديث");
                        let _ = tg_call(&tok, "sendMessage", json!({"chat_id": cid_c, "text": format!("❌ فشل التحديث: {err}")})).await;
                    }
                });
            }
            return;
        }
        if data == "rep:summary" {
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid})).await;
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": build_today_summary_text(&db)})).await;
            crate::adms::flush_adms_db_now();
            if let Some(mut fresh) = read_db_file() {
                append_activity_log(&mut fresh, "tg", &format!("تيليجرام: طلب {who} ملخص اليوم"));
                let _ = write_db_file(&fresh);
                emit_db_reload();
            }
        } else if data == "rep:monthly" {
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "جاري تجهيز التقرير الشهري..."})).await;
            if let Ok((empty, buf, cnt, month, file)) = build_tg_monthly_xlsx(&db) {
                if empty {
                    let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("ℹ️ لا توجد بيانات للشهر ({month}).")})).await;
                } else {
                    let _ = tg_send_doc(token, &cid, &file, buf, &format!("📅 التقرير الشهري — {month} ({cnt} طالب)")).await;
                }
            }
            crate::adms::flush_adms_db_now();
            if let Some(mut fresh) = read_db_file() {
                append_activity_log(&mut fresh, "tg", &format!("تيليجرام: طلب {who} التقرير الشهري"));
                let _ = write_db_file(&fresh);
                emit_db_reload();
            }
        } else if let Some(kind) = data.strip_prefix("rep:") {
            let _ = tg_call(token, "answerCallbackQuery", json!({"callback_query_id": cqid, "text": "جاري تجهيز ملف Excel..."})).await;
            if let Ok(res) = build_tg_daily_xlsx(kind, &db) {
                if res.empty {
                    let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("ℹ️ لا توجد بيانات في «{}» لليوم ({}).", res.title, res.today)})).await;
                } else {
                    let _ = tg_send_doc(token, &cid, &res.file, res.buffer, &format!("📄 {} — {} ({} طالب)", res.title, res.today, res.count)).await;
                }
                crate::adms::flush_adms_db_now();
                if let Some(mut fresh) = read_db_file() {
                    append_activity_log(&mut fresh, "tg", &format!("تيليجرام: طلب {who} {}", res.title));
                    let _ = write_db_file(&fresh);
                    emit_db_reload();
                }
            }
        }
        return;
    }

    if let Some(msg) = upd.get("message") {
        let cid = value_to_str(msg.pointer("/chat/id").unwrap_or(&Value::Null));
        let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
        if cid.is_empty() || text.is_empty() {
            return;
        }
        let first = msg.pointer("/from/first_name").and_then(|v| v.as_str()).unwrap_or("");
        let last = msg.pointer("/from/last_name").and_then(|v| v.as_str()).unwrap_or("");
        let uname = msg.pointer("/from/username").and_then(|v| v.as_str()).unwrap_or("");
        let full_name = match (first.is_empty(), last.is_empty()) {
            (false, false) => format!("{first} {last}"),
            (false, true) => first.to_string(),
            (true, false) => last.to_string(),
            (true, true) => if !uname.is_empty() { uname.to_string() } else { cid.clone() },
        };

        if !is_whitelisted(&cid) {
            if text == tg.password {
                if let Ok(mut st) = TG_STATE.lock() {
                    st.awaiting_pass.remove(&cid);
                }
                if let Some(o) = db.as_object_mut() {
                    let s = o.entry("settings".to_string()).or_insert_with(|| json!({}));
                    if let Some(so) = s.as_object_mut() {
                        let tgo = so.entry("telegram".to_string()).or_insert_with(|| json!({}));
                        if let Some(tmap) = tgo.as_object_mut() {
                            let wl = tmap.entry("whitelist".to_string()).or_insert_with(|| json!([]));
                            if let Some(arr) = wl.as_array_mut() {
                                arr.push(json!({"id": cid, "name": full_name, "username": uname, "addedAt": now_ms()}));
                            }
                        }
                    }
                }
                append_activity_log(&mut db, "tg", &format!("تيليجرام: انضمام {full_name} إلى القائمة البيضاء"));
                let _ = write_db_file(&db);
                emit_db_reload();
                let _ = tg_call(token, "sendMessage", json!({
                    "chat_id": cid,
                    "text": format!("✅ تم وضعك في القائمة البيضاء بنجاح!\n\n{TG_HELP_TEXT}")
                })).await;
            } else {
                let was_awaiting = TG_STATE
                    .lock()
                    .map(|mut st| {
                        let had = st.awaiting_pass.contains(&cid);
                        if !had {
                            st.awaiting_pass.insert(cid.clone());
                        }
                        had
                    })
                    .unwrap_or(false);
                let reply = if was_awaiting {
                    "❌ كلمة المرور خاطئة، حاول مرة أخرى:"
                } else {
                    "🔒 الرجاء إدخال كلمة المرور:"
                };
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": reply})).await;
            }
            return;
        }

        // Check pending disambiguation selection (1..N or 0 to cancel)
        let norm_num = norm_arabic_digits(text);
        let has_pending = TG_STATE
            .lock()
            .map(|st| st.pending_actions.contains_key(&cid))
            .unwrap_or(false);
        if has_pending {
            if norm_num == "0" || text == "إلغاء" || text == "الغاء" {
                if let Ok(mut st) = TG_STATE.lock() {
                    st.pending_actions.remove(&cid);
                }
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": "تم الإلغاء."})).await;
                return;
            }
            if let Ok(idx) = norm_num.parse::<usize>() {
                let pend_opt = TG_STATE.lock().ok().and_then(|mut st| st.pending_actions.remove(&cid));
                if let Some(pend) = pend_opt {
                    if idx >= 1 && idx <= pend.candidates.len() {
                        let (sid, sname, _) = &pend.candidates[idx - 1];
                        let reply = execute_secret_student_action(&mut db, &pend.kind, pend.late_min, sid, sname, &full_name);
                        let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": reply})).await;
                        return;
                    } else {
                        if let Ok(mut st) = TG_STATE.lock() {
                            st.pending_actions.insert(cid.clone(), pend);
                        }
                        let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": "اختر رقماً صحيحاً من القائمة (أو أرسل 0 للإلغاء)."})).await;
                        return;
                    }
                }
            }
        }

        // Hidden commands (not listed in TG_HELP_TEXT): حضر | غيب | أخر/اخر | تحضير دائم
        let secret_parsed: Option<(&str, String, i64)> = if let Some(q) = text.strip_prefix("تحضير دائم ") {
            Some(("always_present", q.trim().to_string(), 0))
        } else if let Some(q) = text.strip_prefix("حضر ") {
            Some(("present", q.trim().to_string(), 0))
        } else if let Some(q) = text.strip_prefix("غيب ") {
            Some(("absent", q.trim().to_string(), 0))
        } else if let Some(rest) = text.strip_prefix("أخر ").or_else(|| text.strip_prefix("اخر ")) {
            let parts: Vec<&str> = rest.trim().split_whitespace().collect();
            if parts.len() >= 2 {
                let last_num = norm_arabic_digits(parts[parts.len() - 1]);
                if let Ok(mins) = last_num.parse::<i64>() {
                    let q = parts[..parts.len() - 1].join(" ");
                    Some(("late", q, mins.max(1)))
                } else {
                    Some(("late", rest.trim().to_string(), 5))
                }
            } else {
                Some(("late", rest.trim().to_string(), 5))
            }
        } else {
            None
        };

        if let Some((kind, q, mins)) = secret_parsed {
            if q.is_empty() {
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": "اكتب اسم الطالب أو رقمه بعد الأمر."})).await;
                return;
            }
            let matches = find_matching_students(&db, &q);
            if matches.is_empty() {
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("🔍 لم يتم العثور على طالب مطابق لـ «{q}».")})).await;
            } else if matches.len() == 1 {
                let (sid, sname, _) = &matches[0];
                let reply = execute_secret_student_action(&mut db, kind, mins, sid, sname, &full_name);
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": reply})).await;
            } else {
                let mut lines = vec!["🔍 يوجد أكثر من طالب مطابق — أرسل رقم الطالب المطلوب (أو 0 للإلغاء):".to_string()];
                for (i, (_, nm, dp)) in matches.iter().enumerate() {
                    lines.push(format!("{}. {} ({})", i + 1, nm, dp));
                }
                if let Ok(mut st) = TG_STATE.lock() {
                    st.pending_actions.insert(
                        cid.clone(),
                        PendingStudentAction {
                            kind: kind.to_string(),
                            late_min: mins,
                            candidates: matches,
                        },
                    );
                }
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": lines.join("\n")})).await;
            }
            return;
        }

        if text == "ملخص" || text.contains("ملخص") {
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": build_today_summary_text(&db)})).await;
        } else if text.contains("شهري") {
            if let Ok((empty, buf, cnt, month, file)) = build_tg_monthly_xlsx(&db) {
                if empty {
                    let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("ℹ️ لا توجد بيانات للشهر ({month}).")})).await;
                } else {
                    let _ = tg_send_doc(token, &cid, &file, buf, &format!("📅 التقرير الشهري — {month} ({cnt} طالب)")).await;
                }
            }
        } else if text == "طالب" || text.starts_with("طالب ") {
            let q = text.strip_prefix("طالب").unwrap_or("").trim();
            let reply = if q.is_empty() {
                "اكتب اسم الطالب أو رقمه بعد كلمة «طالب»، مثال:\nطالب صالح الزهراني".to_string()
            } else {
                build_student_search_text(&db, q)
            };
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": reply})).await;
        } else if text.contains("تحديث") {
            let cur_ver = TG_STATE
                .lock()
                .ok()
                .and_then(|st| st.app.as_ref().map(|a| a.package_info().version.to_string()))
                .unwrap_or_else(|| "2.0.0".to_string());
            let chk = crate::system::check_update(&cur_ver).await;
            if chk.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                let err = chk.get("error").and_then(|v| v.as_str()).unwrap_or("تعذر فحص التحديثات");
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("❌ {err}")})).await;
            } else if chk.get("hasUpdate").and_then(|v| v.as_bool()) == Some(true) {
                let latest = chk.get("latest").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let dl_url = chk.get("downloadUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if dl_url.is_empty() {
                    let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("🆕 يتوفر تحديث v{latest} لكن ملف التحديث غير جاهز بعد.")})).await;
                } else {
                    if let Ok(mut st) = TG_STATE.lock() {
                        st.pending_update = Some((latest.clone(), dl_url));
                    }
                    let _ = tg_call(token, "sendMessage", json!({
                        "chat_id": cid,
                        "text": format!("🆕 يتوفر تحديث جديد: v{latest}\nالإصدار الحالي: v{cur_ver}\n\nهل تريد تحديث التطبيق الآن؟"),
                        "reply_markup": {
                            "inline_keyboard": [[
                                {"text": "🔄 تحديث الآن", "callback_data": "upd:install"},
                                {"text": "❌ إلغاء", "callback_data": "upd:cancel"}
                            ]]
                        }
                    })).await;
                }
            } else {
                let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": format!("✅ لا يوجد تحديثات — التطبيق على أحدث إصدار (v{cur_ver}).")})).await;
            }
        } else if text.contains("الحضور") || text == "حضور" {
            let _ = tg_call(token, "sendMessage", json!({
                "chat_id": cid,
                "text": "📊 اختر التقرير المطلوب:",
                "reply_markup": menu_keyboard()
            })).await;
        } else {
            let _ = tg_call(token, "sendMessage", json!({"chat_id": cid, "text": TG_HELP_TEXT})).await;
        }
    }
}

pub fn stop_telegram_bot() {
    if let Ok(mut st) = TG_STATE.lock() {
        st.running = false;
        st.gen += 1;
    }
}

pub async fn start_telegram_bot() {
    stop_telegram_bot();
    if crate::db::is_client_connected_cfg().is_some() {
        return;
    }
    let Some(db) = read_db_file() else {
        return;
    };
    let tg = get_tg_config(&db);
    if !tg.enabled || tg.token.is_empty() {
        if let Ok(mut st) = TG_STATE.lock() {
            st.bot_username.clear();
            st.error.clear();
        }
        return;
    }
    let token = tg.token.clone();
    let me = tg_call(&token, "getMe", json!({})).await;
    let uname = match me {
        Ok(v) if v.get("ok").and_then(|x| x.as_bool()) == Some(true) => {
            v.pointer("/result/username").and_then(|x| x.as_str()).unwrap_or("").to_string()
        }
        _ => {
            if let Ok(mut st) = TG_STATE.lock() {
                st.error = "تعذر الاتصال ببوت التيليجرام — تحقق من التوكن".into();
            }
            return;
        }
    };
    let my_gen = {
        let Ok(mut st) = TG_STATE.lock() else {
            return;
        };
        st.running = true;
        st.token = token.clone();
        st.bot_username = uname;
        st.error.clear();
        st.gen += 1;
        st.gen
    };

    if let Some(pend) = db.pointer("/settings/telegram/pendingUpdateNotify").cloned() {
        let p_cid = value_to_str(pend.get("chatId").unwrap_or(&Value::Null));
        let p_ver = pend.get("targetVersion").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let p_ts = pend.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
        let cur_ver = TG_STATE
            .lock()
            .ok()
            .and_then(|st| st.app.as_ref().map(|a| a.package_info().version.to_string()))
            .unwrap_or_default();
        if let Some(mut d2) = read_db_file() {
            if let Some(tmap) = d2.pointer_mut("/settings/telegram").and_then(|v| v.as_object_mut()) {
                tmap.remove("pendingUpdateNotify");
            }
            let _ = write_db_file(&d2);
        }
        if !p_cid.is_empty() && (now_ms() - p_ts) < 30 * 60 * 1000 && (!cur_ver.is_empty() && (p_ver.is_empty() || cur_ver == p_ver)) {
            let tok_c = token.clone();
            tokio::spawn(async move {
                let _ = tg_call(&tok_c, "sendMessage", json!({
                    "chat_id": p_cid,
                    "text": format!("✅ تم التحديث بنجاح إلى الإصدار v{cur_ver}!")
                })).await;
            });
        }
    }

    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(35))
            .build()
            .unwrap_or_default();
        loop {
            let (running, offset) = TG_STATE
                .lock()
                .map(|st| (st.running && st.gen == my_gen, st.offset))
                .unwrap_or((false, 0));
            if !running {
                break;
            }
            let url = format!("https://api.telegram.org/bot{token}/getUpdates?timeout=25&offset={offset}");
            match client.get(&url).send().await {
                Ok(r) => {
                    if let Ok(data) = r.json::<Value>().await {
                        if data.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                            if let Some(arr) = data.get("result").and_then(|v| v.as_array()) {
                                for upd in arr {
                                    if let Some(uid) = upd.get("update_id").and_then(|v| v.as_i64()) {
                                        if let Ok(mut st) = TG_STATE.lock() {
                                            st.offset = st.offset.max(uid + 1);
                                        }
                                    }
                                    handle_tg_update(&token, upd).await;
                                }
                            }
                            continue;
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                }
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                }
            }
        }
    });
}

pub fn get_tg_status() -> Value {
    TG_STATE
        .lock()
        .map(|st| json!({"running": st.running, "botUsername": st.bot_username, "error": st.error}))
        .unwrap_or_else(|_| json!({"running": false, "botUsername": "", "error": ""}))
}

pub async fn check_daily_auto_report() {
    if crate::db::is_client_connected_cfg().is_some() {
        return;
    }
    let Some(cached) = read_db_cached() else {
        return;
    };
    let tg = get_tg_config(&cached);
    if !tg.enabled || tg.token.is_empty() || !tg.auto_report_enabled || tg.whitelist.is_empty() {
        return;
    }
    let now = Local::now();
    let today = day_key(now.timestamp_millis());
    let settings = cached.get("settings").cloned().unwrap_or_else(|| json!({}));
    if tg.last_auto_report_date == today || is_off_day(&today, &settings) {
        return;
    }
    let cur_hm = format!("{:02}:{:02}", now.hour(), now.minute());
    if cur_hm < tg.auto_report_time {
        return;
    }
    let Some(mut db) = read_db_file() else {
        return;
    };
    if let Some(o) = db.pointer_mut("/settings/telegram").and_then(|v| v.as_object_mut()) {
        o.insert("lastAutoReportDate".into(), json!(today));
    }
    let _ = write_db_file(&db);
    let sum = build_today_summary_text(&db);
    let doc = build_tg_daily_xlsx(&tg.auto_report_kind, &db).ok();
    for u in &tg.whitelist {
        let cid = value_to_str(u.get("id").unwrap_or(&Value::Null));
        if cid.is_empty() {
            continue;
        }
        let _ = tg_call(&tg.token, "sendMessage", json!({"chat_id": cid, "text": format!("🔔 التقرير اليومي التلقائي:\n\n{sum}")})).await;
        if let Some(ref res) = doc {
            if !res.empty {
                let _ = tg_send_doc(&tg.token, &cid, &res.file, res.buffer.clone(), &format!("📄 {} — {} ({} طالب)", res.title, res.today, res.count)).await;
            }
        }
    }
}
