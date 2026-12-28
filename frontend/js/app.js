import { api, DEMO, clientId, storageAvailable, todayIso, requestPersistentStorage } from "./storage.js";
import * as C from "./calc.js";
import { buildRows, downloadCsv, downloadXlsx } from "./export.js";
import { remindersHtml, mountReminders, remindersDone } from "./reminders.js";
import { icon, itemIcon, sectionIcon, headingIcon, reactionIcon, diaryIcon } from "./icon-map.js";
import { isStandalone, isIos, promptInstall } from "./recovery.js";
import { safetyHtml, mountSafety, renderRestoreByCode, renderRestoreByLink, upgradeClientId } from "./recovery.js";

const $app = document.getElementById("app");
const state = {
  schema: null,
  mine: { profiles: [], entries: [] },
  loadError: null,
  owner: false,
  ownerData: null,
  filters: { sex: "all", age: "all", period: "any", deleted: "exclude" }, // удалённое участниками не входит в статистику
  dynItem: null,
  dynRange: "14",
  charts: [],
};

// ------------------------------------------------------------------ утилиты
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const fmtDate = (iso) => (iso ? iso.split("-").reverse().join(".") : "");
const fmtShortDate = (iso) => (iso ? iso.slice(8, 10) + "." + iso.slice(5, 7) : "");
const fmtNum = (v, digits = 1) => {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const p = 10 ** digits;
  return String(Math.round(v * p) / p).replace(".", ",").replace("-", "−");
};
const fmtDelta = (v) => (v === null || v === undefined ? "—" : (Math.round(v * 10) / 10 > 0 ? "+" : "") + fmtNum(v));
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}
function fmtDuration(days) {
  if (days === null || days === undefined) return "—";
  if (days < 0) return `до начала (через ${-days} ${plural(-days, "день", "дня", "дней")})`;
  if (days === 0) return "день начала применения";
  if (days < 7) return `${days} ${plural(days, "день", "дня", "дней")}`;
  const w = Math.floor(days / 7), d = days % 7;
  return `${w} нед.` + (d ? ` ${d} ${plural(d, "день", "дня", "дней")}` : "") + ` (${days} ${plural(days, "день", "дня", "дней")})`;
}
const periodOf = (id) => state.schema.periods.find((p) => p.id === id) || { label: id, short: id };
const ageLabel = (id) => (state.schema.ageGroups.find((a) => a.id === id) || {}).label || id;
const profileOf = (sex) => state.mine.profiles.find((p) => p.sex === sex);
const entriesOf = (sex) => state.mine.entries.filter((e) => e.sex === sex);
const SEX_SHORT = { female: "Ж", male: "М", solaris: "Крем" };
const STATUS_WORD = { better: "улучшение", same: "без изменений", worse: "ухудшение" };
const accentColor = (sex) => getComputedStyle(document.body).getPropertyValue(sex ? `--${sex}` : "--text").trim() || "#38414d";

let toastTimer;
function toast(msg, isError = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.toggle("err", isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 5000 : 2600);
}
// Подтверждение действия в окне внутри страницы (стандартный confirm() блокируется в некоторых встроенных окнах).
// Информационное окно с одной кнопкой.
function showInfo(title, lines) {
  const dlg = document.createElement("div");
  dlg.className = "modal";
  dlg.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="i-t">
    <h2 id="i-t">${esc(title)}</h2><ol class="steps">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ol>
    <div class="actions"><button class="btn" data-a="ok">Понятно</button></div></div>`;
  const close = () => { dlg.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest("[data-a]")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(dlg);
  dlg.querySelector("[data-a]").focus();
}

function askConfirm(text, okLabel = "Удалить", okClass = "danger") {
  return new Promise((resolve) => {
    const dlg = document.createElement("div");
    dlg.className = "modal";
    dlg.innerHTML = `<div class="modal-box" role="alertdialog" aria-modal="true" aria-labelledby="m-t">
      <p id="m-t">${esc(text)}</p>
      <div class="actions"><button class="btn ${okClass}" data-a="ok">${esc(okLabel)}</button>
      <button class="btn ghost" data-a="no">Отмена</button></div></div>`;
    const done = (v) => { dlg.remove(); document.removeEventListener("keydown", onKey); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") done(false); };
    dlg.addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]");
      if (a) done(a.dataset.a === "ok");
      else if (e.target === dlg) done(false);
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(dlg);
    dlg.querySelector('[data-a="no"]').focus();
  });
}
function setTabs(active) {
  document.querySelectorAll("#tabs a").forEach((a) => {
    a.classList.toggle("active", a.dataset.tab === active);
    if (a.dataset.tab === "results") a.hidden = !state.owner;
  });
}
function setTheme(sex) {
  document.body.classList.remove("female", "male", "solaris", "owner");
  if (sex) document.body.classList.add(sex);
}
function destroyCharts() {
  state.charts.forEach((c) => c.destroy());
  state.charts = [];
}
function applyBarWidths(root) {
  root.querySelectorAll("[data-w]").forEach((el) => (el.style.width = Math.max(0, Math.min(100, +el.dataset.w)) + "%"));
}
// Линейный график по реальной шкале времени: x — день от начала применения.
// points: [{ x, y, title, label }]
function lineChart(canvas, { points, color, yMin, yMax, zeroLine }) {
  if (!window.Chart) {
    canvas.parentElement.innerHTML = '<p class="muted">Графики не загрузились. Обновите страницу.</p>';
    return;
  }
  const xs = points.map((p) => p.x);
  const xMin = Math.min(0, ...xs), xMax = Math.max(1, ...xs);
  const span = xMax - xMin;
  const chart = new window.Chart(canvas, {
    type: "line",
    data: {
      datasets: [{ data: points.map((p) => ({ x: p.x, y: p.y })), borderColor: color, backgroundColor: color,
        borderWidth: 2.5, pointRadius: points.length > 30 ? 2.5 : 4, pointHoverRadius: 6, tension: 0, spanGaps: true }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: {
          title: (items) => points[items[0].dataIndex].title,
          label: (ctx) => " " + points[ctx.dataIndex].label,
        } },
      },
      scales: {
        y: {
          min: yMin, max: yMax,
          ticks: { precision: 0, color: "#8e8e93" },
          grid: { color: (ctx) => (zeroLine && ctx.tick && ctx.tick.value === 0 ? "#8e8e93" : "#2c2c2e") },
        },
        x: {
          type: "linear",
          min: xMin, max: xMax,
          title: { display: true, text: "дни от начала применения", color: "#8e8e93" },
          ticks: { color: "#8e8e93", maxRotation: 0, autoSkip: true, stepSize: span <= 16 ? 1 : span <= 35 ? 7 : 14, precision: 0 },
          grid: { color: "#1f1f21" },
        },
      },
    },
  });
  state.charts.push(chart);
}

const restoreCtx = () => ({
  api, state, toast,
  titles: Object.fromEntries(Object.entries(state.schema.diaries).map(([k, d]) => [k, d.title])),
});


// Заголовок раздела с готовой иконкой пакета (только доверенные ключи).
const head = (iconHtml, title, tag = "h2", cls = "") =>
  `<${tag} class="hd-heading${cls ? " " + cls : ""}">${iconHtml}<span>${esc(title)}</span></${tag}>`;
const backLink = (href, label) =>
  `<a href="${href}" class="back" aria-label="${esc(label)}">${icon("chevron-left", { color: false })}</a>`;

function sparkSvg(values, maxV, status) {
  const v = values.slice(-8);
  const W = 104, H = 62, bw = 7, gap = (W - bw * 8) / 7;
  const x0 = W - v.length * bw - (v.length - 1) * gap;
  const bars = v.map((val, i) => {
    const h = Math.max(4, (val / maxV) * (H - 4));
    const last = i === v.length - 1;
    return `<rect x="${(x0 + i * (bw + gap)).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="3.5"
      class="${last ? "last " + (status || "none") : ""}"/>`;
  }).join("");
  return `<svg class="m-spark" viewBox="0 0 ${W} ${H}" aria-hidden="true">${bars}</svg>`;
}

function whenLabel(e) {
  if (e.filled_at === todayIso() && e.created_at) {
    const d = new Date(e.created_at);
    if (!Number.isNaN(d.getTime())) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return fmtShortDate(e.filled_at);
}

// ------------------------------------------------------------------ маршруты
async function route() {
  destroyCharts();
  document.body.classList.remove("form-mode");
  const [a, b, c] = location.hash.replace(/^#\/?/, "").split("/");
  window.scrollTo(0, 0);
  if (!state.schema) return;
  if (a === "fill" && state.schema.diaries[b]) return renderForm(b);
  if (a === "edit") return renderForm(null, Number(b));
  if (a === "history") return renderMyHistory(b);
  if (a === "results") return renderResults(b === "p" ? Number(c) : null);
  if (a === "owner") return renderOwnerActivate();
  if (a === "restore") { setTabs(null); setTheme(null); return renderRestoreByCode($app, b, restoreCtx()); }
  if (a === "r") { setTabs(null); setTheme(null); return renderRestoreByLink($app, b, restoreCtx()); }
  return renderHome();
}

// Данные для памятки: дневники участника, номера, даты начала.
function memoInfo() {
  const ps = state.mine.profiles;
  return {
    diaries: ps.map((p) => ({ title: state.schema.diaries[p.sex].title, number: p.id, start: p.start_date })),
    accent: ps.length === 1 ? ({ female: "#8d3f52", male: "#3c5d8a", solaris: "#9a6a12" }[ps[0].sex] || "#38414d") : "#38414d",
  };
}

// ------------------------------------------------------------------ главная
// ---------------------------------------------------- выбор дневника
// После подтверждения на главной остаётся только выбранный дневник. Пока анкеты не сохранены,
// выбор хранится в браузере и его можно изменить; после сохранения дневник определяется историей.
const KEY_DIARY = "hd.diarySex";
const getChosen = () => { try { return localStorage.getItem(KEY_DIARY); } catch { return null; } };
const setChosen = (sex) => { try { sex ? localStorage.setItem(KEY_DIARY, sex) : localStorage.removeItem(KEY_DIARY); } catch { /* ignore */ } };
// Дополнительные исследования, которые участник добавил кнопкой «Добавить исследование».
// После первой анкеты дневник определяется историей, до неё — этим списком.
const KEY_EXTRA = "hd.extraDiaries";
const getExtra = () => { try { const a = JSON.parse(localStorage.getItem(KEY_EXTRA) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const setExtra = (list) => { try { localStorage.setItem(KEY_EXTRA, JSON.stringify([...new Set(list)])); } catch { /* ignore */ } };
function visibleDiaries() {
  const all = Object.keys(state.schema.diaries);
  if (state.owner) return all; // владельцу для проверки доступны все дневники
  const saved = state.mine.profiles.map((p) => p.sex);
  const extra = getExtra();
  if (saved.length) return all.filter((s) => saved.includes(s) || extra.includes(s));
  const chosen = getChosen();
  if (all.includes(chosen)) return all.filter((s) => s === chosen || extra.includes(s));
  return all;
}
// Исследования, которые ещё можно добавить
const addableDiaries = () => (state.owner || !diaryLocked() ? [] : Object.keys(state.schema.diaries).filter((s) => !visibleDiaries().includes(s)));

// Выбор исследования из списка; возвращает код дневника или null.
function pickDiary(list) {
  return new Promise((resolve) => {
    const dlg = document.createElement("div");
    dlg.className = "modal";
    dlg.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="pd-t"><h2 id="pd-t">Добавить исследование</h2>
      <p class="muted">Выберите исследование, в котором вы участвуете.</p>
      <div class="radio-list">${list.map((sx) => { const d = state.schema.diaries[sx];
        return `<button type="button" class="chip" data-pick="${sx}"><b>${esc(d.tile || d.title)}</b><br><span class="muted">${esc(d.product || "")}</span></button>`; }).join("")}</div>
      <div class="actions"><button class="btn ghost" data-a="no">Отмена</button></div></div>`;
    document.body.appendChild(dlg);
    const done = (v) => { dlg.remove(); resolve(v); };
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pick]");
      if (b) done(b.dataset.pick);
      else if (e.target === dlg || e.target.closest('[data-a="no"]')) done(null);
    });
  });
}
const diaryLocked = () => !state.owner && (state.mine.profiles.length > 0 || !!getChosen());

