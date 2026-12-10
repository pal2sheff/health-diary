// Защита истории от потери: личная ссылка и код восстановления, установка на экран «Домой»,
// восстановление по коду и по одноразовой ссылке владельца.
import { api, clientId, setClientId, isCode, normalizeCode } from "./storage.js";
import { icon } from "./icon-map.js";
const I = (name) => icon(name, { color: false });

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const baseUrl = () => location.href.split("#")[0];
function anket(n) {
  const a = n % 100, b = n % 10;
  return `${n} ${a > 10 && a < 20 ? "анкет" : b === 1 ? "анкета" : b > 1 && b < 5 ? "анкеты" : "анкет"}`;
}
export const personalLink = () => `${baseUrl()}#/restore/${clientId()}`;

// --------------------------------------------------- установка на экран «Домой»
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });
export const canPromptInstall = () => !!installPrompt;
// Системное окно установки (Android, Chrome, Edge). Возвращает false, если браузер его не предлагает.
export async function promptInstall() {
  if (!installPrompt) return false;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  return true;
}
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

// Кнопка установки — только там, где браузер сам предлагает установку (Android, Chrome).
function installHtml() {
  if (isStandalone() || !installPrompt) return "";
  return `<div class="actions"><button class="btn small ghost" id="install">${I("smartphone")}<span class="btn-text">Установить на экран «Домой»</span></button></div>`;
}

// --------------------------------------------------- блок в «Моей истории»
export function safetyHtml() {
  if (!api.recoveryAvailable) return "";
  return `<section class="card" id="safety"><h2 class="hd-heading">${icon("key-round")}<span>Не потеряйте историю</span></h2>
    <p class="muted">Личная ссылка и PDF с QR-кодом для восстановления (сохраните)</p>
    <div class="actions"><button class="btn small" id="safe-copy">${I("copy")}<span class="btn-text">Скопировать ссылку</span></button>
      ${navigator.share ? `<button class="btn small ghost" id="safe-share">${I("link")}<span class="btn-text">Отправить себе</span></button>` : ""}
      <button class="btn small" id="safe-memo">${I("file-text")}<span class="btn-text">Скачать памятку (PDF)</span></button></div>
    ${installHtml()}
  </section>`;
}

// Скачать памятку (используется в «Моей истории» и на главной).
export async function makeMemo(btn, memoInfo, toast) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  const label = btn.querySelector(".s, .btn-text") || btn;
  const before = label.textContent;
  label.textContent = "Готовим памятку…";
  try {
    const { codes } = await api.recoveryNew();
    const { downloadMemo } = await import("./memo.js");
    await downloadMemo({ site: baseUrl(), link: personalLink(), codes, ...memoInfo() });
    toast("Памятка сохранена. Прежние неиспользованные коды больше не действуют.");
  } catch (e) {
    toast(e.message || "Не удалось создать памятку", true);
  } finally {
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    label.textContent = before;
  }
}

export function mountSafety(toast, memoInfo) {
  const root = document.getElementById("safety");
  if (!root) return;
  root.querySelector("#safe-memo").addEventListener("click", (ev) => makeMemo(ev.currentTarget, memoInfo, toast));
  const copy = async () => {
    try { await navigator.clipboard.writeText(personalLink()); toast("Ссылка скопирована"); } catch {
      // запасной способ для браузеров без доступа к буферу обмена
      const ta = document.createElement("textarea");
      ta.value = personalLink();
      ta.setAttribute("readonly", "");
      ta.className = "offscreen";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
      toast(ok ? "Ссылка скопирована" : "Не удалось скопировать. Скачайте памятку (PDF) — в ней есть ссылка и QR-код.", !ok);
    }
  };
  root.querySelector("#safe-copy").addEventListener("click", copy);
  const share = root.querySelector("#safe-share");
  if (share) share.addEventListener("click", () => navigator.share({ title: "Дневник исследования — моя ссылка", url: personalLink() }).catch(() => {}));
  const inst = root.querySelector("#install");
  if (inst) inst.addEventListener("click", async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    inst.closest(".actions").remove();
  });
}

// --------------------------------------------------- экраны восстановления
const describe = (st, titles) => (st.profiles || []).map((p) => {
  const n = (st.entries || []).filter((e) => e.sex === p.sex).length;
  return `${titles[p.sex]}: ${anket(n)}`;
}).join("; ");

