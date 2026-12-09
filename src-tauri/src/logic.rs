use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

pub fn now_ms() -> i64 {
    Local::now().timestamp_millis()
}

pub fn day_key(ms: i64) -> String {
    let dt = Local.timestamp_millis_opt(ms).single().unwrap_or_else(Local::now);
    format!("{:04}-{:02}-{:02}", dt.year(), dt.month(), dt.day())
}

pub fn hm(ms: i64) -> String {
    let dt = Local.timestamp_millis_opt(ms).single().unwrap_or_else(Local::now);
    format!("{:02}:{:02}:{:02}", dt.hour(), dt.minute(), dt.second())
}

pub fn to_min(s: &str) -> i32 {
    let mut parts = s.split(':');
    let h = parts.next().and_then(|x| x.trim().parse::<i32>().ok()).unwrap_or(0);
    let m = parts.next().and_then(|x| x.trim().parse::<i32>().ok()).unwrap_or(0);
    h * 60 + m
}

pub fn parse_day(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok()
}

pub fn add_days(s: &str, n: i64) -> String {
    if let Some(d) = parse_day(s) {
        let d2 = d + Duration::days(n);
        return format!("{:04}-{:02}-{:02}", d2.year(), d2.month(), d2.day());
    }
    s.to_string()
}

pub fn fmt_min(m: i64) -> String {
    let m = m.max(0);
    let h = m / 60;
    let r = m % 60;
    if h > 0 {
        format!("{h} س {r} د")
    } else {
        format!("{r} د")
    }
}

pub fn norm_ar(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.to_lowercase().chars() {
        if ('\u{064B}'..='\u{065F}').contains(&ch) || ch == '\u{0670}' {
            continue;
        }
        let mapped = match ch {
            'أ' | 'إ' | 'آ' | 'ٱ' => 'ا',
            'ة' => 'ه',
            'ى' => 'ي',
            _ => ch,
        };
        out.push(mapped);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn match_query(text: &str, q: &str) -> bool {
    let nq = norm_ar(q);
    if nq.is_empty() {
        return true;
    }
    let nt = norm_ar(text);
    nq.split(' ').all(|tok| nt.contains(tok))
}

pub fn is_off_day(day_str: &str, settings: &Value) -> bool {
    let Some(d) = parse_day(day_str) else {
        return false;
    };
    let wd = d.weekday().num_days_from_sunday() as i64;
    let in_wk = settings
        .get("weekend")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().any(|x| x.as_i64() == Some(wd)))
        .unwrap_or(false);
    if in_wk {
        return true;
    }
    settings
        .get("holidays")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().any(|x| x.as_str() == Some(day_str)))
        .unwrap_or(false)
}

fn mod_of(ms: i64) -> i32 {
    let dt = Local.timestamp_millis_opt(ms).single().unwrap_or_else(Local::now);
    (dt.hour() * 60 + dt.minute()) as i32
}