function renderHome() {
  setTabs("fill");
  setTheme(null);
  const btn = (sex) => {
    const d = state.schema.diaries[sex];
    const p = profileOf(sex);
    const n = entriesOf(sex).length;
    const status = p
      ? `${n} ${plural(n, "анкета", "анкеты", "анкет")} · ${fmtDuration(C.daysBetween(p.start_date, todayIso())).replace(/ \(.*\)$/, "")}`
      : "Начать дневник";
    return `<a class="choice-btn ${sex}" href="#/fill/${sex}">${diaryIcon(sex, { size: "hero", cls: "ico" })}
      <span><span class="t">${esc(d.tile || d.title)}</span>
      ${d.product ? `<span class="s">${esc(d.product)}</span>` : ""}
      <span class="st">${esc(status)}</span></span></a>`;
  };
  const hasHistory = state.mine.entries.length > 0;
  // напоминания настраиваются один раз — на главной после первой анкеты, пока не включены
  const remProfile = state.mine.profiles.find((p) => visibleDiaries().includes(p.sex));
  const homeReminders = hasHistory && remProfile && !remindersDone(remProfile);
  $app.innerHTML = `<div class="page">
    <section class="hero">
      <h1 id="home-title">Дневник исследования</h1>
    </section>
    ${state.loadError ? `<div class="note warn">${esc(state.loadError)} <button class="btn small ghost" id="retry">Повторить</button></div>` : ""}
    ${(() => { const vis = visibleDiaries(); return `<div class="choice${vis.length === 1 ? " single" : ""}">${vis.map(btn).join("")}</div>`; })()}
    ${!state.owner && !state.mine.profiles.length && getChosen() ? '<p class="center small"><button type="button" class="linklike" id="change-diary">Выбрать другой дневник</button></p>' : ""}
    ${homeReminders ? remindersHtml() : ""}
    ${addableDiaries().length ? `<div class="choice">
      <button type="button" class="choice-btn plain row-card" id="add-study">${icon("clipboard-pen-line", { size: "tile", cls: "ic-cyan" })}
        <span class="rc-text"><span class="t">Добавить исследование</span><span class="s">Если вы участвуете ещё в одном</span></span>
        ${icon("chevron-right", { color: false, cls: "rc-chev" })}</button>
    </div>` : ""}
    ${hasHistory ? `<div class="choice">
      <a class="choice-btn plain row-card" href="#/history">${icon("chart-no-axes-combined", { size: "tile" })}
        <span class="rc-text"><span class="t">Моя история</span><span class="s">Динамика показателей</span></span>
        ${icon("chevron-right", { color: false, cls: "rc-chev" })}</a>
    </div>` : ""}
    ${isStandalone() ? "" : `<div class="choice">
      <button type="button" class="choice-btn plain row-card" id="home-install">${icon("smartphone", { size: "tile", cls: "ic-cyan" })}
        <span class="rc-text"><span class="t">Добавить на главный экран</span><span class="s">Дневник откроется как приложение</span></span>
        ${icon("chevron-right", { color: false, cls: "rc-chev" })}</button>
    </div>`}
    ${storageAvailable() ? "" : '<div class="note warn">Браузер не разрешает сохранять данные (возможно, включён приватный режим). История может не сохраниться.</div>'}
  </div>`;
  // первый выбор дневника — с подтверждением
  $app.querySelectorAll(".choice-btn.female, .choice-btn.male, .choice-btn.solaris").forEach((a) => a.addEventListener("click", async (ev) => {
    if (diaryLocked()) return;
    ev.preventDefault();
    const sex = Object.keys(state.schema.diaries).find((k) => a.classList.contains(k));
    const ok = await askConfirm(`Вы выбрали «${state.schema.diaries[sex].title}». Подтвердите выбор: после этого на главном экране останется только этот дневник.`, "Подтвердить", "");
    if (!ok) return;
    setChosen(sex);
    location.hash = `#/fill/${sex}`;
  }));
  const addBtn = document.getElementById("add-study");
  if (addBtn) addBtn.addEventListener("click", async () => {
    const sex = await pickDiary(addableDiaries());
    if (!sex) return;
    const d = state.schema.diaries[sex];
    if (!(await askConfirm(`Добавить исследование «${d.tile || d.title} — ${d.product || ""}»? На главном экране появится ещё одна плитка.`, "Добавить"))) return;
    setExtra([...getExtra(), sex]);
    location.hash = `#/fill/${sex}`;
  });
  const change = document.getElementById("change-diary");
  if (change) change.addEventListener("click", () => { setChosen(null); renderHome(); });
  if (homeReminders) {
    mountReminders(remProfile, remProfile.sex, toast, {
      home: true,
      onDone: () => { const r = document.getElementById("reminders"); if (r) r.remove(); },
    });
  }
  const inst = document.getElementById("home-install");
  if (inst) inst.addEventListener("click", async () => {
    if (await promptInstall()) { renderHome(); return; }
    showInfo("Добавить на главный экран", isIos()
      ? ["Откройте дневник в Safari.", "Нажмите «Поделиться» — квадрат со стрелкой вверх.", "Выберите «На экран „Домой“» и нажмите «Добавить».", "Дальше открывайте дневник с этой иконки."]
      : ["Откройте меню браузера (⋮ или ⋯).", "Выберите «Установить приложение» или «Добавить на главный экран».", "Подтвердите установку.", "Дальше открывайте дневник с этой иконки."]);
  });
  // Скрытый вход для владельца (нужен в установленном приложении, где нет адресной строки):
  // долгое нажатие на заголовок (2 с) или 5 нажатий с паузами не больше 3 с. Доступ по-прежнему проверяет база.
  const title = document.getElementById("home-title");
  let taps = 0, tapTimer, holdTimer;
  const openOwner = () => { taps = 0; clearTimeout(holdTimer); location.hash = "#/owner"; };
  title.addEventListener("pointerdown", () => {
    clearTimeout(holdTimer);
    holdTimer = setTimeout(openOwner, 2000);
  });
  const cancelHold = () => clearTimeout(holdTimer);
  title.addEventListener("pointerleave", cancelHold);
  title.addEventListener("pointercancel", cancelHold);
  title.addEventListener("pointerup", () => {
    cancelHold();
    taps++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => (taps = 0), 3000);
    if (taps >= 5) openOwner();
  });
  title.addEventListener("contextmenu", (e) => e.preventDefault()); // без системного меню при удержании
  const r = document.getElementById("retry");
  if (r) r.onclick = () => init(true);
}

