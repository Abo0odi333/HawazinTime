use crate::logic::{build_report, day_key, fmt_min, hm, monthly, now_ms, value_to_str};
use calamine::{open_workbook_auto, Reader};
use rust_xlsxwriter::{Color, Format, FormatAlign, FormatBorder, Workbook};
use serde_json::Value;
use std::path::Path;

fn parse_argb(hex: &str) -> Option<Color> {
    let h = hex.trim().trim_start_matches('#');
    let rgb = if h.len() == 8 { &h[2..] } else if h.len() == 6 { h } else { return None };
    u32::from_str_radix(rgb, 16).ok().map(Color::RGB)
}

pub fn build_xlsx_from_sheets(sheets: &[Value]) -> Result<Vec<u8>, String> {
    let mut wb = Workbook::new();
    let header_fmt = Format::new()
        .set_bold()
        .set_font_name("Arial")
        .set_font_size(11)
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x7600C9))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xD9DFD5));

    let base_cell_fmt = Format::new()
        .set_font_name("Arial")
        .set_font_size(11)
        .set_font_color(Color::RGB(0x1F2937))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(0xD9DFD5));

    for (idx, sh) in sheets.iter().enumerate() {
        let raw_name = sh.get("name").and_then(|v| v.as_str()).unwrap_or("Sheet");
        let clean_name: String = raw_name
            .chars()
            .map(|c| if "\\/*?:[]".contains(c) { '-' } else { c })
            .take(31)
            .collect();
        let sheet_name = if clean_name.is_empty() {
            format!("Sheet{}", idx + 1)
        } else {
            clean_name
        };

        let ws = wb.add_worksheet();
        ws.set_name(&sheet_name).map_err(|e| e.to_string())?;
        ws.set_right_to_left(true);
        ws.set_freeze_panes(1, 0).map_err(|e| e.to_string())?;

        let headers = sh.get("headers").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let widths = sh.get("widths").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let colors = sh.get("colors").and_then(|v| v.as_array()).cloned().unwrap_or_default();

        ws.set_row_height(0, 22).map_err(|e| e.to_string())?;
        for (c, h) in headers.iter().enumerate() {
            let col = c as u16;
            let w = widths.get(c).and_then(|v| v.as_f64()).unwrap_or(18.0);
            ws.set_column_width(col, w).map_err(|e| e.to_string())?;
            ws.write_string_with_format(0, col, value_to_str(h), &header_fmt)
                .map_err(|e| e.to_string())?;
        }

        let col_formats: Vec<Option<Format>> = (0..headers.len())
            .map(|c| {
                colors
                    .get(c)
                    .and_then(|v| v.as_str())
                    .and_then(parse_argb)
                    .map(|col_c| base_cell_fmt.clone().set_background_color(col_c))
            })
            .collect();

        if let Some(rows) = sh.get("rows").and_then(|v| v.as_array()) {
            for (r_idx, row) in rows.iter().enumerate() {
                let excel_row = (r_idx + 1) as u32;
                ws.set_row_height(excel_row, 22).map_err(|e| e.to_string())?;
                if let Some(cells) = row.as_array() {
                    for (c_idx, val) in cells.iter().enumerate() {
                        let col = c_idx as u16;
                        let s = value_to_str(val);
                        let fmt = if !s.is_empty() {
                            col_formats
                                .get(c_idx)
                                .and_then(|x| x.as_ref())
                                .unwrap_or(&base_cell_fmt)
                        } else {
                            &base_cell_fmt
                        };
                        if let Some(n) = val.as_f64() {
                            ws.write_number_with_format(excel_row, col, n, fmt)
                                .map_err(|e| e.to_string())?;
                        } else {
                            ws.write_string_with_format(excel_row, col, &s, fmt)
                                .map_err(|e| e.to_string())?;
                        }
                    }
                }
            }
        }
    }

    wb.save_to_buffer().map_err(|e| e.to_string())
}

