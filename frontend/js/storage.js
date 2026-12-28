// Хранилище: собственный сервер FastAPI ("server"), Supabase ("supabase")
// или localStorage браузера (демо-версия, "demo").
const CFG = window.APP_CONFIG || { mode: "server", apiBase: "" };
export const DEMO = CFG.mode === "demo";

const KEY_CLIENT = "hd.clientId";
const KEY_OWNER = "hd.ownerToken";
const KEY_LOCAL = "hd.localData";

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}
function safeDel(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

// Технический идентификатор браузера — он же код восстановления истории.
// Создаётся автоматически при первом посещении: 16 случайных символов (80 бит),
// без букв, которые легко спутать (0/O, 1/I).
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const c = Array.from(b, (x) => CODE_ALPHABET[x % 32]).join("");
  return c.match(/.{4}/g).join("-");
}
export const isCode = (s) => /^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$/.test(s || "");
export function normalizeCode(s) {
  const c = String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  return c.length === 16 ? c.match(/.{4}/g).join("-") : "";
}

let memoryClientId = null;
export function clientId() {
  let id = safeGet(KEY_CLIENT) || memoryClientId;
  if (!id) {
    id = newCode();
    if (!safeSet(KEY_CLIENT, id)) memoryClientId = id;
  }
  return id;
}
export function setClientId(id) {
  memoryClientId = id;
  safeSet(KEY_CLIENT, id);
}

// Просим браузер не удалять данные сайта автоматически (при нехватке места и т. п.).
export function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* не поддерживается */ }
}
export const storageAvailable = () => safeSet("hd.test", "1");

export const ownerToken = () => safeGet(KEY_OWNER);

