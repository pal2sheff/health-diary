// Хранилище: сервер (рабочая версия) или localStorage (демо-версия).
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

function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// Технический идентификатор браузера: создаётся автоматически при первом посещении,
// пользователю не показывается и нужен только для восстановления его истории.
let memoryClientId = null;
export function clientId() {
  let id = safeGet(KEY_CLIENT);
  if (!id) {
    id = memoryClientId || randomId();
    if (!safeSet(KEY_CLIENT, id)) memoryClientId = id;
  }
  return id;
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
function localLoad() {
  try {
    const d = JSON.parse(safeGet(KEY_LOCAL));
    if (d && d.profiles && d.entries) return d;
  } catch { /* ignore */ }
  return { profiles: {}, entries: [], nextId: 1 };
}
function localSave(d) { safeSet(KEY_LOCAL, JSON.stringify(d)); }
function localState(d) {
  return {
    profiles: Object.entries(d.profiles).map(([sex, p], i) => ({ id: -1 - i, sex, ...p })),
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
      demo.participants.push({ id, sex, ...p });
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
};

export const api = DEMO ? local : server;
export { todayIso };