// #/restore — ввод кода, #/restore/КОД — личная ссылка
export async function renderRestoreByCode($app, codeArg, ctx) {
  if (!api.recoveryAvailable) {
    $app.innerHTML = '<div class="page empty">В демо-версии восстановление недоступно: данные хранятся только в этом браузере.</div>';
    return;
  }
  const show = (inner) => { $app.innerHTML = `<div class="page"><section class="card"><h1 class="hd-heading">${icon("key-round", { size: "tile" })}<span>Восстановление истории</span></h1>${inner}</section></div>`; };
  const code = normalizeCode(codeArg);
  const oneTime = normalizeOneTime(codeArg);
  if (oneTime) return restoreByOneTime($app, oneTime, ctx, show);
  if (!code) {
    show(`<p class="muted">Введите один из кодов восстановления из памятки или откройте сохранённую личную ссылку.</p>
      <form id="rf"><div class="field"><label for="rcode">Код восстановления</label>
      <input type="text" id="rcode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"></div>
      <p class="error" id="rerr" role="alert"></p><button class="btn" type="submit">Найти историю</button></form>`);
    document.getElementById("rf").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const v = document.getElementById("rcode").value;
      const one = normalizeOneTime(v);
      if (one) { restoreByOneTime($app, one, ctx, show); return; }
      const c = normalizeCode(v);
      if (!c) { document.getElementById("rerr").textContent = "Проверьте код: он указан в памятке, например 5195-AE29-D9A8-9451-70CF"; return; }
      location.replace(`#/restore/${c}`);
    });
    return;
  }
  if (code === clientId()) {
    show('<p>Эта история уже открыта на этом устройстве.</p><a class="btn" href="#/history">Моя история</a>');
    history.replaceState(null, "", "#/history");
    return;
  }
  show('<p class="muted">Поиск истории…</p>');
  let found;
  try { found = await ctx.api.meFor(code); } catch (e) { show(`<p class="error">${esc(e.message)}</p>`); return; }
  if (!found.entries.length) {
    show('<p>По этому коду история не найдена. Проверьте код.</p><a class="btn ghost" href="#/restore">Ввести другой код</a>');
    return;
  }
  const mine = ctx.state.mine;
  const warn = mine.entries.length
    ? `<div class="note warn">На этом устройстве уже есть другая история (${anket(mine.entries.length)}). После восстановления она останется доступна только по своему коду: <b class="code-inline">${esc(clientId())}</b> — сохраните его.</div>`
    : "";
  show(`<p>Найдена история — ${esc(describe(found, ctx.titles))}.</p>${warn}
    <div class="actions"><button class="btn" id="rgo">Восстановить на этом устройстве</button><a class="btn ghost" href="#/">Отмена</a></div>`);
  document.getElementById("rgo").addEventListener("click", () => {
    setClientId(code);
    ctx.state.mine = { profiles: found.profiles, entries: found.entries };
    ctx.toast("История восстановлена");
    location.replace("#/history"); // код не остаётся в адресной строке
  });
}

// Одноразовый код из памятки: 20 знаков (0–9, A–F) в пяти группах.
function normalizeOneTime(s) {
  const c = String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  return /^[0-9A-F]{20}$/.test(c) ? c.match(/.{4}/g).join("-") : "";
}

async function restoreByOneTime($app, code, ctx, show) {
  show('<p class="muted">Проверка кода…</p>');
  let info;
  try { info = await api.recoveryInfo(code); } catch (e) { show(`<p class="error">${esc(e.message)}</p>`); return; }
  if (!info.valid) {
    show('<p>Код недействителен или уже использован. Попробуйте другой код из памятки.</p><a class="btn ghost" href="#/restore">Ввести другой код</a>');
    return;
  }
  const what = info.profiles.map((p) => `${ctx.titles[p.sex]}: ${anket(p.entries)}`).join("; ");
  show(`<p>Найдена история — ${esc(what)}. Она будет перенесена на это устройство, код после этого перестанет действовать.</p>
    <div class="actions"><button class="btn" id="rgo">Восстановить</button><a class="btn ghost" href="#/">Отмена</a></div><p class="error" id="rerr"></p>`);
  document.getElementById("rgo").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      const st = await api.recoveryClaim(code);
      ctx.state.mine = { profiles: st.profiles, entries: st.entries };
      ctx.toast("История восстановлена. Скачайте новую памятку.");
      location.replace("#/history");
    } catch (e) { document.getElementById("rerr").textContent = e.message; ev.target.disabled = false; }
  });
}

// #/r/ТОКЕН — одноразовая ссылка от владельца
export async function renderRestoreByLink($app, token, ctx) {
  const show = (inner) => { $app.innerHTML = `<div class="page"><section class="card"><h1 class="hd-heading">${icon("key-round", { size: "tile" })}<span>Восстановление истории</span></h1>${inner}</section></div>`; };
  if (!api.recoveryAvailable || !token) { show("<p>Ссылка недействительна.</p>"); return; }
  show('<p class="muted">Проверка ссылки…</p>');
  let info;
  try { info = await api.restoreInfo(token); } catch (e) { show(`<p class="error">${esc(e.message)}</p>`); return; }
  if (!info.valid) { show('<p>Ссылка недействительна, устарела или уже использована. Попросите новую.</p><a class="btn ghost" href="#/">На главную</a>'); return; }
  show(`<p>${esc(ctx.titles[info.sex])}: ${anket(info.entries)}. История будет перенесена на это устройство.
    Если вы уже начали дневник заново на этом устройстве, записи объединятся.</p>
    <div class="actions"><button class="btn" id="rgo">Восстановить</button><a class="btn ghost" href="#/">Отмена</a></div><p class="error" id="rerr"></p>`);
  document.getElementById("rgo").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      const st = await api.restoreClaim(token);
      ctx.state.mine = { profiles: st.profiles, entries: st.entries };
      ctx.toast("История восстановлена");
      location.replace(`#/history/${st.restored_sex}`);
    } catch (e) { document.getElementById("rerr").textContent = e.message; ev.target.disabled = false; }
  });
}

// Переход со старого формата идентификатора на код восстановления (один раз).
export async function upgradeClientId(state) {
  if (!api.recoveryAvailable || isCode(clientId())) return;
  const { newCode } = await import("./storage.js");
  const next = newCode();
  try {
    const st = await api.rekey(next);
    setClientId(next);
    state.mine = { profiles: st.profiles, entries: st.entries };
  } catch { /* попробуем при следующем открытии */ }
}