// ------------------------------------------------------------------ анкета
function suggestPeriod(entries, startIso, editingId, sex) {
  // Первые 14 дней — ежедневные анкеты, затем еженедельные.
  const others = entries.filter((e) => e.id !== editingId);
  const filled = new Set(others.map((e) => e.period));
  const days = C.daysBetween(startIso, todayIso());
  if (!others.length && days <= 1) return "baseline";
  if (days <= 0) return filled.has("baseline") ? "extra" : "baseline";
  const candidates = C.periodsOf(state.schema, sex).filter((p) => p.day && (days > 14 ? p.day > 14 : p.day <= 14));
  let best = null;
  for (const p of candidates) {
    if (!best || Math.abs(p.day - days) < Math.abs(best.day - days)) best = p;
  }
  if (Math.abs(best.day - days) > 3) return "extra"; // далеко от недельного срока
  return filled.has(best.id) ? "extra" : best.id;
}

function scaleHtml(item, value, disabled) {
  const btns = Array.from({ length: 11 }, (_, v) =>
    `<button type="button" role="radio" aria-checked="${value === v}" data-item="${item.id}" data-v="${v}" aria-label="${v}">${v}</button>`).join("");
  return `<div class="scale-item" data-wrap="${item.id}">
    <div class="q"><span id="l-${item.id}">${esc(item.label)}</span><span class="val" data-val="${item.id}">${value ?? ""}</span></div>
    <div class="scale" role="radiogroup" aria-labelledby="l-${item.id}">${btns}</div>
  </div>`;
}
function countHtml(item, value) {
  return `<div class="scale-item"><div class="q"><label for="c-${item.id}">${esc(item.label)}</label></div>
    <div class="bp"><input type="number" inputmode="numeric" min="0" max="${item.max}" step="1" id="c-${item.id}" data-count="${item.id}" value="${value ?? ""}">
    <span class="muted small">${esc(item.unit || "")}</span></div></div>`;
}

// условия показа блока: data-only / data-exclude (по сроку заполнения)
const condAttrs = (x) => `${x.only ? `data-only="${x.only.join(",")}"` : ""} ${x.exclude ? `data-exclude="${x.exclude.join(",")}"` : ""}`;
const condMet = (el, period) => {
  const only = el.dataset.only, excl = el.dataset.exclude;
  return (!only || only.split(",").includes(period)) && (!excl || !excl.split(",").includes(period));
};
// Вопрос с вариантами: кнопки-«чипсы». single — один ответ (повторное нажатие снимает), multi — несколько,
// text — свободный ответ. scope: "pf" — профиль участницы, "ch" — поле записи.
function choiceHtml(fd, value, scope) {
  const lbl = `<span class="label" id="fl-${scope}-${fd.id}">${esc(fd.label)}</span>`;
  if (fd.type === "text") {
    return `<div class="field-group" data-field="${fd.id}" ${condAttrs(fd)}><label class="label" for="ft-${fd.id}">${esc(fd.label)}</label>
      <textarea id="ft-${fd.id}" data-chtext="${fd.id}" maxlength="${fd.max || 1000}">${esc(value || "")}</textarea></div>`;
  }
  const on = (id) => (fd.type === "multi" ? value instanceof Set && value.has(id) : value === id);
  const chips = fd.options.map((o) =>
    `<button type="button" class="chip" data-${scope}="${fd.id}" data-opt="${o.id}" aria-pressed="${on(o.id)}">${esc(o.label)}</button>`).join("");
  return `<div class="field-group" data-field="${fd.id}" ${condAttrs(fd)} role="group" aria-labelledby="fl-${scope}-${fd.id}">${lbl}
    <div class="radio-list compact">${chips}</div></div>`;
}

