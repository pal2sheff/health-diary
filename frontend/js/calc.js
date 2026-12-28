// Расчёты динамики. Используются и в личной истории, и во вкладке владельца.
// Правила:
//  * незаполненный показатель не равен нулю — он просто не участвует в расчётах;
//  * показатели раздела, отмеченного «Не применимо», исключаются;
//  * исходное значение — из анкеты «До начала применения» (если её нет — из первой анкеты),
//    текущее — последнее заполненное значение в более поздней анкете;
//  * для симптомов улучшение — снижение, для сексуальной функции — повышение.

export function daysBetween(fromIso, toIso) {
  const a = Date.UTC(...fromIso.split("-").map((x, i) => (i === 1 ? x - 1 : +x)));
  const b = Date.UTC(...toIso.split("-").map((x, i) => (i === 1 ? x - 1 : +x)));
  return Math.round((b - a) / 86400000);
}

export function indicators(schema, sex) {
  const out = [];
  for (const s of schema.diaries[sex].sections) {
    for (const it of s.items) out.push({ ...it, section: s.id, sectionTitle: s.title, better: s.better, sex });
  }
  return out;
}

export function periodIndex(schema) {
  const m = {};
  schema.periods.forEach((p, i) => (m[p.id] = i));
  return m;
}

export const diaryIds = (schema) => Object.keys(schema.diaries);

// Сроки дневника: у крема — один месяц (до 5-й недели), у остальных — все сроки схемы.
export function periodsOf(schema, sex) {
  const own = schema.diaries[sex].periods;
  return own ? schema.periods.filter((p) => own.includes(p.id)) : schema.periods;
}

// Условие показа раздела или поля в выбранный срок: only — только в эти сроки, exclude — кроме этих.
export const shownAt = (x, period) => (!x.only || x.only.includes(period)) && (!x.exclude || !x.exclude.includes(period));

// Хронологический порядок анкет одного участника.
export function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    const ab = a.period === "baseline" ? 0 : 1;
    const bb = b.period === "baseline" ? 0 : 1;
    if (ab !== bb) return ab - bb;
    if (a.filled_at !== b.filled_at) return a.filled_at < b.filled_at ? -1 : 1;
    return a.id - b.id;
  });
}

export function valueOf(entry, item) {
  const d = entry.data || {};
  if ((d.na || []).includes(item.section)) return undefined;
  const v = d.values ? d.values[item.id] : undefined;
  return typeof v === "number" ? v : undefined;
}

export function classify(item, delta) {
  if (delta === undefined || delta === null || Number.isNaN(delta)) return null;
  const r = Math.round(delta * 10) / 10;
  if (r === 0) return "same";
  const improved = item.better === "lower" ? r < 0 : r > 0;
  return improved ? "better" : "worse";
}

// Пара «исходно / текущее» для одного показателя одного участника.
// Исходная анкета — «До начала применения» (или, если её нет, первая заполненная).
// Если в исходной анкете показатель не заполнен или неприменим, сравнение не проводится.
// atPeriod — если задан, текущим считается значение анкеты этого периода.
export function pairFor(sortedEntries, item, atPeriod) {
  if (!sortedEntries.length) return null;
  const refEntry = sortedEntries[0];
  const rv = valueOf(refEntry, item);
  const ref = rv === undefined ? null : { value: rv, entry: refEntry };
  let cur = null;
  for (let i = sortedEntries.length - 1; i >= 1; i--) {
    const e = sortedEntries[i];
    if (atPeriod && e.period !== atPeriod) continue;
    const v = valueOf(e, item);
    if (v !== undefined) { cur = { value: v, entry: e }; break; }
  }
  if (!ref && !cur) return null;
  if (!ref || !cur) return { ref, cur, delta: null, status: null };
  const delta = cur.value - ref.value;
  return { ref, cur, delta, status: classify(item, delta) };
}

export const overallGroup = (schema, id) => (schema.overall.find((o) => o.id === id) || {}).group || null;
export const overallLabel = (schema, id) => (schema.overall.find((o) => o.id === id) || {}).label || "";

const mean = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);