#[derive(Clone, Debug)]
pub struct ReportRow {
    pub date: String,
    pub id: String,
    pub name: String,
    pub dept: String,
    pub status: String,
    pub first: Option<i64>,
    pub last: Option<i64>,
    pub late_min: i64,
    pub early_min: i64,
    pub manual: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Summary {
    pub present: usize,
    pub late: usize,
    pub absent: usize,
    pub pending: usize,
    pub early: usize,
}

#[derive(Clone, Debug)]
pub struct MonthlyRow {
    pub id: String,
    pub name: String,
    pub dept: String,
    pub present: usize,
    pub late: usize,
    pub absent: usize,
    pub late_min: i64,
    pub early_min: i64,
}

pub fn build_report(db: &Value, from: &str, to: &str, now: i64, include_off_day_punches: bool) -> Vec<ReportRow> {
    let mut idx: HashMap<String, HashMap<String, Vec<i64>>> = HashMap::new();
    if let Some(punches) = db.get("punches").and_then(|v| v.as_array()) {
        for p in punches {
            if let Some(arr) = p.as_array() {
                if arr.len() >= 2 {
                    let u = value_to_str(&arr[0]);
                    let t = arr[1].as_i64().unwrap_or(0);
                    let k = day_key(t);
                    idx.entry(u).or_default().entry(k).or_default().push(t);
                }
            }
        }
    }
    for by_day in idx.values_mut() {
        for arr in by_day.values_mut() {
            arr.sort_unstable();
        }
    }

    let settings = db.get("settings").cloned().unwrap_or_else(|| json!({}));
    let min_gap = settings.get("minGap").and_then(|v| v.as_i64()).unwrap_or(20);
    let absence_enabled = settings.get("absenceEnabled").and_then(|v| v.as_bool()).unwrap_or(true);
    let def_shift_id = settings.get("defaultShift").and_then(|v| v.as_str()).unwrap_or("");

    let shifts_arr = db.get("shifts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut shifts: HashMap<String, Value> = HashMap::new();
    for s in &shifts_arr {
        if let Some(id) = s.get("id").and_then(|v| v.as_str()) {
            shifts.insert(id.to_string(), s.clone());
        }
    }
    let def_shift = shifts
        .get(def_shift_id)
        .cloned()
        .or_else(|| shifts_arr.first().cloned())
        .unwrap_or_else(|| json!({"prep":"06:15","lateFrom":"07:00","lateTo":"08:30","start":"07:00","end":"13:15"}));

    let mut depts: HashMap<String, String> = HashMap::new();
    if let Some(arr) = db.get("departments").and_then(|v| v.as_array()) {
        for d in arr {
            if let (Some(id), Some(nm)) = (d.get("id").and_then(|v| v.as_str()), d.get("name").and_then(|v| v.as_str())) {
                depts.insert(id.to_string(), nm.to_string());
            }
        }
    }

    let students = db.get("students").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let manual_att = db.get("manualAtt").and_then(|v| v.as_object());
    let last_day = day_key(now);
    let mut rows = Vec::new();
    let mut d = from.to_string();
    let mut guard = 0;

    while d.as_str() <= to && guard < 400 {
        guard += 1;
        if d.as_str() <= last_day.as_str() {
            let off_day = is_off_day(&d, &settings);
            if !off_day || include_off_day_punches {
                for s in &students {
                    let sid = value_to_str(s.get("id").unwrap_or(&Value::Null));
                    let sname = s.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let sdept_id = s.get("dept").and_then(|v| v.as_str()).unwrap_or("");
                    let sshift_id = s.get("shift").and_then(|v| v.as_str()).unwrap_or("");
                    let shift = shifts.get(sshift_id).unwrap_or(&def_shift);
                    let times = idx.get(&sid).and_then(|m| m.get(&d));
                    let ov_key = format!("{sid}|{d}");
                    let ov = manual_att.and_then(|m| m.get(&ov_key));
                    let ov_status = ov.and_then(|v| v.get("status")).and_then(|v| v.as_str());

                    if off_day && ov_status.is_none() && times.map(|v| v.is_empty()).unwrap_or(true) {
                        continue;
                    }

                    let prep = to_min(shift.get("prep").and_then(|v| v.as_str()).unwrap_or("00:00"));
                    let late_from = to_min(
                        shift
                            .get("lateFrom")
                            .or_else(|| shift.get("start"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("07:00"),
                    );
                    let late_to = to_min(shift.get("lateTo").and_then(|v| v.as_str()).unwrap_or("23:59"));
                    let end_min = to_min(shift.get("end").and_then(|v| v.as_str()).unwrap_or("13:15"));
                    let early_leave = shift.get("earlyLeave").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    let no_absent = off_day || !absence_enabled;
                    let is_today = d == last_day;

                    let valid: Vec<i64> = times
                        .map(|v| v.iter().copied().filter(|&t| mod_of(t) >= prep).collect())
                        .unwrap_or_default();
                    let first = valid.iter().copied().find(|&t| no_absent || mod_of(t) <= late_to);

                    let mut status: String;
                    let mut first_ms = first;
                    let mut last_ms = None;
                    let mut late_min: i64 = 0;
                    let mut early_min: i64 = 0;
                    let mut manual = false;

                    if let Some(f) = first {
                        let raw_late = (mod_of(f) - late_from).max(0) as i64;
                        late_min = if raw_late <= 3 { 0 } else { raw_late };
                        let after: Vec<i64> = valid.iter().copied().filter(|&t| t > f).collect();
                        if let Some(&l) = after.last() {
                            if l - f >= min_gap * 60_000 {
                                last_ms = Some(l);
                                early_min = ((end_min - early_leave) - mod_of(l)).max(0) as i64;
                            }
                        }
                        status = if late_min > 0 { "late" } else { "present" }.to_string();
                        if off_day {
                            status = "present".to_string();
                            late_min = 0;
                            early_min = 0;
                        }
                    } else if no_absent {
                        status = "none".to_string();
                    } else if is_today && mod_of(now) <= late_to {
                        status = "pending".to_string();
                    } else {
                        status = "absent".to_string();
                    }

                    let always_present = s.get("alwaysPresent").and_then(|v| v.as_bool()).unwrap_or(false);
                    if always_present && !off_day {
                        status = "present".to_string();
                        first_ms = first_ms.or_else(|| prep_ms(&d, shift));
                        last_ms = None;
                        late_min = 0;
                        early_min = 0;
                    }

                    if ov_status == Some("absent") && absence_enabled {
                        status = "absent".to_string();
                        first_ms = None;
                        last_ms = None;
                        late_min = 0;
                        early_min = 0;
                        manual = true;
                    } else if ov_status == Some("present") {
                        let ov_at = ov.and_then(|v| v.get("at")).and_then(|v| v.as_i64());
                        status = "present".to_string();
                        first_ms = ov_at.or(first_ms).or_else(|| prep_ms(&d, shift));
                        late_min = 0;
                        early_min = 0;
                        manual = true;
                    } else if ov_status == Some("late") {
                        let lm = ov.and_then(|v| v.get("lateMin")).and_then(|v| v.as_i64()).unwrap_or(1).max(1);
                        let ov_at = ov.and_then(|v| v.get("at")).and_then(|v| v.as_i64());
                        status = "late".to_string();
                        first_ms = ov_at.or_else(|| {
                            let tot = late_from + lm as i32;
                            let hh = (tot / 60).clamp(0, 23) as u32;
                            let mm = (tot % 60).clamp(0, 59) as u32;
                            parse_day(&d).and_then(|nd| nd.and_hms_opt(hh, mm, 0))
                                .and_then(|ndt| Local.from_local_datetime(&ndt).single())
                                .map(|dt| dt.timestamp_millis())
                        });
                        late_min = lm;
                        early_min = 0;
                        manual = true;
                    }

                    if status == "none" {
                        continue;
                    }

                    rows.push(ReportRow {
                        date: d.clone(),
                        id: sid,
                        name: sname,
                        dept: depts.get(sdept_id).cloned().unwrap_or_else(|| "-".to_string()),
                        status,
                        first: first_ms,
                        last: last_ms,
                        late_min,
                        early_min,
                        manual,
                    });
                }
            }
        }
        d = add_days(&d, 1);
    }

    rows
}

fn prep_ms(day_str: &str, shift: &Value) -> Option<i64> {
    let nd = parse_day(day_str)?;
    let prep = shift.get("prep").and_then(|v| v.as_str()).unwrap_or("05:00");
    let mut parts = prep.split(':');
    let ph = parts.next().and_then(|x| x.parse::<u32>().ok()).unwrap_or(5);
    let pm = parts.next().and_then(|x| x.parse::<u32>().ok()).unwrap_or(0);
    let dt = nd.and_hms_opt(ph.min(23), pm.min(59), 0)?;
    Local.from_local_datetime(&dt).single().map(|x| x.timestamp_millis())
}

pub fn summarize(rows: &[ReportRow]) -> Summary {
    let mut o = Summary::default();
    for r in rows {
        match r.status.as_str() {
            "present" => o.present += 1,
            "late" => o.late += 1,
            "absent" => o.absent += 1,
            "pending" => o.pending += 1,
            _ => {}
        }
        if r.early_min > 0 {
            o.early += 1;
        }
    }
    o
}

pub fn monthly(rows: &[ReportRow]) -> Vec<MonthlyRow> {
    let mut m: HashMap<String, MonthlyRow> = HashMap::new();
    for r in rows {
        let entry = m.entry(r.id.clone()).or_insert_with(|| MonthlyRow {
            id: r.id.clone(),
            name: r.name.clone(),
            dept: r.dept.clone(),
            present: 0,
            late: 0,
            absent: 0,
            late_min: 0,
            early_min: 0,
        });
        match r.status.as_str() {
            "absent" => entry.absent += 1,
            "late" => {
                entry.late += 1;
                entry.present += 1;
                entry.late_min += r.late_min;
            }
            "present" => entry.present += 1,
            _ => {}
        }
        entry.early_min += r.early_min;
    }
    m.into_values().collect()
}

pub fn value_to_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

// ---------- Three-way merge (compatible with renderer/logic.js _patch: 2) ----------

fn item_key(name: &str, it: &Value) -> String {
    if let Some(arr) = it.as_array() {
        if name == "punches" && arr.len() >= 2 {
            return format!("{}|{}", value_to_str(&arr[0]), arr[1].as_i64().unwrap_or(0));
        }
        return serde_json::to_string(it).unwrap_or_default();
    }
    if let Some(obj) = it.as_object() {
        if let Some(id) = obj.get("id") {
            let sid = value_to_str(id);
            if !sid.is_empty() {
                return format!("i:{sid}");
            }
        }
        if name == "logs" {
            let ts = obj.get("ts").map(value_to_str).unwrap_or_default();
            let tp = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let tx = obj.get("text").and_then(|v| v.as_str()).unwrap_or("");
            return format!("l:{ts}|{tp}|{tx}");
        }
        if name == "smsLogs" {
            let ts = obj.get("ts").map(value_to_str).unwrap_or_default();
            let ph = obj.get("phone").and_then(|v| v.as_str()).unwrap_or("");
            let kd = obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            return format!("s:{ts}|{ph}|{kd}");
        }
    }
    format!("j:{}", serde_json::to_string(it).unwrap_or_default())
}

pub fn compute_db_patch(base: Option<&Value>, next: &Value, skip_settings: &[&str]) -> (Value, usize) {
    let skip: HashSet<&str> = skip_settings.iter().copied().collect();
    let mut arrays = Map::new();
    let mut maps = Map::new();
    let mut scalars = Map::new();
    let mut changes = 0usize;

    let Some(next_obj) = next.as_object() else {
        return (json!({"_patch": 2, "arrays": arrays, "maps": maps, "scalars": scalars}), 0);
    };
    let base_obj = base.and_then(|v| v.as_object());

    for (name, nv) in next_obj {
        if name.starts_with('_') {
            continue;
        }
        let bv = base_obj.and_then(|b| b.get(name));
        if let Some(narr) = nv.as_array() {
            let mut bmap: HashMap<String, &Value> = HashMap::new();
            if let Some(barr) = bv.and_then(|v| v.as_array()) {
                for it in barr {
                    bmap.insert(item_key(name, it), it);
                }
            }
            let mut up = Vec::new();
            let mut mods = Vec::new();
            let mut seen = HashSet::new();
            for it in narr {
                let k = item_key(name, it);
                seen.insert(k.clone());
                match bmap.get(&k) {
                    None => up.push(it.clone()),
                    Some(&prev) => {
                        if prev == it {
                            continue;
                        }
                        if let (Some(po), Some(io)) = (prev.as_object(), it.as_object()) {
                            let mut set = Map::new();
                            let mut unset = Vec::new();
                            for (f, fv) in io {
                                if po.get(f) != Some(fv) {
                                    set.insert(f.clone(), fv.clone());
                                }
                            }
                            for f in po.keys() {
                                if !io.contains_key(f) {
                                    unset.push(Value::String(f.clone()));
                                }
                            }
                            mods.push(json!({"k": k, "set": set, "unset": unset, "full": it}));
                        } else {
                            up.push(it.clone());
                        }
                    }
                }
            }
            let mut del = Vec::new();
            for k in bmap.keys() {
                if !seen.contains(k) {
                    del.push(Value::String(k.clone()));
                }
            }
            if !up.is_empty() || !mods.is_empty() || !del.is_empty() {
                changes += up.len() + mods.len() + del.len();
                arrays.insert(name.clone(), json!({"up": up, "mod": mods, "del": del}));
            }
        } else if let Some(nobj) = nv.as_object() {
            let bobj = bv.and_then(|v| v.as_object());
            let mut up = Map::new();
            let mut del = Vec::new();
            for (k, v) in nobj {
                if name == "settings" && skip.contains(k.as_str()) {
                    continue;
                }
                if bobj.and_then(|b| b.get(k)) != Some(v) {
                    up.insert(k.clone(), v.clone());
                }
            }
            if let Some(bobj) = bobj {
                for k in bobj.keys() {
                    if name == "settings" && skip.contains(k.as_str()) {
                        continue;
                    }
                    if !nobj.contains_key(k) {
                        del.push(Value::String(k.clone()));
                    }
                }
            }
            if !up.is_empty() || !del.is_empty() {
                changes += up.len() + del.len();
                maps.insert(name.clone(), json!({"up": up, "del": del}));
            }
        } else if bv != Some(nv) {
            scalars.insert(name.clone(), nv.clone());
            changes += 1;
        }
    }

    (
        json!({"_patch": 2, "arrays": arrays, "maps": maps, "scalars": scalars}),
        changes,
    )
}

pub fn apply_db_patch(target: &mut Value, patch: &Value, protect_settings: &[&str]) {
    let Some(tobj) = target.as_object_mut() else {
        return;
    };
    let Some(pobj) = patch.as_object() else {
        return;
    };
    if pobj.get("_patch").and_then(|v| v.as_i64()) != Some(2) {
        return;
    }
    let protect: HashSet<&str> = protect_settings.iter().copied().collect();

    if let Some(arrays) = pobj.get("arrays").and_then(|v| v.as_object()) {
        for (name, p) in arrays {
            let cur_arr = tobj
                .entry(name.clone())
                .or_insert_with(|| Value::Array(Vec::new()));
            let Some(vec) = cur_arr.as_array_mut() else {
                continue;
            };
            let mut by_key: HashMap<String, Value> = HashMap::new();
            let mut order: Vec<String> = Vec::new();
            for it in vec.iter() {
                let k = item_key(name, it);
                if !by_key.contains_key(&k) {
                    order.push(k.clone());
                }
                by_key.insert(k, it.clone());
            }
            if let Some(dels) = p.get("del").and_then(|v| v.as_array()) {
                for d in dels {
                    if let Some(dk) = d.as_str() {
                        by_key.remove(dk);
                    }
                }
            }
            if let Some(mods) = p.get("mod").and_then(|v| v.as_array()) {
                for m in mods {
                    let Some(k) = m.get("k").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    if let Some(ex) = by_key.get_mut(k) {
                        if let Some(exo) = ex.as_object_mut() {
                            if let Some(sets) = m.get("set").and_then(|v| v.as_object()) {
                                for (f, fv) in sets {
                                    exo.insert(f.clone(), fv.clone());
                                }
                            }
                            if let Some(unsets) = m.get("unset").and_then(|v| v.as_array()) {
                                for f in unsets {
                                    if let Some(fs) = f.as_str() {
                                        exo.remove(fs);
                                    }
                                }
                            }
                        }
                    } else if let Some(full) = m.get("full") {
                        order.push(k.to_string());
                        by_key.insert(k.to_string(), full.clone());
                    }
                }
            }
            if let Some(ups) = p.get("up").and_then(|v| v.as_array()) {
                for it in ups {
                    let k = item_key(name, it);
                    if !by_key.contains_key(&k) {
                        order.push(k.clone());
                    }
                    by_key.insert(k, it.clone());
                }
            }
            let mut next_vec: Vec<Value> = Vec::with_capacity(by_key.len());
            for k in order {
                if let Some(v) = by_key.remove(&k) {
                    next_vec.push(v);
                }
            }
            if name == "logs" || name == "smsLogs" {
                next_vec.sort_by(|a, b| {
                    let ta = a.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
                    let tb = b.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
                    tb.cmp(&ta)
                });
                let cap = if name == "smsLogs" { 500 } else { 250 };
                if next_vec.len() > cap {
                    next_vec.truncate(cap);
                }
            }
            *vec = next_vec;
        }
    }

    if let Some(maps) = pobj.get("maps").and_then(|v| v.as_object()) {
        for (name, p) in maps {
            let cur_map = tobj
                .entry(name.clone())
                .or_insert_with(|| Value::Object(Map::new()));
            let Some(mobj) = cur_map.as_object_mut() else {
                continue;
            };
            if let Some(dels) = p.get("del").and_then(|v| v.as_array()) {
                for d in dels {
                    if let Some(k) = d.as_str() {
                        if name == "settings" && protect.contains(k) {
                            continue;
                        }
                        mobj.remove(k);
                    }
                }
            }
            if let Some(ups) = p.get("up").and_then(|v| v.as_object()) {
                for (k, v) in ups {
                    if name == "settings" && protect.contains(k.as_str()) {
                        continue;
                    }
                    mobj.insert(k.clone(), v.clone());
                }
            }
        }
    }

    if let Some(scalars) = pobj.get("scalars").and_then(|v| v.as_object()) {
        for (name, v) in scalars {
            if !name.starts_with('_') {
                tobj.insert(name.clone(), v.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_match_query_arabic() {
        assert!(match_query("إبراهيم أحمد الزهراني", "ابراهيم احمد"));
        assert!(match_query("فاطمة مصطفى", "فاطمه مصطفي"));
        assert!(!match_query("خالد العتيبي", "محمد"));
    }

    #[test]
    fn test_attendance_and_manual_override() {
        let day = "2026-12-06"; // Sunday
        let at = |h: u32, m: u32| {
            let nd = parse_day(day).unwrap().and_hms_opt(h, m, 0).unwrap();
            Local.from_local_datetime(&nd).single().unwrap().timestamp_millis()
        };
        let db = json!({
            "settings": {"weekend":[5,6],"holidays":[],"defaultShift":"s1","minGap":20,"absenceEnabled":true},
            "shifts": [{"id":"s1","name":"الصيفي","prep":"06:15","lateFrom":"07:00","lateTo":"08:30","start":"07:00","end":"13:15","grace":0,"earlyLeave":0}],
            "departments": [{"id":"d1","name":"101"}],
            "students": [
                {"id":"1","name":"حاضر","dept":"d1","shift":"s1"},
                {"id":"2","name":"متأخر","dept":"d1","shift":"s1"},
                {"id":"3","name":"غائب","dept":"d1","shift":"s1"},
                {"id":"4","name":"دائم","dept":"d1","shift":"s1","alwaysPresent":true},
                {"id":"5","name":"تغييب يدوي","dept":"d1","shift":"s1"}
            ],
            "punches": [
                ["1", at(6, 50), "dev1"],
                ["2", at(7, 20), "dev1"],
                ["5", at(6, 40), "dev1"]
            ],
            "manualAtt": {
                "5|2026-12-06": {"status":"absent","at": at(9, 0)}
            }
        });
        let rows = build_report(&db, day, day, at(10, 0), false);
        let by_id: HashMap<_, _> = rows.iter().map(|r| (r.id.as_str(), r)).collect();
        assert_eq!(by_id["1"].status, "present");
        assert_eq!(by_id["2"].status, "late");
        assert_eq!(by_id["2"].late_min, 20);
        assert_eq!(by_id["3"].status, "absent");
        assert_eq!(by_id["4"].status, "present");
        assert_eq!(by_id["5"].status, "absent");
        assert!(by_id["5"].manual);
    }

    #[test]
    fn test_three_way_merge_preserves_host_data() {
        let base = json!({
            "students": [{"id":"1","name":"أحمد","fpCount":1}],
            "punches": [["1", 1000, "d1"]],
            "settings": {"minGap": 20, "theme": {"mode": "light"}}
        });
        let mut follower = base.clone();
        follower["students"][0]["name"] = json!("أحمد علي");
        follower["settings"]["theme"]["mode"] = json!("dark");

        let mut host = base.clone();
        host["students"].as_array_mut().unwrap().push(json!({"id":"2","name":"خالد"}));
        host["punches"].as_array_mut().unwrap().push(json!(["2", 2000, "d1"]));

        let (patch, changes) = compute_db_patch(Some(&base), &follower, &["theme"]);
        assert!(changes > 0);
        apply_db_patch(&mut host, &patch, &["theme"]);
        assert_eq!(host["students"].as_array().unwrap().len(), 2);
        assert_eq!(host["students"][0]["name"], "أحمد علي");
        assert_eq!(host["punches"].as_array().unwrap().len(), 2);
        assert_eq!(host["settings"]["theme"]["mode"], "light");
    }
}