function renderForm(sexArg, editId) {
  const schema = state.schema;
  let entry = null;
  let sex = sexArg;
  if (editId) {
    entry = state.mine.entries.find((e) => e.id === editId);
    if (!entry) {
      $app.innerHTML = `<div class="page empty">Запись не найдена. <a href="#/history">К истории</a></div>`;
      return;
    }
    sex = entry.sex;
  }
  if (!entry && !visibleDiaries().includes(sex)) { location.replace("#/"); return; }
  if (!entry && !diaryLocked() && !state.owner) setChosen(sex); // прямой переход в анкету = выбор дневника
  setTabs(entry ? "history" : "fill");
  setTheme(sex);
  document.body.classList.add("form-mode"); // в анкете панель вкладок не нужна и мешает клавиатуре
  const diary = schema.diaries[sex];
  const profile = profileOf(sex);
  const entries = entriesOf(sex);
  const d = entry ? entry.data : {};
  const filledAt = entry ? entry.filled_at : todayIso();
  const lastFemale = [...entries].reverse().find((e) => e.data && e.data.menstrual_status);
  const f = {
    values: { ...(d.values || {}) },
    na: new Set(d.na || []),
    menstrual_status: entry ? d.menstrual_status ?? null : lastFemale ? lastFemale.data.menstrual_status : null,
    overall: d.overall ?? null,
    reactions: new Set(d.reactions || []),
    // вопросы с вариантами: профиль участницы и поля записи (у крема)
    pf: Object.fromEntries(Object.entries((profile && profile.profile) || {}).map(([k, v]) => [k, Array.isArray(v) ? new Set(v) : v])),
    ch: Object.fromEntries(Object.entries(d.choices || {}).map(([k, v]) => [k, Array.isArray(v) ? new Set(v) : v])),
  };
  const periodsList = C.periodsOf(schema, sex);
  const startDefault = profile ? profile.start_date : todayIso();
  let period = entry ? entry.period : suggestPeriod(entries, startDefault, null, sex);
  let periodTouched = !!entry;
  const filled = new Set(entries.filter((e) => !entry || e.id !== entry.id).map((e) => e.period));

  const ageOpts = schema.ageGroups.map((a) =>
    `<option value="${a.id}" ${profile && profile.age_group === a.id ? "selected" : ""}>${esc(a.label)}</option>`).join("");
  const profileFields = `
    <div class="row2">
      <div class="field"><label for="age">Возрастная группа</label>
        <select id="age" required><option value="">Выберите…</option>${ageOpts}</select></div>
      <div class="field"><label for="start">${esc(diary.startLabel || "Дата начала применения")}</label>
        <input type="date" id="start" required value="${esc(startDefault)}"></div>
    </div>
    ${sex === "female" ? `<div class="field"><label for="cstart">День менструального цикла на момент начала применения</label>
      <input type="number" inputmode="numeric" id="cstart" min="1" max="90" value="${profile && profile.cycle_day_at_start != null ? profile.cycle_day_at_start : ""}"></div>` : ""}
    ${(diary.profileFields || []).length ? `<div class="profile-fields">${diary.profileFields.map((fd) => choiceHtml(fd, f.pf[fd.id], "pf")).join("")}</div>` : ""}`;

  const profileBlock = profile
    ? `<div class="kv"><span>Возраст: <b>${esc(ageLabel(profile.age_group))}</b></span>
         <span>Начало применения: <b>${fmtDate(profile.start_date)}</b></span></div>
       <details class="profile-edit"><summary>Изменить исходные данные</summary>${profileFields}</details>`
    : profileFields;

  const periodOpts = periodsList.map((p) =>
    `<option value="${p.id}" ${p.id === period ? "selected" : ""}>${esc(p.label)}${filled.has(p.id) && p.id !== "extra" ? " — уже заполнено" : ""}</option>`).join("");

  const msChips = schema.menstrualStatus.map((m) =>
    `<button type="button" class="chip" data-ms="${m.id}" aria-pressed="${f.menstrual_status === m.id}">${esc(m.label)}</button>`).join("");

  const sectionsHtml = diary.sections.map((s) => {
    const isNa = f.na.has(s.id);
    const items = s.items.map((it) => (it.type === "scale" ? scaleHtml(it, f.values[it.id]) : countHtml(it, f.values[it.id]))).join("");
    return `<section class="card" data-sec="${s.id}" ${condAttrs(s)}>
      ${head(sectionIcon(s.id, { size: "tile" }), s.title)}
      ${s.note ? `<p class="hint">${esc(s.note)}</p>` : ""}
      ${s.na ? `<label class="check na"><input type="checkbox" data-na="${s.id}" ${isNa ? "checked" : ""}><span>${esc(s.na)}</span></label>` : ""}
      <div data-section="${s.id}" class="${isNa ? "disabled-block" : ""}">${items}</div>
    </section>`;
  }).join("");

  const groupCard = (g) => {
    const fds = (diary.fields || []).filter((fd) => fd.group === g.id);
    return `<section class="card" data-fgroup="${g.id}" ${condAttrs(g)}>
      ${head(headingIcon(g.title, { size: "tile" }), g.title)}
      ${fds.map((fd) => choiceHtml(fd, f.ch[fd.id], "ch")).join("")}
    </section>`;
  };
  const groupsTop = (diary.fieldGroups || []).filter((g) => !g.end).map(groupCard).join("");
  const groupsEnd = (diary.fieldGroups || []).filter((g) => g.end).map(groupCard).join("");

  const tol = diary.tolerability;
  const reactionsHtml = tol.reactions.map((r) =>
    `<label class="check"><input type="checkbox" data-reaction="${r.id}" ${f.reactions.has(r.id) ? "checked" : ""}><span>${esc(r.label)}</span></label>`).join("");
  const overallHtml = schema.overall.map((o) =>
    `<button type="button" class="chip" data-ov="${o.id}" aria-pressed="${f.overall === o.id}">${esc(o.label)}</button>`).join("");

  $app.innerHTML = `<div class="page">
    ${backLink(entry ? "#/history/" + sex : "#/", "Назад")}
    <h1>${esc(diary.title)}</h1>
    ${entry ? `<p class="muted">Исправление записи от ${fmtDate(entry.filled_at)}.</p>` : ""}
    <form id="form" novalidate>
      <section class="card">${head(headingIcon("Исходные данные", { size: "tile" }), "Исходные данные")}${profileBlock}</section>

      <section class="card">
        ${head(headingIcon("Период заполнения", { size: "tile" }), "Период заполнения")}
        <div class="kv">
          <span>Дата заполнения: <b>${fmtDate(filledAt)}</b></span>
          <span>Продолжительность применения: <b id="dur"></b></span>
        </div>
        <div class="field" id="period-field"><label for="period">Период</label>
          <select id="period">${periodOpts}</select>
          <p class="hint" id="period-hint"></p>
        </div>
      </section>

      ${sex === "female" ? `<section class="card">${head(headingIcon("Менструальный цикл", { size: "tile" }), "Менструальный цикл")}
        <div class="field"><span class="label">Менструальный статус</span><div class="chips">${msChips}</div></div>
        <div class="field" id="cday-wrap"><label for="cday">День текущего менструального цикла</label>
          <input type="number" inputmode="numeric" id="cday" min="1" max="90" value="${d.cycle_day ?? ""}"></div>
      </section>` : ""}

      ${sectionsHtml}
      ${groupsTop}

      <section class="card" data-follow>
        ${head(headingIcon("Переносимость", { size: "tile" }), "Переносимость")}
        ${tol.count ? `<div class="field"><label for="supp" id="supp-label">${esc(tol.count.label)}</label>
          <input type="number" inputmode="numeric" id="supp" min="0" max="${tol.count.max}" value="${d.supp_count ?? ""}"></div>` : ""}
        ${tol.bloodPressure ? `<div class="field"><span class="label hd-heading">${headingIcon("Артериальное давление", { size: "small" })}<span>Артериальное давление, если измерялось</span></span>
          <div class="bp"><input type="number" inputmode="numeric" id="bps" min="60" max="260" placeholder="верхнее" aria-label="Систолическое" value="${d.bp_sys ?? ""}">
          <span>/</span><input type="number" inputmode="numeric" id="bpd" min="30" max="160" placeholder="нижнее" aria-label="Диастолическое" value="${d.bp_dia ?? ""}">
          <span class="muted small">мм рт. ст.</span></div></div>` : ""}
        <div class="field"><span class="label hd-heading">${headingIcon("Нежелательные реакции", { size: "small" })}<span>Отметьте, если наблюдалось</span></span>${reactionsHtml}
          <p class="warn-note" id="reaction-warn" role="alert" hidden></p></div>
        <div class="field"><label for="other">Другие нежелательные реакции</label>
          <input type="text" id="other" maxlength="500" placeholder="Если были — кратко опишите" value="${esc(d.other_reactions || "")}"></div>
      </section>

      <section class="card" data-follow>
        ${head(headingIcon("Общая оценка", { size: "tile" }), "Общая оценка")}
        <div class="radio-list">${overallHtml}</div>
      </section>

      ${groupsEnd}

      <section class="card">
        ${head(headingIcon("Дополнительные замечания", { size: "tile" }), "Дополнительные замечания")}
        <textarea id="notes" maxlength="1000">${esc(d.notes || "")}</textarea>
      </section>

      <p id="err" class="error" role="alert"></p>
      <div class="actions"><button type="submit" class="btn wide" id="save">${icon("circle-check", { color: false })}${entry ? "Сохранить исправления" : "Сохранить"}</button></div>
    </form>
  </div>`;

  const form = document.getElementById("form");
  const $period = document.getElementById("period");
  const $start = document.getElementById("start");

  function refreshPeriod() {
    const startIso = $start.value || startDefault;
    const days = $start.value ? C.daysBetween(startIso, filledAt) : null;
    document.getElementById("dur").textContent = fmtDuration(days);
    if (!periodTouched) {
      period = suggestPeriod(entries, startIso, entry && entry.id, sex);
      $period.value = period;
    }
    period = $period.value;
    const hint = document.getElementById("period-hint");
    if (entry) hint.textContent = "";
    else if (filled.has(period) && period !== "extra") hint.textContent = "Анкета за этот период уже заполнена. Новая запись будет добавлена, в расчётах учитывается последняя.";
    else hint.textContent = "";
    form.querySelectorAll("[data-follow]").forEach((el) => (el.hidden = period === "baseline"));
    form.querySelectorAll("[data-only], [data-exclude]").forEach((el) => { el.hidden = !condMet(el, period); });
    // карточка группы полей скрыта, если в этот срок в ней нет ни одного вопроса
    form.querySelectorAll("[data-fgroup]").forEach((card) => {
      if (condMet(card, period)) card.hidden = ![...card.querySelectorAll("[data-field]")].some((x) => !x.hidden);
    });
    const pd = (state.schema.periods.find((p) => p.id === period) || {}).day;
    const suppLabel = document.getElementById("supp-label");
    if (suppLabel) suppLabel.textContent = tol.count.label + " " +
      (pd && pd <= 14 ? "за прошедшие сутки" : pd ? "за прошедшую неделю" : "с прошлой анкеты");
  }
  function refreshCycle() {
    const w = document.getElementById("cday-wrap");
    if (w) w.hidden = f.menstrual_status === "menopause";
  }
  $start.addEventListener("change", refreshPeriod);
  $period.addEventListener("change", () => { periodTouched = true; refreshPeriod(); });
  refreshPeriod();
  refreshCycle();

  form.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.item) {
      const id = b.dataset.item, v = Number(b.dataset.v);
      f.values[id] = f.values[id] === v ? null : v; // повторное нажатие снимает отметку
      form.querySelectorAll(`button[data-item="${id}"]`).forEach((x) => x.setAttribute("aria-checked", String(Number(x.dataset.v) === f.values[id])));
      form.querySelector(`[data-val="${id}"]`).textContent = f.values[id] ?? "";
    } else if (b.dataset.ms) {
      f.menstrual_status = f.menstrual_status === b.dataset.ms ? null : b.dataset.ms;
      form.querySelectorAll("[data-ms]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.ms === f.menstrual_status)));
      refreshCycle();
    } else if (b.dataset.pf || b.dataset.ch) {
      const scope = b.dataset.pf ? "pf" : "ch";
      const id = b.dataset[scope], opt = b.dataset.opt;
      const fd = (scope === "pf" ? diary.profileFields : diary.fields).find((x) => x.id === id);
      const bag = f[scope];
      if (fd.type === "multi") {
        const set = bag[id] instanceof Set ? bag[id] : (bag[id] = new Set());
        if (set.has(opt)) set.delete(opt);
        else {
          set.add(opt);
          if (opt === "none") [...set].forEach((x) => x !== "none" && set.delete(x)); // «Нет / Ничего из этого» исключает остальное
          else set.delete("none");
        }
      } else {
        bag[id] = bag[id] === opt ? null : opt; // повторное нажатие снимает ответ
      }
      form.querySelectorAll(`[data-${scope}="${id}"]`).forEach((x) =>
        x.setAttribute("aria-pressed", String(fd.type === "multi" ? bag[id].has(x.dataset.opt) : bag[id] === x.dataset.opt)));
    } else if (b.dataset.ov) {
      f.overall = f.overall === b.dataset.ov ? null : b.dataset.ov;
      form.querySelectorAll("[data-ov]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.ov === f.overall)));
    }
  });
  form.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.dataset.na) {
      t.checked ? f.na.add(t.dataset.na) : f.na.delete(t.dataset.na);
      form.querySelector(`[data-section="${t.dataset.na}"]`).classList.toggle("disabled-block", t.checked);
    } else if (t.dataset.reaction) {
      t.checked ? f.reactions.add(t.dataset.reaction) : f.reactions.delete(t.dataset.reaction);
      showReactionWarn();
    }
  });
  function showReactionWarn() {
    const box = document.getElementById("reaction-warn");
    const msgs = tol.reactions.filter((r) => r.warn && f.reactions.has(r.id)).map((r) => r.warn);
    box.textContent = msgs.join(" ");
    box.hidden = !msgs.length;
  }
  showReactionWarn();

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = document.getElementById("err");
    err.textContent = "";
    const fail = (msg, el) => {
      err.textContent = msg;
      if (el) {
        const det = el.closest("details");
        if (det) det.open = true;
        el.focus();
      }
    };
    const intOf = (el, lo, hi, name) => {
      if (!el || el.value.trim() === "") return { v: null };
      const v = Number(el.value);
      if (!Number.isInteger(v) || v < lo || v > hi) return { error: `${name}: укажите целое число от ${lo} до ${hi}`, el };
      return { v };
    };
    const $age = document.getElementById("age");
    if (!$age.value) return fail("Выберите возрастную группу", $age);
    if (!$start.value) return fail("Укажите дату начала применения", $start);

    const nums = {};
    const checks = [
      ["cycle_day_at_start", document.getElementById("cstart"), 1, 90, "День цикла на момент начала"],
      ["cycle_day", document.getElementById("cday"), 1, 90, "День текущего цикла"],
    ];
    if (period !== "baseline") {
      if (tol.count) checks.push(["supp_count", document.getElementById("supp"), 0, tol.count.max, tol.count.label]);
      checks.push(["bp_sys", document.getElementById("bps"), 60, 260, "Верхнее давление"]);
      checks.push(["bp_dia", document.getElementById("bpd"), 30, 160, "Нижнее давление"]);
    }
    for (const [key, el, lo, hi, name] of checks) {
      const r = intOf(el, lo, hi, name);
      if (r.error) return fail(r.error, r.el);
      nums[key] = r.v;
    }
    const values = {};
    for (const s of diary.sections) {
      if (f.na.has(s.id) || !C.shownAt(s, period)) continue; // раздел, который в этот срок не задаётся

      for (const it of s.items) {
        if (it.type === "count") {
          const r = intOf(form.querySelector(`[data-count="${it.id}"]`), 0, it.max, it.label);
          if (r.error) return fail(r.error, r.el);
          if (r.v !== null) values[it.id] = r.v;
        } else if (typeof f.values[it.id] === "number") {
          values[it.id] = f.values[it.id];
        }
      }
    }
    const data = { values, na: [...f.na].filter((id) => C.shownAt(diary.sections.find((x) => x.id === id) || {}, period)),
      notes: document.getElementById("notes").value.trim() };
    // вопросы с вариантами (поля записи); пустые ответы не отправляются
    if ((diary.fields || []).length) {
      const groupsById = Object.fromEntries((diary.fieldGroups || []).map((g) => [g.id, g]));
      const choices = {};
      for (const fd of diary.fields) {
        if (!C.shownAt(fd, period) || !C.shownAt(groupsById[fd.group] || {}, period)) continue;
        if (fd.type === "text") {
          const t = (form.querySelector(`[data-chtext="${fd.id}"]`) || {}).value;
          if (t && t.trim()) choices[fd.id] = t.trim();
        } else if (fd.type === "multi") {
          if (f.ch[fd.id] instanceof Set && f.ch[fd.id].size) choices[fd.id] = [...f.ch[fd.id]];
        } else if (f.ch[fd.id]) choices[fd.id] = f.ch[fd.id];
      }
      data.choices = choices;
    }
    if (sex === "female") {
      data.menstrual_status = f.menstrual_status;
      data.cycle_day = f.menstrual_status === "menopause" ? null : nums.cycle_day;
    }
    if (period !== "baseline") {
      if (tol.count) data.supp_count = nums.supp_count;
      if (tol.bloodPressure) { data.bp_sys = nums.bp_sys; data.bp_dia = nums.bp_dia; }
      data.reactions = [...f.reactions];
      data.other_reactions = document.getElementById("other").value.trim();
      data.overall = f.overall;
    }
    const payload = {
      sex,
      period,
      filled_at: filledAt,
      profile: { age_group: $age.value, start_date: $start.value, cycle_day_at_start: sex === "female" ? nums.cycle_day_at_start : null,
        fields: Object.fromEntries((diary.profileFields || []).map((fd) => [fd.id, f.pf[fd.id] instanceof Set ? [...f.pf[fd.id]] : f.pf[fd.id]]).filter(([, v]) => v && v.length !== 0)) },
      data,
    };
    const btn = document.getElementById("save");
    btn.disabled = true;
    try {
      const res = entry ? await api.update(entry.id, payload) : await api.create(payload);
      state.mine = { profiles: res.profiles, entries: res.entries };
      state.ownerData = null;
      toast(entry ? "Исправления сохранены" : "Анкета сохранена");
      location.hash = `#/history/${sex}`;
    } catch (e) {
      fail(e.message);
      btn.disabled = false;
    }
  });
}