pub fn save_xlsx_to_path(path: &Path, sheets: &[Value]) -> Result<(), String> {
    let bytes = build_xlsx_from_sheets(sheets)?;
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

pub fn read_xlsx_rows(path: &Path) -> Result<Vec<Vec<String>>, String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "csv" {
        let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for line in raw.lines() {
            let line = line.trim_start_matches('\u{feff}').trim();
            if line.is_empty() {
                continue;
            }
            let sep = if line.contains('\t') {
                '\t'
            } else if line.contains(';') {
                ';'
            } else {
                ','
            };
            let cols: Vec<String> = line
                .split(sep)
                .map(|c| c.trim().trim_matches('"').to_string())
                .collect();
            if cols.iter().any(|c| !c.is_empty()) {
                out.push(cols);
            }
        }
        return Ok(out);
    }

    let mut workbook = open_workbook_auto(path).map_err(|e| e.to_string())?;
    let mut rows = Vec::new();
    let names = workbook.sheet_names().to_vec();
    for name in names {
        if let Ok(range) = workbook.worksheet_range(&name) {
            for r in range.rows() {
                let vals: Vec<String> = r
                    .iter()
                    .map(|cell| match cell {
                        calamine::Data::Float(f) if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 => {
                            format!("{}", *f as i64)
                        }
                        calamine::Data::Int(i) => i.to_string(),
                        _ => cell.to_string().trim().to_string(),
                    })
                    .collect();
                if vals.iter().any(|v| !v.is_empty()) {
                    rows.push(vals);
                }
            }
        }
    }
    Ok(rows)
}

pub struct BuiltReportXlsx {
    pub empty: bool,
    pub buffer: Vec<u8>,
    pub count: usize,
    pub title: String,
    pub file: String,
    pub today: String,
}

