// Экспорт обезличенных данных в CSV и Excel (.xlsx) без внешних библиотек.
import { indicators, daysBetween, sortEntries, overallLabel, diaryIds } from "./calc.js";

export function buildRows(schema, participants) {
  const sexLabel = { female: "Ж", male: "М", solaris: "Крем SOLARIS" };
  const pre = { female: "Ж", male: "М", solaris: "SOLARIS" };
  const ids = diaryIds(schema);
  const age = Object.fromEntries(schema.ageGroups.map((a) => [a.id, a.label]));
  const per = Object.fromEntries(schema.periods.map((p) => [p.id, p.label]));
  const ms = Object.fromEntries(schema.menstrualStatus.map((m) => [m.id, m.label]));
  const items = ids.flatMap((sex) => indicators(schema, sex));
  const naSections = [];
  for (const sex of ids) {
    for (const s of schema.diaries[sex].sections) if (s.na) naSections.push({ sex, id: s.id, title: s.title });
  }
  const reactions = [];
  const seen = new Set();
  for (const sex of ids) {
    for (const r of schema.diaries[sex].tolerability.reactions) {
      if (!seen.has(r.id)) { seen.add(r.id); reactions.push(r); }
    }
  }

  // вопросы с вариантами: профиль участницы и поля записи (у крема)
  const optLabel = (f, v) => (Array.isArray(v) ? v : [v]).map((x) => (f.options || []).find((o) => o.id === x)?.label || x).join("; ");
  const profCols = ids.flatMap((sex) => (schema.diaries[sex].profileFields || []).map((f) => ({ sex, ...f })));
  const fieldCols = ids.flatMap((sex) => (schema.diaries[sex].fields || []).map((f) => ({ sex, ...f })));

  const header = [
    "Участник", "Пол", "Возрастная группа", "Дата начала применения", "День цикла при начале",
    "Период", "Дата заполнения", "День применения", "Менструальный статус", "День текущего цикла",
    ...profCols.map((f) => `${pre[f.sex]}: ${f.label} (исходно)`),
    ...fieldCols.map((f) => `${pre[f.sex]}: ${f.label}`),
    ...items.map((i) => `${pre[i.sex]}: ${i.label}`),
    ...naSections.map((s) => `${pre[s.sex]}: ${s.title} — не применимо`),
    "Использовано свечей (сутки — в первые 14 дней, неделя — далее)", "АД систолическое", "АД диастолическое",
    ...reactions.map((r) => r.label), "Другие нежелательные реакции", "Общая оценка", "Замечания", "Удалено участником",
  ];
  const rows = [header];
  for (const p of participants) {
    for (const e of sortEntries(p.entries)) {
      const d = e.data || {};
      const na = d.na || [];
      const isFollow = e.period !== "baseline";
      rows.push([
        p.id, sexLabel[p.sex], age[p.age_group] || p.age_group, p.start_date, p.cycle_day_at_start ?? "",
        per[e.period] || e.period, e.filled_at, daysBetween(p.start_date, e.filled_at),
        d.menstrual_status ? ms[d.menstrual_status] : "", d.cycle_day ?? "",
        ...profCols.map((f) => { const v = f.sex === p.sex && p.profile ? p.profile[f.id] : undefined; return v === undefined ? "" : optLabel(f, v); }),
        ...fieldCols.map((f) => { const v = f.sex === p.sex && d.choices ? d.choices[f.id] : undefined; return v === undefined ? "" : f.type === "text" ? v : optLabel(f, v); }),
        ...items.map((i) => {
          if (i.sex !== p.sex) return "";
          if (na.includes(i.section)) return "н/п";
          const v = d.values && d.values[i.id];
          return typeof v === "number" ? v : "";
        }),
        ...naSections.map((s) => (s.sex !== p.sex ? "" : na.includes(s.id) ? "да" : "нет")),
        d.supp_count ?? "", d.bp_sys ?? "", d.bp_dia ?? "",
        ...reactions.map((r) => {
          const own = schema.diaries[p.sex].tolerability.reactions.some((x) => x.id === r.id);
          if (!own || !isFollow) return "";
          return (d.reactions || []).includes(r.id) ? "да" : "нет";
        }),
        d.other_reactions || "", d.overall ? overallLabel(schema, d.overall) : "", d.notes || "",
        e.deleted_at ? `${String(e.deleted_at).slice(0, 10)} (${e.deleted_kind === "entry" ? "анкета" : "вся история"})` : "",
      ]);
    }
  }
  return rows;
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function toCsv(rows) {
  const esc = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = "'" + s; // защита от формул в Excel
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Разделитель «;» и BOM — чтобы русский Excel корректно открыл файл.
  return "﻿" + rows.map((r) => r.map((v) => (typeof v === "number" ? String(v).replace(".", ",") : esc(v))).join(";")).join("\r\n");
}

export function downloadCsv(rows, name) {
  download(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }), name);
}

// ------------------------------------------------------------ минимальный XLSX
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) { // files: [{name, data: Uint8Array}] — архив без сжатия (STORE)
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 имена
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cenSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

const xmlEsc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colName(i) {
  let s = "";
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

export function toXlsx(rows) {
  const sheetRows = rows.map((r, ri) => {
    const cells = r.map((v, ci) => {
      const ref = colName(ci) + (ri + 1);
      if (v === "" || v === null || v === undefined) return "";
      if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${ri === 0 ? ' s="1"' : ""}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${ri === 0 ? ' s="1"' : ""}><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join("");
  const enc = new TextEncoder();
  const x = (s) => enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s);
  const files = [
    { name: "[Content_Types].xml", data: x(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      "</Types>") },
    { name: "_rels/.rels", data: x(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      "</Relationships>") },
    { name: "xl/workbook.xml", data: x(
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Данные" sheetId="1" r:id="rId1"/></sheets></workbook>') },
    { name: "xl/_rels/workbook.xml.rels", data: x(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      "</Relationships>") },
    { name: "xl/styles.xml", data: x(
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      "</styleSheet>") },
    { name: "xl/worksheets/sheet1.xml", data: x(
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      `<sheetData>${sheetRows}</sheetData></worksheet>`) },
  ];
  return zip(files);
}

export function downloadXlsx(rows, name) {
  download(toXlsx(rows), name);
}