// ------------------------------------------------------------------ история
// Ответ на вопрос с вариантами словами: «Да», «Лицо, шея».
const choiceText = (fd, v) => (Array.isArray(v) ? v : [v]).map((x) => (fd.options || []).find((o) => o.id === x)?.label || x).join(", ");
function choiceSummary(diary, d, groupId) {
  const out = [];
  for (const fd of diary.fields || []) {
    if (fd.group !== groupId) continue;
    const v = d.choices && d.choices[fd.id];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    out.push({ fd, text: fd.type === "text" ? v : choiceText(fd, v) });
  }
  return out;
}

function historyHtml(sex, profile, entries, { readOnly, title, ownerDelete }) {
  const schema = state.schema;
  const sorted = C.sortEntries(entries);
  const last = sorted[sorted.length - 1];
  const refDays = readOnly ? (last ? C.daysBetween(profile.start_date, last.filled_at) : null) : C.daysBetween(profile.start_date, todayIso());
  const hasBaseline = sorted.some((e) => e.period === "baseline");
  const items = C.indicators(schema, sex);

  // Карточки показателей: текущее значение, изменение к исходному, мини-график.
  let metrics = "";
  for (const sec of schema.diaries[sex].sections) {
    const cards = items.filter((x) => x.section === sec.id).map((it) => {
      const vals = sorted.filter((e) => C.valueOf(e, it) !== undefined);
      if (!vals.length) return "";
      const p = C.pairFor(sorted, it);
      const lastE = vals[vals.length - 1];
      const maxV = it.type === "scale" ? 10 : Math.max(1, ...vals.map((e) => C.valueOf(e, it)));
      const unit = it.type === "scale" ? "из 10" : esc(it.unit || "");
      const hasPair = p && p.ref && p.cur;
      const trend = hasPair ? icon(p.delta > 0 ? "trending-up" : p.delta < 0 ? "trending-down" : "minus", { size: "small", color: false }) : "";
      const delta = hasPair
        ? `<span class="m-status ${p.status}">${trend}${fmtDelta(p.delta)} · ${STATUS_WORD[p.status]}</span>`
        : `<span class="m-status none">${p && p.ref && !p.cur ? "исходное значение" : "нет исходного значения"}</span>`;
      return `<button type="button" class="metric" data-metric="${it.id}">
        <div class="m-head">${itemIcon(it.id, { size: "small" })}<span class="m-title">${esc(it.label)}</span>
          <span class="m-time">${esc(whenLabel(lastE))}</span>${icon("chevron-right", { size: "small", color: false, cls: "m-chev" })}</div>
        <div class="m-body"><div class="m-cap">${vals.length > 1 ? "Сейчас" : "Исходно"}</div>
          <div class="m-val">${fmtNum(C.valueOf(lastE, it))}<small>${unit}</small></div>
          <div class="m-delta">${delta}</div>
          ${hasPair ? `<div class="m-ref">Исходно: ${fmtNum(p.ref.value)}</div>` : ""}</div>
        ${sparkSvg(vals.map((e) => C.valueOf(e, it)), maxV, hasPair ? p.status : "")}
      </button>`;
    }).join("");
    if (cards) metrics += `${head(sectionIcon(sec.id), sec.title, "h2", "section-title")}<div class="metric-grid">${cards}</div>`;
  }

  const chartItems = items.filter((it) => sorted.some((e) => C.valueOf(e, it) !== undefined));
  const chartOpts = schema.diaries[sex].sections.map((s) => {
    const opts = chartItems.filter((it) => it.section === s.id).map((it) => `<option value="${it.id}">${esc(it.label)}</option>`).join("");
    return opts ? `<optgroup label="${esc(s.title)}">${opts}</optgroup>` : "";
  }).join("");

  const overallRows = sorted.filter((e) => e.data.overall).map((e) =>
    `<li><span>${fmtDate(e.filled_at)} · ${esc(periodOf(e.period).label)}</span>
      <span class="badge ${C.overallGroup(schema, e.data.overall)}">${esc(C.overallLabel(schema, e.data.overall))}</span></li>`).join("");

  const reactLabel = Object.fromEntries(schema.diaries[sex].tolerability.reactions.map((r) => [r.id, r.label]));
  const tolRows = sorted.filter((e) => e.period !== "baseline").map((e) => {
    const d = e.data;
    const list = (d.reactions || []).map((r) => reactLabel[r] || r);
    if ((d.other_reactions || "").trim()) list.push(d.other_reactions.trim());
    const meta = choiceSummary(schema.diaries[sex], d, "use").map(({ fd, text }) => `${fd.short || fd.label}: ${text.toLowerCase()}`);
    if (d.supp_count != null) meta.push(`свечей: ${d.supp_count}`);
    if (d.bp_sys != null || d.bp_dia != null) meta.push(`АД ${d.bp_sys ?? "?"}/${d.bp_dia ?? "?"}`);
    return `<li><div><div>${fmtDate(e.filled_at)} · ${esc(periodOf(e.period).label)}</div>
      ${meta.length ? `<div class="meta">${esc(meta.join(" · "))}</div>` : ""}</div>
      <div>${list.length ? `<span class="badge worse wrap">${esc(list.join(", "))}</span>` : '<span class="badge same">не отмечено</span>'}</div></li>`;
  }).join("");

  const entryRows = [...sorted].reverse().map((e) => {
    const day = C.daysBetween(profile.start_date, e.filled_at);
    return `<li><div><div><b>${esc(periodOf(e.period).label)}</b>${e.deleted_at
      ? ` <span class="badge worse">удалено участником ${fmtDate(String(e.deleted_at).slice(0, 10))}</span>` : ""}</div>
      <div class="meta">${fmtDate(e.filled_at)} · ${e.period === "baseline" || day < 0 ? "до начала применения" : day === 0 ? "день начала" : `${day}-й день применения`}${e.data.menstrual_status ? " · " + esc((state.schema.menstrualStatus.find((m) => m.id === e.data.menstrual_status) || {}).label) : ""}${e.data.cycle_day ? `, ${e.data.cycle_day}-й день цикла` : ""}</div>
      ${e.data.notes ? `<div class="meta">Замечания: ${esc(e.data.notes)}</div>` : ""}</div>
      ${ownerDelete ? `<div class="btns"><button class="btn small danger" data-odel="${e.id}">${icon("trash-2", { color: false })}Удалить</button></div>` : ""}
      ${readOnly ? "" : `<div class="btns"><a class="btn small ghost" href="#/edit/${e.id}">${icon("pencil", { color: false })}Исправить</a>
        <button class="btn small danger" data-del="${e.id}">${icon("trash-2", { color: false })}Удалить</button></div>`}</li>`;
  }).join("");

  return `
    <section class="card">
      <div class="card-head">${head(diaryIcon(sex), title)}${readOnly ? "" : `<a class="btn small" href="#/fill/${sex}">${icon("clipboard-pen-line", { color: false })}Заполнить анкету</a>`}</div>
      <div class="kv">
        <span>Возраст: <b>${esc(ageLabel(profile.age_group))}</b></span>
        <span>Начало применения: <b>${fmtDate(profile.start_date)}</b></span>
        ${profile.cycle_day_at_start ? `<span>День цикла при начале: <b>${profile.cycle_day_at_start}</b></span>` : ""}
        <span>${readOnly ? "Наблюдение" : "Продолжительность"}: <b>${esc(fmtDuration(refDays))}</b></span>
        <span>Анкет: <b>${sorted.length}</b></span>
        ${!readOnly && profile.id > 0 ? `<span>Номер участника: <b>${profile.id}</b></span>` : ""}
      </div>
      ${(() => {
        const pf = schema.diaries[sex].profileFields || [];
        const rows = pf.filter((fd) => profile.profile && profile.profile[fd.id] !== undefined)
          .map((fd) => `<span>${esc(fd.label.replace(/\s*\(.*$/, ""))}: <b>${esc(choiceText(fd, profile.profile[fd.id]))}</b></span>`);
        return rows.length ? `<details class="profile-edit"><summary>Особенности кожи</summary><div class="kv profile-kv">${rows.join("")}</div></details>` : "";
      })()}
    </section>

    ${metrics ? `<div class="legend"><span class="badge better">улучшение</span><span class="badge same">без изменений</span><span class="badge worse">ухудшение</span>
</div>
      ${metrics}` : ""}

    <section class="card" id="dyn-card">
      ${head(icon("chart-no-axes-combined"), "Динамика")}
      ${chartItems.length ? `<div class="field"><select id="chart-item" aria-label="Показатель">${chartOpts}</select></div>
        <div class="chart-box"><canvas id="chart" aria-label="График динамики"></canvas></div>`
        : '<p class="muted">Пока нет заполненных оценок.</p>'}
    </section>

    <section class="card">${head(headingIcon("Общая оценка"), "Общая субъективная оценка")}
      ${overallRows ? `<ul class="list">${overallRows}</ul>` : '<p class="muted">Оценка появится после первой анкеты на фоне применения.</p>'}</section>

    ${(() => {
      const fin = sorted.map((e) => ({ e, rows: choiceSummary(schema.diaries[sex], e.data, "final") })).filter((x) => x.rows.length);
      if (!fin.length) return "";
      const last = fin[fin.length - 1];
      return `<section class="card">${head(headingIcon("Итог месяца"), "Итог месяца")}<ul class="list">${last.rows.map(({ fd, text }) =>
        `<li><span>${esc(fd.label)}</span><span>${esc(fd.type === "text" ? text : text)}</span></li>`).join("")}</ul></section>`;
    })()}

    <section class="card">${head(headingIcon("Нежелательные реакции"), "Нежелательные реакции")}
      ${tolRows ? `<ul class="list">${tolRows}</ul>` : '<p class="muted">Нет анкет на фоне применения.</p>'}</section>

    <section class="card">${head(icon("file-text"), "Все записи")}<ul class="list">${entryRows}</ul></section>`;
}

function mountHistoryChart(sex, profile, entries) {
  const sel = document.getElementById("chart-item");
  if (!sel) return;
  const sorted = C.sortEntries(entries);
  const items = C.indicators(state.schema, sex);
  const draw = () => {
    destroyCharts();
    const it = items.find((x) => x.id === sel.value);
    const pts = sorted.filter((e) => C.valueOf(e, it) !== undefined);
    const maxV = Math.max(...pts.map((e) => C.valueOf(e, it)));
    lineChart(document.getElementById("chart"), {
      points: pts.map((e) => ({
        x: C.daysBetween(profile.start_date, e.filled_at),
        y: C.valueOf(e, it),
        title: `${periodOf(e.period).label} · ${fmtDate(e.filled_at)}`,
        label: `${it.label}: ${C.valueOf(e, it)}`,
      })),
      color: accentColor(sex),
      yMin: 0,
      yMax: it.type === "scale" ? 10 : Math.max(5, maxV + 1),
    });
  };
  sel.addEventListener("change", draw);
  draw();
  document.querySelectorAll("[data-metric]").forEach((b) => b.addEventListener("click", () => {
    sel.value = b.dataset.metric;
    draw();
    document.getElementById("dyn-card").scrollIntoView({ behavior: "smooth", block: "center" });
  }));
}

function renderMyHistory(sexArg) {
  setTabs("history");
  const profiles = state.mine.profiles;
  if (!profiles.length) {
    setTheme(null);
    $app.innerHTML = `<div class="page">${backLink("#/", "Назад")}<h1>Моя история</h1>
      ${state.loadError ? `<div class="note warn">${esc(state.loadError)}</div>` : ""}
      <div class="card empty">История пока пуста.<br><br><a class="btn" href="#/">Заполнить дневник</a>
        ${api.recoveryAvailable ? '<br><br><a href="#/restore">Восстановить историю по коду из памятки</a>' : ""}</div>
      <div class="note">История хранится без регистрации и привязана к этому браузеру. При очистке данных браузера или смене устройства доступ к ней может быть потерян.</div></div>`;
    return;
  }
  const sex = profiles.some((p) => p.sex === sexArg) ? sexArg : profiles[0].sex;
  setTheme(sex);
  const profile = profileOf(sex);
  const entries = entriesOf(sex);
  const seg = profiles.length > 1
    ? `<div class="seg">${profiles.map((p) => `<a href="#/history/${p.sex}" class="${p.sex === sex ? "on" : ""}">${esc(state.schema.diaries[p.sex].title)}</a>`).join("")}</div>`
    : "";
  $app.innerHTML = `<div class="page">${backLink("#/", "Назад")}<h1>Моя история</h1>${seg}
    ${historyHtml(sex, profile, entries, { readOnly: false, title: state.schema.diaries[sex].title })
      .replace("</section>", "</section>" + safetyHtml() + remindersHtml())}
    <div class="note">История привязана к этому браузеру. При очистке данных браузера или смене устройства доступ к ней может быть потерян.</div>
    <div class="actions"><button class="btn danger" id="del-all">${icon("trash-2", { color: false })}Удалить историю этого дневника</button></div>
  </div>`;
  mountHistoryChart(sex, profile, entries);
  mountSafety(toast, memoInfo);
  mountReminders(profile, sex, toast);

  // Обработчик вешается на только что созданный блок страницы, поэтому не накапливается.
  $app.querySelector(".page").addEventListener("click", async (ev) => {
    const del = ev.target.closest("[data-del]");
    const all = ev.target.closest("#del-all");
    if (!del && !all) return;
    try {
      if (del && await askConfirm("Удалить эту анкету из вашей истории? Копия сохранится у исследователя в обезличенном виде.")) {
        const res = await api.remove(Number(del.dataset.del));
        state.mine = { profiles: res.profiles, entries: res.entries };
        toast("Запись удалена");
      } else if (all && await askConfirm("Удалить всю историю этого дневника с этого устройства? Анкеты сохранятся у исследователя в обезличенном виде.")) {
        const res = await api.removeAll(sex);
        state.mine = { profiles: res.profiles, entries: res.entries };
        setExtra(getExtra().filter((x) => x !== sex)); // исследование убрано и с главного экрана
        if (!res.profiles.length) setChosen(null);
        toast("История удалена");
      }
    } catch (e) {
      toast(e.message, true);
    }
    state.ownerData = null;
    destroyCharts();
    // Пользователь мог уйти в другой раздел, пока шёл запрос: тогда не перерисовываем.
    if (location.hash.startsWith("#/history")) renderMyHistory(sex);
  });
}

// ------------------------------------------------------------------ владелец
function renderOwnerActivate() {
  setTabs(null);
  setTheme(null);
  $app.innerHTML = `<div class="page"><section class="card">
    ${head(icon("key-round", { size: "tile" }), "Режим владельца", "h1")}
    ${state.owner
      ? `<p>Режим владельца уже активирован на этом устройстве.</p><a class="btn" href="#/results">Открыть «Все результаты»</a>`
      : `<p class="muted">Введите код активации один раз — после этого устройство будет распознаваться автоматически.</p>
        ${DEMO ? '<div class="note">Демо-версия: код активации — <b>demo</b>.</div>' : ""}
        <form id="act"><div class="field"><label for="code">Код активации</label>
          <input type="password" id="code" autocomplete="off" required></div>
          <p class="error" id="err" role="alert"></p>
          <button class="btn" type="submit">Активировать</button></form>`}
  </section></div>`;
  const form = document.getElementById("act");
  if (!form) return;
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await api.ownerActivate(document.getElementById("code").value);
      state.owner = true;
      toast("Режим владельца активирован");
      location.hash = "#/results";
    } catch (e) {
      document.getElementById("err").textContent = e.message;
    }
  });
}