async function request(method, path, body, extraHeaders = {}) {
  const headers = { "X-Client-Id": clientId(), ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch((CFG.apiBase || "") + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new Error("Нет соединения с сервером. Проверьте интернет и повторите попытку.");
  }
  let json = null;
  try { json = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) {
    const err = new Error((json && json.detail) || `Ошибка сервера (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return json;
}
const ownerHeaders = () => ({ "X-Owner-Token": ownerToken() || "" });

// ------------------------------------------------------------ демо (локально)
const OLD_PERIODS = { w1: "d7", w2: "d14" }; // сроки первой версии дневника
function localLoad() {
  try {
    const d = JSON.parse(safeGet(KEY_LOCAL));
    if (d && d.profiles && d.entries) {
      for (const e of d.entries) e.period = OLD_PERIODS[e.period] || e.period;
      return d;
    }
  } catch { /* ignore */ }
  return { profiles: {}, entries: [], nextId: 1 };
}
function localSave(d) { safeSet(KEY_LOCAL, JSON.stringify(d)); }
function localState(d) {
  return {
    profiles: Object.entries(d.profiles).map(([sex, p], i) => ({ id: -1 - i, sex, ...p, profile: p.fields || null })),
    entries: d.entries.map((e) => ({ ...e })),
  };
}
const todayIso = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};
function cleanForPeriod(payload) {
  const data = { ...payload.data };
  if (payload.period === "baseline") {
    for (const k of ["supp_count", "bp_sys", "bp_dia", "reactions", "other_reactions", "overall"]) delete data[k];
  }
  return data;
}

const local = {
  async me() { return localState(localLoad()); },
  async create(payload) {
    const d = localLoad();
    d.profiles[payload.sex] = { ...payload.profile };
    const ts = new Date().toISOString();
    const id = d.nextId++;
    d.entries.push({ id, sex: payload.sex, period: payload.period, filled_at: payload.filled_at || todayIso(),
      data: cleanForPeriod(payload), created_at: ts, updated_at: ts });
    localSave(d);
    return { ...localState(d), saved_id: id };
  },
  async update(id, payload) {
    const d = localLoad();
    const e = d.entries.find((x) => x.id === id);
    if (!e) throw new Error("Запись не найдена");
    d.profiles[e.sex] = { ...payload.profile };
    e.period = payload.period;
    e.data = cleanForPeriod({ ...payload, sex: e.sex });
    e.updated_at = new Date().toISOString();
    localSave(d);
    return { ...localState(d), saved_id: id };
  },
  async remove(id) {
    const d = localLoad();
    const e = d.entries.find((x) => x.id === id);
    d.entries = d.entries.filter((x) => x.id !== id);
    if (e && !d.entries.some((x) => x.sex === e.sex)) delete d.profiles[e.sex];
    localSave(d);
    return localState(d);
  },
  async removeAll(sex) {
    const d = localLoad();
    if (sex) {
      d.entries = d.entries.filter((x) => x.sex !== sex);
      delete d.profiles[sex];
    } else {
      d.entries = []; d.profiles = {};
    }
    localSave(d);
    return localState(d);
  },
  async ownerCheck() { return safeGet(KEY_OWNER) === "demo"; },
  async ownerActivate(code) {
    if (String(code).trim().toLowerCase() !== "demo") throw new Error("Неверный код активации. В демо-версии используйте код: demo");
    safeSet(KEY_OWNER, "demo");
  },
  async ownerLogout() { safeDel(KEY_OWNER); },
  async ownerData() {
    const res = await fetch("demo/demo-data.json", { cache: "no-store" });
    const demo = await res.json();
    // Добавляем собственные записи посетителя демо-версии, чтобы они были видны в общей статистике.
    const d = localLoad();
    let pid = Math.max(0, ...demo.participants.map((p) => p.id)) + 1;
    let eid = Math.max(0, ...demo.entries.map((e) => e.id)) + 1;
    for (const [sex, p] of Object.entries(d.profiles)) {
      const id = pid++;
      demo.participants.push({ id, sex, ...p, profile: p.fields || null });
      for (const e of d.entries.filter((x) => x.sex === sex)) {
        demo.entries.push({ ...e, id: eid++, participant_id: id });
      }
    }
    return demo;
  },
};

// ------------------------------------------------------------------ сервер
const server = {
  me: () => request("GET", "/api/me"),
  create: (payload) => request("POST", "/api/entries", payload),
  update: (id, payload) => request("PUT", `/api/entries/${id}`, payload),
  remove: (id) => request("DELETE", `/api/entries/${id}`),
  removeAll: (sex) => request("DELETE", "/api/me" + (sex ? `?sex=${encodeURIComponent(sex)}` : "")),
  async ownerCheck() {
    if (!ownerToken()) return false;
    try {
      await request("GET", "/api/owner/check", undefined, ownerHeaders());
      return true;
    } catch (e) {
      if (e.status === 403) safeDel(KEY_OWNER); // токен отозван
      return false;
    }
  },
  async ownerActivate(code) {
    const { token } = await request("POST", "/api/owner/activate", { code });
    if (!safeSet(KEY_OWNER, token)) throw new Error("Браузер не позволяет сохранить настройки (возможно, включён приватный режим).");
  },
  async ownerLogout() {
    try { await request("POST", "/api/owner/logout", undefined, ownerHeaders()); } finally { safeDel(KEY_OWNER); }
  },
  ownerData: () => request("GET", "/api/owner/data", undefined, ownerHeaders()),
  recoveryAvailable: true,
  meFor: (code) => request("GET", "/api/me", undefined, { "X-Client-Id": code }),
  rekey: (newId) => request("POST", "/api/rekey", { new: newId }),
  restoreInfo: (token) => request("GET", `/api/restore/${encodeURIComponent(token)}`),
  restoreClaim: (token) => request("POST", `/api/restore/${encodeURIComponent(token)}`),
  ownerRestoreLink: async (pid) => (await request("POST", "/api/owner/restore-link", { participant_id: pid }, ownerHeaders())).token,
  ownerMerge: (a, b) => request("POST", "/api/owner/merge", { a, b }, ownerHeaders()),
  ownerDeleteEntry: (id) => request("DELETE", `/api/owner/entries/${id}`, undefined, ownerHeaders()),
  ownerDeleteParticipant: (pid) => request("DELETE", `/api/owner/participants/${pid}`, undefined, ownerHeaders()),
  recoveryNew: () => request("POST", "/api/recovery"),
  recoveryInfo: (code) => request("GET", `/api/recovery/${encodeURIComponent(code)}`),
  recoveryClaim: (code) => request("POST", `/api/recovery/${encodeURIComponent(code)}`),
};

// ------------------------------------------------------------------ Supabase
// Браузер вызывает только функции hd_* (supabase/setup.sql); прямого доступа к таблицам нет.
async function rpc(fn, args) {
  const key = CFG.supabaseKey || "";
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // устаревший формат anon-ключа
  let res;
  try {
    res = await fetch(`${String(CFG.supabaseUrl || "").replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST", headers, body: JSON.stringify(args), cache: "no-store",
    });
  } catch {
    throw new Error("Нет соединения с сервером. Проверьте интернет и повторите попытку.");
  }
  let json = null;
  try { json = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) {
    const denied = res.status === 401 || res.status === 403 || (json && json.code === "42501");
    const err = new Error(denied ? "Доступ запрещён" : (json && json.code === "P0001" && json.message) || `Ошибка сервера (${res.status})`);
    err.status = denied ? 403 : res.status;
    throw err;
  }
  return json;
}
const supa = {
  me: () => rpc("hd_me", { p_client: clientId() }),
  create: (payload) => rpc("hd_save", { p_client: clientId(), p_payload: payload, p_entry_id: null }),
  update: (id, payload) => rpc("hd_save", { p_client: clientId(), p_payload: payload, p_entry_id: id }),
  remove: (id) => rpc("hd_delete_entry", { p_client: clientId(), p_id: id }),
  removeAll: (sex) => rpc("hd_delete_all", { p_client: clientId(), p_sex: sex || null }),
  async ownerCheck() {
    const t = ownerToken();
    if (!t) return false;
    try {
      const ok = await rpc("hd_owner_check", { p_token: t });
      if (!ok) safeDel(KEY_OWNER); // токен отозван
      return !!ok;
    } catch {
      return false;
    }
  },
  async ownerActivate(code) {
    const r = await rpc("hd_owner_activate", { p_code: code });
    if (!r || !r.token) throw new Error((r && r.error) || "Не удалось активировать режим владельца");
    if (!safeSet(KEY_OWNER, r.token)) throw new Error("Браузер не позволяет сохранить настройки (возможно, включён приватный режим).");
  },
  async ownerLogout() {
    try { await rpc("hd_owner_logout", { p_token: ownerToken() }); } finally { safeDel(KEY_OWNER); }
  },
  ownerData: () => rpc("hd_owner_data", { p_token: ownerToken() || "" }),
  // напоминания
  pushAvailable: true,
  pushKey: () => rpc("hd_push_key", {}),
  pushSubscribe: (sub, hour, tz) => rpc("hd_push_subscribe", { p_client: clientId(), p_sub: sub, p_hour: hour, p_tz: tz }),
  pushStatus: (endpoint) => rpc("hd_push_status", { p_client: clientId(), p_endpoint: endpoint }),
  pushUnsubscribe: (endpoint) => rpc("hd_push_unsubscribe", { p_client: clientId(), p_endpoint: endpoint }),
  // восстановление истории
  recoveryAvailable: true,
  meFor: (code) => rpc("hd_me", { p_client: code }),
  rekey: (newId) => rpc("hd_rekey", { p_old: clientId(), p_new: newId }),
  restoreInfo: (token) => rpc("hd_restore_info", { p_token: token }),
  restoreClaim: (token) => rpc("hd_restore_claim", { p_client: clientId(), p_token: token }),
  ownerRestoreLink: (pid) => rpc("hd_owner_restore_link", { p_token: ownerToken() || "", p_participant: pid }),
  ownerMerge: (a, b) => rpc("hd_owner_merge", { p_token: ownerToken() || "", p_a: a, p_b: b }),
  ownerDeleteEntry: (id) => rpc("hd_owner_delete_entry", { p_token: ownerToken() || "", p_id: id }),
  ownerDeleteParticipant: (pid) => rpc("hd_owner_delete_participant", { p_token: ownerToken() || "", p_id: pid }),
  recoveryNew: () => rpc("hd_recovery_new", { p_client: clientId() }),
  recoveryInfo: (code) => rpc("hd_recovery_info", { p_code: code }),
  recoveryClaim: (code) => rpc("hd_recovery_claim", { p_client: clientId(), p_code: code }),
};

export const api = DEMO ? local : CFG.mode === "supabase" ? supa : server;
export { todayIso };