// ------------------------------------------------------- общая статистика
// data: { participants: [...], entries: [...] } (обезличено)
// filters: { sex: "all"|"female"|"male", age: "all"|id, period: "any"|periodId }
export function ownerStats(schema, data, filters) {
  const bySid = new Map();
  // filters.deleted: "include" — учитывать анкеты, удалённые участниками; "exclude" — не учитывать
  const entries = filters.deleted === "exclude" ? data.entries.filter((e) => !e.deleted_at) : data.entries;
  for (const e of entries) {
    if (!bySid.has(e.participant_id)) bySid.set(e.participant_id, []);
    bySid.get(e.participant_id).push(e);
  }
  let parts = data.participants
    .map((p) => ({ ...p, entries: sortEntries(bySid.get(p.id) || []) }))
    .filter((p) => p.entries.length);
  if (filters.sex !== "all") parts = parts.filter((p) => p.sex === filters.sex);
  if (filters.age !== "all") parts = parts.filter((p) => p.age_group === filters.age);
  const atPeriod = filters.period !== "any" ? filters.period : null;
  if (atPeriod) parts = parts.filter((p) => p.entries.some((e) => e.period === atPeriod));

  const res = {
    participants: parts,
    total: parts.length,
    byDiary: Object.fromEntries(diaryIds(schema).map((sex) => [sex, parts.filter((p) => p.sex === sex).length])),
    female: parts.filter((p) => p.sex === "female").length,
    male: parts.filter((p) => p.sex === "male").length,
    entriesCount: parts.reduce((s, p) => s + p.entries.length, 0),
    deletedCount: parts.reduce((s, p) => s + p.entries.filter((e) => e.deleted_at).length, 0),
    ages: schema.ageGroups.map((a) => ({ ...a, n: parts.filter((p) => p.age_group === a.id).length })),
    indicators: {},
    dynamics: {},
    overall: null,
    reactions: {},
  };

  for (const sex of diaryIds(schema)) {
    const followPeriods = periodsOf(schema, sex).filter((p) => p.day);
    const group = parts.filter((p) => p.sex === sex);
    if (!group.length) continue;
    const rows = [];
    for (const item of indicators(schema, sex)) {
      const refs = [], curs = [], deltas = [];
      const counts = { better: 0, same: 0, worse: 0 };
      for (const p of group) {
        const pr = pairFor(p.entries, item, atPeriod);
        if (!pr || !pr.ref || !pr.cur) continue;
        refs.push(pr.ref.value); curs.push(pr.cur.value); deltas.push(pr.delta);
        counts[pr.status]++;
      }
      const n = refs.length;
      const md = mean(deltas);
      rows.push({
        item, n,
        ref: mean(refs), cur: mean(curs), delta: md,
        status: n ? classify(item, md) : null,
        better: pct(counts.better, n), same: pct(counts.same, n), worse: pct(counts.worse, n),
      });
      // Динамика: среднее изменение относительно исходного уровня у одних и тех же участников.
      const points = [{ period: "baseline", delta: n ? 0 : null, n }];
      for (const per of followPeriods) {
        const ds = [];
        for (const p of group) {
          const pr = pairFor(p.entries, item, per.id);
          if (pr && pr.ref && pr.cur) ds.push(pr.delta);
        }
        points.push({ period: per.id, delta: ds.length ? mean(ds) : null, n: ds.length });
      }
      res.dynamics[item.id] = points;
    }
    res.indicators[sex] = rows;

    // Нежелательные реакции: доля участников, отметивших реакцию хотя бы один раз.
    const tol = schema.diaries[sex].tolerability;
    const withFollow = group.filter((p) => p.entries.some((e) => e.period !== "baseline"));
    const list = tol.reactions.map((r) => {
      const n = withFollow.filter((p) => p.entries.some((e) => (e.data.reactions || []).includes(r.id))).length;
      return { ...r, n, pct: pct(n, withFollow.length) };
    });
    const other = withFollow.filter((p) => p.entries.some((e) => (e.data.other_reactions || "").trim())).length;
    list.push({ id: "other", label: "Другие нежелательные реакции", n: other, pct: pct(other, withFollow.length) });
    res.reactions[sex] = { base: withFollow.length, list };
  }

  // Общая оценка: последняя (или на выбранном сроке) оценка каждого участника.
  const cats = Object.fromEntries(schema.overall.map((o) => [o.id, 0]));
  let rated = 0;
  for (const p of parts) {
    const es = p.entries.filter((e) => e.data.overall && (!atPeriod || e.period === atPeriod));
    if (!es.length) continue;
    cats[es[es.length - 1].data.overall]++;
    rated++;
  }
  const g = { better: 0, same: 0, worse: 0 };
  for (const o of schema.overall) g[o.group] += cats[o.id];
  res.overall = {
    rated,
    groups: { better: pct(g.better, rated), same: pct(g.same, rated), worse: pct(g.worse, rated) },
    groupCounts: g,
    cats: schema.overall.map((o) => ({ ...o, n: cats[o.id], pct: pct(cats[o.id], rated) })),
  };
  return res;
}