async function loadOwnerData() {
  try {
    state.ownerData = await api.ownerData(); // доступ проверяется сервером
    return true;
  } catch (e) {
    if (e.status === 403) state.owner = false;
    setTabs(null);
    $app.innerHTML = `<div class="page empty">${esc(e.status === 403 ? "Доступ запрещён." : e.message)}</div>`;
    return false;
  }
}

async function renderResults(pid) {
  setTabs("results");
  setTheme("owner");
  if (!state.owner) {
    $app.innerHTML = '<div class="page empty">Раздел доступен только владельцу.</div>';
    return;
  }
  if (!state.ownerData) {
    $app.innerHTML = '<div class="page empty">Загрузка…</div>';
    if (!(await loadOwnerData()) || !location.hash.startsWith("#/results")) return;
  }
  if (pid) return renderParticipant(pid);
  renderDashboard();
}

function renderParticipant(pid) {
  const data = state.ownerData;
  const p = data.participants.find((x) => x.id === pid);
  const entries = data.entries.filter((e) => e.participant_id === pid);
  if (!p || !entries.length) {
    $app.innerHTML = '<div class="page empty">Участник не найден. <a href="#/results">Назад</a></div>';
    return;
  }
  setTheme(p.sex);
  $app.innerHTML = `<div class="page">${backLink("#/results", "Все результаты")}
    ${historyHtml(p.sex, p, entries, { readOnly: true, ownerDelete: !!api.ownerDeleteEntry, title: `Участник № ${p.id} · ${SEX_SHORT[p.sex] || ""}` })}
    ${ownerToolsHtml(p)}</div>`;
  mountHistoryChart(p.sex, p, entries);
  mountOwnerTools(p);
  mountOwnerDelete(p);
}

