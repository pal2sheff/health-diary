// Напоминания участникам: push-уведомления (рабочая версия на Supabase) и файл календаря (везде).
import { api, todayIso } from "./storage.js";
import { daysBetween } from "./calc.js";
import { icon } from "./icon-map.js";
const I = (name) => icon(name, { color: false });

const KEY_HOUR = "hd.reminderHour";
const pushSupported = () =>
  !!api.pushAvailable && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function savedHour() {
  try { const h = Number(localStorage.getItem(KEY_HOUR)); return Number.isInteger(h) && h >= 0 && h <= 23 && localStorage.getItem(KEY_HOUR) !== null ? h : 20; } catch { return 20; }
}
function saveHour(h) { try { localStorage.setItem(KEY_HOUR, String(h)); } catch { /* ignore */ } }

function b64ToBytes(s) {
  const b = atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function enablePush(hour) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error("Уведомления запрещены. Разрешите их для этого сайта в настройках браузера и повторите.");
  }
  const reg = await navigator.serviceWorker.register("sw.js");
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const key = await api.pushKey();
    if (!key) throw new Error("Напоминания ещё не настроены на сервере.");
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    } catch {
      throw new Error("Этот браузер не смог подписаться на уведомления (например, в приватном режиме). Добавьте напоминания в календарь.");
    }
  }
  const j = sub.toJSON();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  await api.pushSubscribe({ endpoint: j.endpoint, keys: j.keys }, hour, tz);
}

async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  try { await api.pushUnsubscribe(sub.endpoint); } finally { await sub.unsubscribe(); }
}

// Сроки анкет: 0–14 день ежедневно, затем раз в неделю до 12 недель (у крема — до 5 недель).
export const LAST_WEEK = { solaris: 5 };
export function reminderDays(sex) {
  const days = [];
  for (let d = 0; d <= 14; d++) days.push(d);
  for (let w = 3; w <= (LAST_WEEK[sex] || 12); w++) days.push(w * 7);
  return days;
}

export function buildIcs(startIso, hour, sex) {
  const pad = (n) => String(n).padStart(2, "0");
  const start = new Date(startIso + "T00:00:00");
  const today = todayIso();
  const url = new URL(`#/fill/${sex}`, location.href).href;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Health diary//RU", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  let n = 0;
  for (const d of reminderDays(sex)) {
    const dt = new Date(start);
    dt.setDate(dt.getDate() + d);
    const ymd = `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`;
    if (`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}` < today) continue; // прошедшие дни не нужны
    const when = d === 0 ? "исходная анкета" : d <= 14 ? `${d}-й день` : `${d / 7}-я неделя`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:hd-${startIso}-${sex}-${d}-${Math.random().toString(36).slice(2)}@health-diary`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${ymd}T${pad(hour)}0000`,
      `DTEND:${ymd}T${pad(hour)}1000`,
      `SUMMARY:Дневник исследования (${when})`,
      "DESCRIPTION:Отметьте самочувствие за сегодня.",
      `URL:${url}`,
      "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Дневник исследования", "TRIGGER:PT0M", "END:VALARM",
      "END:VEVENT",
    );
    n++;
  }
  lines.push("END:VCALENDAR");
  return { text: lines.join("\r\n") + "\r\n", count: n };
}

function downloadIcs(startIso, hour, sex) {
  const { text, count } = buildIcs(startIso, hour, sex);
  if (!count) throw new Error("Все сроки анкет уже прошли.");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  a.download = "dnevnik-issledovaniya-napominaniya.ics";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  return count;
}

const hourOptions = (sel) => Array.from({ length: 16 }, (_, i) => i + 7)
  .map((h) => `<option value="${h}" ${h === sel ? "selected" : ""}>${String(h).padStart(2, "0")}:00</option>`).join("");