pub fn build_tg_daily_xlsx(kind: &str, db: &Value) -> Result<BuiltReportXlsx, String> {
    let today = day_key(now_ms());
    let ab = db
        .get("settings")
        .and_then(|v| v.get("absenceEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let mut rows = build_report(db, &today, &today, now_ms(), true);

    let (title, file) = match kind {
        "present" => ("ملف الحضور", format!("الحضور-{today}.xlsx")),
        "late" => ("ملف التأخير", format!("التأخير-{today}.xlsx")),
        "absent" => ("ملف الغياب", format!("الغياب-{today}.xlsx")),
        _ => ("ملف التحضير", format!("التحضير-{today}.xlsx")),
    };

    rows.retain(|r| match kind {
        "present" => r.status == "present",
        "late" => r.status == "late",
        "absent" => r.status == "absent",
        _ => r.status != "pending",
    });
    rows.sort_by(|a, b| a.name.cmp(&b.name));

    if rows.is_empty() {
        return Ok(BuiltReportXlsx {
            empty: true,
            buffer: Vec::new(),
            count: 0,
            title: title.to_string(),
            file,
            today,
        });
    }

    let (headers, widths, colors, data_rows): (Vec<Value>, Vec<Value>, Vec<Value>, Vec<Value>) =
        match kind {
            "present" => (
                vec!["رقم الطالب".into(), "الاسم".into(), "القسم".into(), "وقت الدخول".into(), "الحالة".into()],
                vec![18.into(), 32.into(), 16.into(), 14.into(), 14.into()],
                vec![Value::Null, Value::Null, Value::Null, Value::Null, "FFE4F5D0".into()],
                rows.iter()
                    .map(|x| {
                        serde_json::json!([
                            x.id,
                            x.name,
                            x.dept,
                            x.first.map(hm).unwrap_or_else(|| "-".into()),
                            "حاضر"
                        ])
                    })
                    .collect(),
            ),
            "late" => (
                vec!["رقم الطالب".into(), "الاسم".into(), "القسم".into(), "وقت الدخول".into(), "مدة التأخير".into()],
                vec![18.into(), 32.into(), 16.into(), 14.into(), 18.into()],
                vec![Value::Null, Value::Null, Value::Null, Value::Null, "FFFDF0CF".into()],
                rows.iter()
                    .map(|x| {
                        serde_json::json!([
                            x.id,
                            x.name,
                            x.dept,
                            x.first.map(hm).unwrap_or_else(|| "-".into()),
                            fmt_min(x.late_min)
                        ])
                    })
                    .collect(),
            ),
            "absent" => (
                vec!["رقم الطالب".into(), "الاسم".into(), "القسم".into(), "الحالة".into()],
                vec![18.into(), 32.into(), 16.into(), 14.into()],
                vec![Value::Null, Value::Null, Value::Null, "FFFDE4E4".into()],
                rows.iter()
                    .map(|x| serde_json::json!([x.id, x.name, x.dept, "غائب"]))
                    .collect(),
            ),
            _ => {
                let mut h = vec!["رقم الطالب".into(), "الاسم".into(), "القسم".into(), "وقت الدخول".into(), "حضور في الوقت".into(), "حضور متأخر".into()];
                let mut w = vec![18.into(), 32.into(), 16.into(), 14.into(), 15.into(), 18.into()];
                let mut c = vec![Value::Null, Value::Null, Value::Null, Value::Null, "FFE4F5D0".into(), "FFFDF0CF".into()];
                if ab {
                    h.push("غياب".into());
                    w.push(12.into());
                    c.push("FFFDE4E4".into());
                }
                let dr = rows
                    .iter()
                    .map(|x| {
                        let mut v = vec![
                            Value::String(x.id.clone()),
                            Value::String(x.name.clone()),
                            Value::String(x.dept.clone()),
                            Value::String(x.first.map(hm).unwrap_or_else(|| "-".into())),
                            Value::String(if x.status == "present" { "✓".into() } else { String::new() }),
                            Value::String(if x.status == "late" { fmt_min(x.late_min) } else { String::new() }),
                        ];
                        if ab {
                            v.push(Value::String(if x.status == "absent" { "✓".into() } else { String::new() }));
                        }
                        Value::Array(v)
                    })
                    .collect();
                (h, w, c, dr)
            }
        };

    let sheet = serde_json::json!({
        "name": today,
        "headers": headers,
        "widths": widths,
        "colors": colors,
        "rows": data_rows
    });
    let buffer = build_xlsx_from_sheets(&[sheet])?;
    Ok(BuiltReportXlsx {
        empty: false,
        buffer,
        count: rows.len(),
        title: title.to_string(),
        file,
        today,
    })
}

pub fn build_tg_monthly_xlsx(db: &Value) -> Result<(bool, Vec<u8>, usize, String, String), String> {
    let today = day_key(now_ms());
    let month = today[..7].to_string();
    let parts: Vec<i32> = month.split('-').filter_map(|x| x.parse().ok()).collect();
    let (y, m) = (parts.first().copied().unwrap_or(2026), parts.get(1).copied().unwrap_or(1));
    let last_day_num = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) { 29 } else { 28 },
        _ => 30,
    };
    let from = format!("{month}-01");
    let to = format!("{month}-{last_day_num:02}");
    let ab = db
        .get("settings")
        .and_then(|v| v.get("absenceEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let mut rows = monthly(&build_report(db, &from, &to, now_ms(), false));
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    let file = format!("التقرير-الشهري-{month}.xlsx");
    if rows.is_empty() {
        return Ok((true, Vec::new(), 0, month, file));
    }
    let mut headers: Vec<Value> = vec![
        "رقم الطالب".into(),
        "الاسم".into(),
        "القسم".into(),
        "أيام الحضور".into(),
        "أيام التأخير".into(),
        "مجموع التأخير".into(),
    ];
    let mut widths: Vec<Value> = vec![18.into(), 32.into(), 16.into(), 14.into(), 14.into(), 16.into()];
    if ab {
        headers.push("أيام الغياب".into());
        widths.push(14.into());
    }
    let data_rows: Vec<Value> = rows
        .iter()
        .map(|x| {
            let mut v: Vec<Value> = vec![
                x.id.clone().into(),
                x.name.clone().into(),
                x.dept.clone().into(),
                (x.present as i64).into(),
                (x.late as i64).into(),
                if x.late_min > 0 { fmt_min(x.late_min) } else { "-".into() }.into(),
            ];
            if ab {
                v.push((x.absent as i64).into());
            }
            Value::Array(v)
        })
        .collect();
    let sheet = serde_json::json!({
        "name": month,
        "headers": headers,
        "widths": widths,
        "rows": data_rows
    });
    let buffer = build_xlsx_from_sheets(&[sheet])?;
    Ok((false, buffer, rows.len(), month, file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_xlsx_roundtrip() {
        let sheet = serde_json::json!({
            "name": "الطلاب",
            "headers": ["رقم الطالب", "الاسم", "القسم", "رقم الجوال"],
            "widths": [18, 30, 16, 18],
            "rows": [["1150000001", "أحمد العتيبي", "101", "966500000001"]]
        });
        let tmp = std::env::temp_dir().join("hawazintime_test_roundtrip.xlsx");
        save_xlsx_to_path(&tmp, &[sheet]).unwrap();
        let rows = read_xlsx_rows(&tmp).unwrap();
        let _ = std::fs::remove_file(&tmp);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1][0], "1150000001");
        assert_eq!(rows[1][3], "966500000001");
    }
}