// Владелец: окончательное удаление тестовых анкет и участников.
function mountOwnerDelete(p) {
  const afterDelete = async (msg, goList) => {
    toast(msg);
    state.ownerData = null;
    destroyCharts();
    if (!(await loadOwnerData())) return;
    const still = state.ownerData.entries.some((e) => e.participant_id === p.id);
    if (goList || !still) location.hash = "#/results";
    else renderParticipant(p.id);
  };
  $app.querySelector(".page").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-odel]");
    if (!btn) return;
    if (!await askConfirm("Удалить эту анкету окончательно? Она исчезнет из базы, у участника и из статистики. Действие нельзя отменить.")) return;
    try {
      await api.ownerDeleteEntry(Number(btn.dataset.odel));
      await afterDelete("Анкета удалена", false);
    } catch (e) { toast(e.message, true); }
  });
  const all = document.getElementById("own-del-participant");
  if (all) all.addEventListener("click", async () => {
    if (!await askConfirm(`Удалить участника № ${p.id} и все его анкеты окончательно? Действие нельзя отменить.`)) return;
    try {
      await api.ownerDeleteParticipant(p.id);
      await afterDelete("Участник удалён", true);
    } catch (e) { toast(e.message, true); }
  });
}

// Инструменты владельца для участника, потерявшего доступ к истории.
function ownerToolsHtml(p) {
  if (!api.recoveryAvailable) return "";
  const others = state.ownerData.participants.filter((x) => x.sex === p.sex && x.id !== p.id &&
    state.ownerData.entries.some((e) => e.participant_id === x.id));
  return `<section class="card">${head(icon("key-round"), "Если участник потерял доступ к истории")}
    <div class="field"><span class="label">Ссылка восстановления</span>
      <p class="hint">Отправьте участнику: открыв её на своём телефоне, он вернёт историю. Ссылка одноразовая и действует 14 дней. Если участник уже начал заново под новым номером, записи объединятся.</p>
      <div class="actions"><button class="btn small" id="own-link">${icon("link", { color: false })}Создать ссылку</button></div>
      <div id="own-link-out"></div></div>
    <div class="field"><span class="label">Объединить с другим участником</span>
      <p class="hint">Если это один и тот же человек под двумя номерами. Анкеты перенесутся в запись с меньшим номером, доступ останется у телефона, с которого заполняли последним.</p>
      ${others.length ? `<div class="bp"><select id="own-merge-with">${others.map((x) => {
        const n = state.ownerData.entries.filter((e) => e.participant_id === x.id).length;
        return `<option value="${x.id}">№ ${x.id} · ${esc(ageLabel(x.age_group))} · начало ${fmtDate(x.start_date)} · ${n} анк.</option>`;
      }).join("")}</select>
      <button class="btn small" id="own-merge">${icon("users", { color: false })}Объединить</button></div>` : '<p class="muted">Нет других участников с таким дневником.</p>'}</div>
    ${api.ownerDeleteParticipant ? `<div class="field"><span class="label">Тестовые данные</span>
      <div class="actions"><button class="btn small danger" id="own-del-participant">${icon("trash-2", { color: false })}Удалить участника и все анкеты</button></div></div>` : ""}
    <p class="error" id="own-err" role="alert"></p></section>`;
}

function mountOwnerTools(p) {
  const btn = document.getElementById("own-link");
  if (!btn) return;
  const err = document.getElementById("own-err");
  btn.addEventListener("click", async () => {
    err.textContent = "";
    try {
      const tok = await api.ownerRestoreLink(p.id);
      const link = `${location.href.split("#")[0]}#/r/${tok}`;
      document.getElementById("own-link-out").innerHTML = `<input type="text" readonly value="${esc(link)}" id="own-link-val" aria-label="Ссылка восстановления">
        <div class="actions"><button class="btn small ghost" id="own-link-copy">Скопировать</button></div>`;
      document.getElementById("own-link-copy").addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(link); toast("Ссылка скопирована"); } catch { document.getElementById("own-link-val").select(); }
      });
    } catch (e) { err.textContent = e.message; }
  });
  const merge = document.getElementById("own-merge");
  if (merge) merge.addEventListener("click", async () => {
    const other = Number(document.getElementById("own-merge-with").value);
    if (!await askConfirm(`Объединить участников № ${p.id} и № ${other}? Действие нельзя отменить.`, "Объединить")) return;
    err.textContent = "";
    try {
      const r = await api.ownerMerge(p.id, other);
      toast("Записи объединены");
      state.ownerData = null;
      destroyCharts();
      if (await loadOwnerData()) location.hash = `#/results/p/${r.kept}`;
    } catch (e) { err.textContent = e.message; }
  });
}