// Однократная настройка: после включения уведомлений или добавления в календарь блок уходит с главной.
// Отметка хранится отдельно для каждого дневника участника: после удаления истории и нового начала
// (новый номер участника) или при выборе другого дневника блок снова появится.
const doneKey = (profile) => `hd.remindersDone.${profile && profile.id}`;
export const remindersDone = (profile) => { try { return localStorage.getItem(doneKey(profile)) === "1"; } catch { return false; } };
const markDone = (profile) => { try { localStorage.setItem(doneKey(profile), "1"); localStorage.removeItem("hd.remindersDone"); } catch { /* ignore */ } };

export function remindersHtml() {
  return `<section class="card" id="reminders"><h2 class="hd-heading">${icon("bell")}<span>Напоминания</span></h2>
    <div class="field"><label for="rem-hour">Время напоминания</label>
      <select id="rem-hour">${hourOptions(savedHour())}</select></div>
    <div id="rem-push"></div>
    <div class="actions"><button class="btn ghost" id="rem-ics">${I("calendar-plus")}Добавить в календарь телефона</button></div>
    <p class="error" id="rem-err" role="alert"></p>
  </section>`;
}

export async function mountReminders(profile, sex, toast, opts = {}) {
  const finish = () => { markDone(profile); if (opts.onDone) opts.onDone(); };
  const root = document.getElementById("reminders");
  if (!root) return;
  const $hour = root.querySelector("#rem-hour");
  const $push = root.querySelector("#rem-push");
  const $err = root.querySelector("#rem-err");
  const fail = (e) => { $err.textContent = e.message || String(e); };

  root.querySelector("#rem-ics").addEventListener("click", () => {
    $err.textContent = "";
    try {
      saveHour(Number($hour.value));
      const n = downloadIcs(profile.start_date, Number($hour.value), sex);
      toast(`Файл календаря: ${n} напоминаний. Откройте его, чтобы добавить в календарь.`);
      finish();
    } catch (e) { fail(e); }
  });

  if (!pushSupported()) {
    $push.innerHTML = isIos() && !isStandalone() && api.pushAvailable
      ? `<div class="note">На iPhone уведомления работают, если добавить дневник на экран «Домой»: кнопка «Поделиться» → «На экран „Домой“». Затем откройте дневник с иконки и включите напоминания здесь. Или добавьте напоминания в календарь.</div>`
      : `<div class="note">Уведомления в этом браузере недоступны — добавьте напоминания в календарь.</div>`;
    return;
  }

  const render = async () => {
    let status = { subscribed: false };
    try {
      const sub = await currentSubscription();
      if (sub) status = await api.pushStatus(sub.endpoint);
    } catch { /* нет связи — покажем кнопку включения */ }
    if (status.subscribed && opts.home) { finish(); return; } // уже настроено — на главной не показываем
    if (status.subscribed && Number.isInteger(status.hour)) $hour.value = String(status.hour);
    $push.innerHTML = status.subscribed
      ? `<p class="badge better">Уведомления включены, ${String(status.hour).padStart(2, "0")}:00</p>
         <div class="actions"><button class="btn small" id="rem-on">${I("circle-check")}Сохранить время</button>
         <button class="btn small danger" id="rem-off">${I("x")}Отключить уведомления</button></div>`
      : `<div class="actions"><button class="btn" id="rem-on">${I("bell")}Включить уведомления</button></div>`;
    $push.querySelector("#rem-on").addEventListener("click", async (ev) => {
      $err.textContent = "";
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        saveHour(Number($hour.value));
        await enablePush(Number($hour.value));
        toast("Напоминания включены");
        markDone(profile);
        if (opts.home) { finish(); return; }
        await render();
      } catch (e) { fail(e); btn.disabled = false; }
    });
    const off = $push.querySelector("#rem-off");
    if (off) off.addEventListener("click", async () => {
      $err.textContent = "";
      try { await disablePush(); toast("Уведомления отключены"); await render(); } catch (e) { fail(e); }
    });
  };
  await render();
}