function renderDashboard() {
  const schema = state.schema;
  const fl = state.filters;
  const st = C.ownerStats(schema, state.ownerData, fl);
  const opt = (v, label, cur) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`;
  const sexOpts = [["all", "Все"], ["female", "Женщины — суппозитории"], ["male", "Мужчины"], ["solaris", "Крем SOLARIS"]].map(([v, l]) => opt(v, l, fl.sex)).join("");
  const ageOpts = opt("all", "Все", fl.age) + schema.ageGroups.map((a) => opt(a.id, a.label, fl.age)).join("");
  const perOpts = opt("any", "Любая (последняя анкета)", fl.period) + schema.periods.filter((p) => p.day).map((p) => opt(p.id, p.label, fl.period)).join("");
  const diaries = C.diaryIds(schema);
  const maxAge = Math.max(1, ...st.ages.map((a) => a.n));

  const ageBars = st.ages.map((a) => `<div class="bar-row"><span>${esc(a.label)}</span>
    <div class="bar"><i data-w="${(a.n / maxAge) * 100}"></i></div><span class="num">${a.n}</span></div>`).join("");

  const ov = st.overall;
  const overallBlock = ov.rated
    ? `<div class="stack"><i class="better" data-w="${ov.groups.better}"></i><i class="same" data-w="${ov.groups.same}"></i><i class="worse" data-w="${ov.groups.worse}"></i></div>
       <div class="legend"><span class="badge better">улучшение ${ov.groups.better}%</span><span class="badge same">без изменений ${ov.groups.same}%</span><span class="badge worse">ухудшение ${ov.groups.worse}%</span><span>оценили: ${ov.rated}</span></div>
       <div class="bars">${ov.cats.map((c) => `<div class="bar-row"><span>${esc(c.label)}</span><div class="bar"><i class="${c.group}" data-w="${c.pct}"></i></div><span class="num">${c.pct}%</span></div>`).join("")}</div>`
    : '<p class="muted">Нет оценок.</p>';

  const indTables = diaries.filter((s) => st.indicators[s]).map((sex) => {
    let rows = "";
    let lastSec = null;
    for (const r of st.indicators[sex]) {
      if (r.item.section !== lastSec) {
        lastSec = r.item.section;
        rows += `<tr class="sec"><td colspan="5">${esc(r.item.sectionTitle)}</td></tr>`;
      }
      rows += `<tr><td>${esc(r.item.label)}</td><td class="num">${r.n}</td>
        <td class="num">${r.n ? `${fmtNum(r.ref)} → ${fmtNum(r.cur)}` : "—"}</td>
        <td class="num">${r.n ? `<span class="badge ${r.status}">${fmtDelta(r.delta)}</span>` : "—"}</td>
        <td class="num">${r.n ? `<span class="small"><span class="badge better">${r.better}%</span> <span class="badge same">${r.same}%</span> <span class="badge worse">${r.worse}%</span></span>` : "—"}</td></tr>`;
    }
    return `<section class="card">${head(diaryIcon(sex), schema.diaries[sex].title + ": исходные и текущие показатели")}
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Показатель</th><th class="num">n</th><th class="num">Исходно → сейчас</th><th class="num">Изменение</th><th class="num">Участники</th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
  }).join("");

  const dynOpts = diaries.filter((s) => st.indicators[s]).map((sex) =>
    schema.diaries[sex].sections.map((s) => `<optgroup label="${esc(schema.diaries[sex].title)} — ${esc(s.title)}">${
      s.items.map((it) => `<option value="${it.id}">${esc(it.label)}</option>`).join("")}</optgroup>`).join("")).join("");

  const reactBlocks = diaries.filter((s) => st.reactions[s]).map((sex) => {
    const rb = st.reactions[sex];
    return `<h3 class="hd-heading">${diaryIcon(sex, { size: "small" })}<span>${esc(schema.diaries[sex].title)}</span> <span class="muted small">(участников с анкетами на фоне применения: ${rb.base})</span></h3>
      <div class="bars">${rb.list.map((r) => `<div class="bar-row"><span class="bar-label">${reactionIcon(r.id, { size: "small" })}<span>${esc(r.label)}</span></span><div class="bar"><i class="worse" data-w="${r.pct}"></i></div><span class="num">${r.pct}%</span></div>`).join("")}</div>`;
  }).join('<div class="field"></div>');

  const people = st.participants.map((p) => {
    const last = p.entries[p.entries.length - 1];
    const days = C.daysBetween(p.start_date, last.filled_at);
    const nDel = p.entries.filter((e) => e.deleted_at).length;
    return `<li><div><b>Участник № ${p.id}</b> <span class="meta">· ${SEX_SHORT[p.sex] || ""} · ${esc(ageLabel(p.age_group))}</span>
      ${p.deleted_at ? '<span class="badge worse">удалил историю</span>' : nDel ? `<span class="badge same">удалено анкет: ${nDel}</span>` : ""}
      <div class="meta">${p.entries.length} ${plural(p.entries.length, "анкета", "анкеты", "анкет")} · последняя: ${esc(periodOf(last.period).label)}, ${fmtDuration(days).replace(/ \(.*\)$/, "")}</div></div>
      <a class="btn small ghost" href="#/results/p/${p.id}">История${icon("chevron-right", { color: false })}</a></li>`;
  }).join("");

  $app.innerHTML = `<div class="page">
    <div class="card-head">${head(icon("chart-pie", { size: "tile" }), "Все результаты", "h1")}<button class="btn small ghost" id="reload">${icon("refresh-cw", { color: false })}Обновить</button></div>
    <div class="stats">
      <div class="stat">${icon("users", { size: "small", cls: "ic-cyan" })}<div class="n">${st.total}</div><div class="l">участников</div></div>
      <div class="stat">${diaryIcon("female", { size: "small" })}<div class="n">${st.byDiary.female}</div><div class="l">женщин</div></div>
      <div class="stat">${diaryIcon("male", { size: "small" })}<div class="n">${st.byDiary.male}</div><div class="l">мужчин</div></div>
      ${diaries.includes("solaris") ? `<div class="stat">${diaryIcon("solaris", { size: "small" })}<div class="n">${st.byDiary.solaris}</div><div class="l">крем SOLARIS</div></div>` : ""}
      <div class="stat">${icon("file-text", { size: "small" })}<div class="n">${st.entriesCount}</div><div class="l">заполненных дневников${st.deletedCount ? `, из них удалено участниками: ${st.deletedCount}` : ""}</div></div>
    </div>
    <section class="card">
      <details class="filters-box" ${state.filtersOpen ? "open" : ""}><summary><h2 class="hd-heading">${icon("sliders-horizontal")}<span>Фильтры и экспорт</span>${icon("chevron-right", { color: false, cls: "sum-chev" })}</h2></summary>
      <div class="filters">
        <div><label for="fsex">Дневник</label><select id="fsex">${sexOpts}</select></div>
        <div><label for="fage">Возраст</label><select id="fage">${ageOpts}</select></div>
        <div><label for="fper">Продолжительность применения</label><select id="fper">${perOpts}</select></div>
        <div><label for="fdel">Удалённые участниками анкеты</label><select id="fdel">
          ${opt("exclude", "Не учитывать", fl.deleted)}${opt("include", "Учитывать", fl.deleted)}</select></div>
      </div>
      <div class="actions"><button class="btn small ghost" id="csv">${icon("file-down", { color: false })}Экспорт CSV</button><button class="btn small ghost" id="xlsx">${icon("file-down", { color: false })}Экспорт Excel</button>
        <span class="muted small">Экспортируются данные с учётом фильтров.</span></div>
      </details>
    </section>
    ${st.total ? `
    <section class="card">${head(icon("users"), "Возрастные группы")}<div class="bars">${ageBars}</div></section>
    <section class="card">${head(headingIcon("Общая оценка"), "Общая оценка")}<p class="hint">${fl.period === "any" ? "Последняя" : "На выбранном сроке"} оценка каждого участника.</p>${overallBlock}</section>
    ${indTables}
    <section class="card">${head(icon("chart-no-axes-combined"), "Динамика симптомов")}
      <div class="row2"><div class="field"><select id="dyn-item" aria-label="Показатель">${dynOpts}</select></div>
        <div class="field"><select id="dyn-range" aria-label="Период графика">
          <option value="14" ${state.dynRange === "14" ? "selected" : ""}>Первые 14 дней (ежедневно)</option>
          <option value="all" ${state.dynRange === "all" ? "selected" : ""}>Весь срок</option></select></div></div>
      <div class="chart-box"><canvas id="dyn-chart"></canvas></div></section>
    <section class="card">${head(headingIcon("Нежелательные реакции"), "Частота нежелательных реакций")}${reactBlocks}</section>
    <section class="card"><details class="people"><summary><h2 class="hd-heading">${icon("users")}<span>Индивидуальные истории (${st.total})</span>${icon("chevron-right", { color: false, cls: "sum-chev" })}</h2></summary>
      <p class="hint">Обезличено: показан только порядковый номер участника.</p><ul class="list">${people}</ul></details></section>`
    : '<div class="card empty">Нет данных для выбранных фильтров.</div>'}
    <div class="actions"><button class="btn small danger" id="owner-off">${icon("x", { color: false })}Отключить режим владельца на этом устройстве</button></div>
  </div>`;
  applyBarWidths($app);

  const fbox = $app.querySelector(".filters-box");
  if (fbox) fbox.addEventListener("toggle", () => { state.filtersOpen = fbox.open; });
  const onFilter = () => {
    state.filters = { sex: document.getElementById("fsex").value, age: document.getElementById("fage").value,
      period: document.getElementById("fper").value, deleted: document.getElementById("fdel").value };
    destroyCharts();
    renderDashboard();
  };
  ["fsex", "fage", "fper", "fdel"].forEach((id) => document.getElementById(id).addEventListener("change", onFilter));
  document.getElementById("reload").onclick = async () => {
    destroyCharts();
    if ((await loadOwnerData()) && location.hash.startsWith("#/results")) renderDashboard();
  };
  const stamp = todayIso();
  document.getElementById("csv").onclick = () => downloadCsv(buildRows(schema, st.participants), `dnevnik-issledovaniya-${stamp}.csv`);
  document.getElementById("xlsx").onclick = () => downloadXlsx(buildRows(schema, st.participants), `dnevnik-issledovaniya-${stamp}.xlsx`);
  document.getElementById("owner-off").onclick = async () => {
    if (!await askConfirm("Отключить режим владельца на этом устройстве? Для повторного входа понадобится код активации.", "Отключить")) return;
    try { await api.ownerLogout(); } catch { /* токен уже недействителен */ }
    state.owner = false;
    state.ownerData = null;
    location.hash = "#/";
  };

  const sel = document.getElementById("dyn-item");
  if (!sel) return;
  if (state.dynItem && sel.querySelector(`option[value="${state.dynItem}"]`)) sel.value = state.dynItem;
  const allItems = C.diaryIds(schema).flatMap((sx) => C.indicators(schema, sx));
  const draw = () => {
    destroyCharts();
    state.dynItem = sel.value;
    const it = allItems.find((x) => x.id === sel.value);
    const pts = st.dynamics[it.id] || [];
    state.dynRange = document.getElementById("dyn-range").value;
    const shown = pts.filter((p) => p.delta !== null && (state.dynRange === "all" || periodOf(p.period).day <= 14));
    const ext = Math.max(1, ...shown.map((p) => Math.ceil(Math.abs(p.delta))));
    lineChart(document.getElementById("dyn-chart"), {
      points: shown.map((p) => ({
        x: periodOf(p.period).day,
        y: Math.round(p.delta * 100) / 100,
        title: periodOf(p.period).label,
        label: `Среднее изменение: ${fmtDelta(p.delta)} (участников: ${p.n})`,
      })),
      color: accentColor(it.sex),
      yMin: -ext, yMax: ext, zeroLine: true,
    });
  };
  sel.addEventListener("change", draw);
  document.getElementById("dyn-range").addEventListener("change", draw);
  draw();
}

// ------------------------------------------------------------------ запуск
async function init(retry = false) {
  if (DEMO) document.getElementById("demo-banner").hidden = false;
  clientId(); // создаём технический идентификатор (код восстановления) при первом посещении
  requestPersistentStorage();
  if (!state.schema) {
    try {
      const res = await fetch("schema.json", { cache: "no-cache" });
      state.schema = await res.json();
    } catch {
      $app.innerHTML = '<div class="page empty">Не удалось загрузить приложение. Обновите страницу.</div>';
      return;
    }
  }
  try {
    await upgradeClientId(state); // старый формат идентификатора → код восстановления
    state.mine = await api.me();
    state.loadError = null;
  } catch (e) {
    state.loadError = "Не удалось загрузить историю: " + e.message;
  }
  state.owner = await api.ownerCheck();
  if (!retry) window.addEventListener("hashchange", route);
  route();
}

init();
