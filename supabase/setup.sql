-- =====================================================================
--  Дневник исследования — база данных для Supabase (PostgreSQL).
--  Файл собран автоматически: python -m backend.build_supabase_sql
--  Выполните его целиком в Supabase → SQL Editor → New query → Run.
--  Повторный запуск безопасен: данные не удаляются.
--
--  Безопасность:
--   * прямой доступ к таблицам из браузера закрыт (RLS без политик + revoke);
--   * браузер может только вызывать функции hd_* ниже;
--   * участник видит и меняет только свои записи (по хешу технического id браузера);
--   * общая база доступна только с токеном владельца, выданным после ввода кода.
-- =====================================================================

create table if not exists hd_config (
  id int primary key default 1 check (id = 1),
  pepper text not null,
  owner_code_hash text
);
insert into hd_config (id, pepper)
values (1, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'))
on conflict (id) do nothing;

create table if not exists hd_participants (
  id bigserial primary key,
  client_hash text not null,
  sex text not null,
  age_group text not null,
  start_date date not null,
  cycle_day_at_start int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_hash, sex)
);
-- третий дневник (крем): допустимые значения проверяет hd_save по справочнику hd_lists
alter table hd_participants drop constraint if exists hd_participants_sex_check;
alter table hd_participants add column if not exists profile jsonb;
create table if not exists hd_entries (
  id bigserial primary key,
  participant_id bigint not null references hd_participants(id) on delete cascade,
  period text not null,
  filled_at date not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hd_entries_participant on hd_entries(participant_id);
-- удалённое участником скрывается у него, но сохраняется у владельца
alter table hd_entries add column if not exists deleted_at timestamptz;
alter table hd_entries add column if not exists deleted_kind text;
alter table hd_participants add column if not exists deleted_at timestamptz;
-- сроки первой версии: 1 и 2 недели стали 7-м и 14-м днём
update hd_entries set period = 'd7' where period = 'w1';
update hd_entries set period = 'd14' where period = 'w2';
create table if not exists hd_owner_tokens (
  token_hash text primary key,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create table if not exists hd_owner_attempts (ts timestamptz not null default now());

-- напоминания (Web Push): адрес подписки браузера, без имён, телефонов и почты
alter table hd_config add column if not exists vapid_public text;
alter table hd_config add column if not exists vapid_private text;
create table if not exists hd_push (
  id bigserial primary key,
  client_hash text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  hour int not null check (hour between 0 and 23),
  tz text not null,
  last_sent date,
  created_at timestamptz not null default now()
);
create index if not exists hd_push_client on hd_push(client_hash);

-- одноразовые ссылки восстановления истории, которые выдаёт владелец
-- одноразовые коды восстановления из памятки участника (хранятся только хеши)
create table if not exists hd_recovery (
  code_hash text primary key,
  client_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index if not exists hd_recovery_client on hd_recovery(client_hash);

create table if not exists hd_restore (
  token_hash text primary key,
  participant_id bigint not null references hd_participants(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- справочники из frontend/schema.json (пересоздаются при каждом запуске)
drop table if exists hd_lists;
drop table if exists hd_items;
drop table if exists hd_fields;
create table hd_lists (kind text not null, sex text, id text not null);
create table hd_items (id text not null, sex text not null, section text not null, na boolean not null, maxv int not null,
                       primary key (sex, id));
create table hd_fields (sex text not null, scope text not null, id text not null, kind text not null, primary key (sex, scope, id));
insert into hd_lists (kind, sex, id) values
  ('age', null, '18-24'),
  ('age', null, '25-29'),
  ('age', null, '30-34'),
  ('age', null, '35-39'),
  ('age', null, '40-44'),
  ('age', null, '45-49'),
  ('age', null, '50-54'),
  ('age', null, '55-59'),
  ('age', null, '60-64'),
  ('age', null, '65-69'),
  ('age', null, '70+'),
  ('period', null, 'baseline'),
  ('period', null, 'd1'),
  ('period', null, 'd2'),
  ('period', null, 'd3'),
  ('period', null, 'd4'),
  ('period', null, 'd5'),
  ('period', null, 'd6'),
  ('period', null, 'd7'),
  ('period', null, 'd8'),
  ('period', null, 'd9'),
  ('period', null, 'd10'),
  ('period', null, 'd11'),
  ('period', null, 'd12'),
  ('period', null, 'd13'),
  ('period', null, 'd14'),
  ('period', null, 'w3'),
  ('period', null, 'w4'),
  ('period', null, 'w5'),
  ('period', null, 'w6'),
  ('period', null, 'w7'),
  ('period', null, 'w8'),
  ('period', null, 'w9'),
  ('period', null, 'w10'),
  ('period', null, 'w11'),
  ('period', null, 'w12'),
  ('period', null, 'extra'),
  ('menstrual', null, 'regular'),
  ('menstrual', null, 'irregular'),
  ('menstrual', null, 'menopause'),
  ('menstrual', null, 'unknown'),
  ('overall', null, 'significant'),
  ('overall', null, 'moderate'),
  ('overall', null, 'slight'),
  ('overall', null, 'none'),
  ('overall', null, 'worse'),
  ('diary', null, 'female'),
  ('reaction', 'female', 'irritation'),
  ('reaction', 'female', 'discharge'),
  ('reaction', 'female', 'spotting'),
  ('reaction', 'female', 'abdominal_pain'),
  ('reaction', 'female', 'breast'),
  ('count', 'female', '50'),
  ('diary', null, 'male'),
  ('reaction', 'male', 'headache'),
  ('reaction', 'male', 'dizziness'),
  ('reaction', 'male', 'flushing'),
  ('reaction', 'male', 'nasal'),
  ('reaction', 'male', 'myalgia'),
  ('reaction', 'male', 'irritation'),
  ('bp', 'male', 'yes'),
  ('count', 'male', '50'),
  ('diary', null, 'solaris'),
  ('dperiod', 'solaris', 'baseline'),
  ('dperiod', 'solaris', 'd1'),
  ('dperiod', 'solaris', 'd2'),
  ('dperiod', 'solaris', 'd3'),
  ('dperiod', 'solaris', 'd4'),
  ('dperiod', 'solaris', 'd5'),
  ('dperiod', 'solaris', 'd6'),
  ('dperiod', 'solaris', 'd7'),
  ('dperiod', 'solaris', 'd8'),
  ('dperiod', 'solaris', 'd9'),
  ('dperiod', 'solaris', 'd10'),
  ('dperiod', 'solaris', 'd11'),
  ('dperiod', 'solaris', 'd12'),
  ('dperiod', 'solaris', 'd13'),
  ('dperiod', 'solaris', 'd14'),
  ('dperiod', 'solaris', 'w3'),
  ('dperiod', 'solaris', 'w4'),
  ('dperiod', 'solaris', 'w5'),
  ('dperiod', 'solaris', 'extra'),
  ('lastday', 'solaris', '35'),
  ('reaction', 'solaris', 'c_redness'),
  ('reaction', 'solaris', 'c_burning'),
  ('reaction', 'solaris', 'c_itching'),
  ('reaction', 'solaris', 'c_peeling'),
  ('reaction', 'solaris', 'c_breakout'),
  ('reaction', 'solaris', 'c_swelling'),
  ('reaction', 'solaris', 'c_eyes'),
  ('reaction', 'solaris', 'c_film'),
  ('reaction', 'solaris', 'c_pigment'),
  ('reaction', 'solaris', 'c_allergic'),
  ('opt', 'solaris', 'profile.skin_type.dry'),
  ('opt', 'solaris', 'profile.skin_type.normal'),
  ('opt', 'solaris', 'profile.skin_type.oily'),
  ('opt', 'solaris', 'profile.skin_type.combo'),
  ('opt', 'solaris', 'profile.skin_type.sensitive'),
  ('opt', 'solaris', 'profile.sun_reaction.burn'),
  ('opt', 'solaris', 'profile.sun_reaction.burn_tan'),
  ('opt', 'solaris', 'profile.sun_reaction.tan'),
  ('opt', 'solaris', 'profile.sun_reaction.dark'),
  ('opt', 'solaris', 'profile.conditions.acne'),
  ('opt', 'solaris', 'profile.conditions.rosacea'),
  ('opt', 'solaris', 'profile.conditions.melasma'),
  ('opt', 'solaris', 'profile.conditions.dermatitis'),
  ('opt', 'solaris', 'profile.conditions.other'),
  ('opt', 'solaris', 'profile.conditions.none'),
  ('opt', 'solaris', 'profile.spf_habit.never'),
  ('opt', 'solaris', 'profile.spf_habit.sometimes'),
  ('opt', 'solaris', 'profile.spf_habit.summer'),
  ('opt', 'solaris', 'profile.spf_habit.daily'),
  ('opt', 'solaris', 'profile.allergy.no'),
  ('opt', 'solaris', 'profile.allergy.yes'),
  ('opt', 'solaris', 'profile.allergy.unknown'),
  ('opt', 'solaris', 'profile.recent.peel'),
  ('opt', 'solaris', 'profile.recent.retinoid'),
  ('opt', 'solaris', 'profile.recent.laser'),
  ('opt', 'solaris', 'profile.recent.injections'),
  ('opt', 'solaris', 'profile.recent.photosens'),
  ('opt', 'solaris', 'profile.recent.none'),
  ('opt', 'solaris', 'entry.applied.yes'),
  ('opt', 'solaris', 'entry.applied.no'),
  ('opt', 'solaris', 'entry.applied.part'),
  ('opt', 'solaris', 'entry.times.1'),
  ('opt', 'solaris', 'entry.times.2'),
  ('opt', 'solaris', 'entry.times.3'),
  ('opt', 'solaris', 'entry.zones.face'),
  ('opt', 'solaris', 'entry.zones.neck'),
  ('opt', 'solaris', 'entry.zones.decollete'),
  ('opt', 'solaris', 'entry.outdoor.none'),
  ('opt', 'solaris', 'entry.outdoor.lt1'),
  ('opt', 'solaris', 'entry.outdoor.h13'),
  ('opt', 'solaris', 'entry.outdoor.gt3'),
  ('opt', 'solaris', 'entry.other_protect.yes'),
  ('opt', 'solaris', 'entry.other_protect.no'),
  ('opt', 'solaris', 'entry.continue.yes'),
  ('opt', 'solaris', 'entry.continue.no'),
  ('opt', 'solaris', 'entry.continue.unknown'),
  ('opt', 'solaris', 'entry.recommend.yes'),
  ('opt', 'solaris', 'entry.recommend.no'),
  ('opt', 'solaris', 'entry.recommend.unknown');
insert into hd_items (id, sex, section, na, maxv) values
  ('f_dryness', 'female', 'symptoms', false, 10),
  ('f_burning', 'female', 'symptoms', false, 10),
  ('f_itching', 'female', 'symptoms', false, 10),
  ('f_discomfort', 'female', 'symptoms', false, 10),
  ('f_dyspareunia', 'female', 'symptoms', false, 10),
  ('f_dysuria', 'female', 'symptoms', false, 10),
  ('f_urgency', 'female', 'symptoms', false, 10),
  ('f_libido', 'female', 'sexual', true, 10),
  ('f_arousal', 'female', 'sexual', true, 10),
  ('f_lubrication', 'female', 'sexual', true, 10),
  ('f_sensitivity', 'female', 'sexual', true, 10),
  ('f_orgasm', 'female', 'sexual', true, 10),
  ('f_satisfaction', 'female', 'sexual', true, 10),
  ('m_frequency', 'male', 'urinary', false, 10),
  ('m_urgency', 'male', 'urinary', false, 10),
  ('m_hesitancy', 'male', 'urinary', false, 10),
  ('m_weak_stream', 'male', 'urinary', false, 10),
  ('m_incomplete', 'male', 'urinary', false, 10),
  ('m_perineal', 'male', 'urinary', false, 10),
  ('m_ejac_pain', 'male', 'urinary', false, 10),
  ('m_nocturia', 'male', 'urinary', false, 20),
  ('m_anal_pain', 'male', 'hemorrhoids', false, 10),
  ('m_anal_itching', 'male', 'hemorrhoids', false, 10),
  ('m_anal_burning', 'male', 'hemorrhoids', false, 10),
  ('m_swelling', 'male', 'hemorrhoids', false, 10),
  ('m_defecation', 'male', 'hemorrhoids', false, 10),
  ('m_bleeding', 'male', 'hemorrhoids', false, 50),
  ('m_libido', 'male', 'sexual', true, 10),
  ('m_morning', 'male', 'sexual', true, 10),
  ('m_rigidity', 'male', 'sexual', true, 10),
  ('m_maintenance', 'male', 'sexual', true, 10),
  ('m_orgasm', 'male', 'sexual', true, 10),
  ('m_satisfaction', 'male', 'sexual', true, 10),
  ('s_dryness', 'solaris', 'skin_problems', false, 10),
  ('s_peeling', 'solaris', 'skin_problems', false, 10),
  ('s_dullness', 'solaris', 'skin_problems', false, 10),
  ('s_uneven', 'solaris', 'skin_problems', false, 10),
  ('s_wrinkles', 'solaris', 'skin_problems', false, 10),
  ('s_redness', 'solaris', 'skin_problems', false, 10),
  ('s_shine', 'solaris', 'skin_problems', false, 10),
  ('s_hydration', 'solaris', 'skin_quality', false, 10),
  ('s_firmness', 'solaris', 'skin_quality', false, 10),
  ('s_smooth', 'solaris', 'skin_quality', false, 10),
  ('s_glow', 'solaris', 'skin_quality', false, 10),
  ('s_comfort', 'solaris', 'skin_quality', false, 10),
  ('s_zone_face', 'solaris', 'skin_zones', false, 10),
  ('s_zone_neck', 'solaris', 'skin_zones', false, 10),
  ('s_zone_decol', 'solaris', 'skin_zones', false, 10),
  ('s_sunburn', 'solaris', 'sun', true, 10),
  ('s_texture', 'solaris', 'usability', false, 10),
  ('s_absorb', 'solaris', 'usability', false, 10),
  ('s_nosticky', 'solaris', 'usability', false, 10),
  ('s_scent', 'solaris', 'usability', false, 10),
  ('s_makeup', 'solaris', 'usability', false, 10);
insert into hd_fields (sex, scope, id, kind) values
  ('solaris', 'profile', 'skin_type', 'single'),
  ('solaris', 'profile', 'sun_reaction', 'single'),
  ('solaris', 'profile', 'conditions', 'multi'),
  ('solaris', 'profile', 'spf_habit', 'single'),
  ('solaris', 'profile', 'allergy', 'single'),
  ('solaris', 'profile', 'recent', 'multi'),
  ('solaris', 'entry', 'applied', 'single'),
  ('solaris', 'entry', 'times', 'single'),
  ('solaris', 'entry', 'zones', 'multi'),
  ('solaris', 'entry', 'outdoor', 'single'),
  ('solaris', 'entry', 'other_protect', 'single'),
  ('solaris', 'entry', 'continue', 'single'),
  ('solaris', 'entry', 'recommend', 'single'),
  ('solaris', 'entry', 'likes', 'text');


-- закрываем прямой доступ к таблицам
do $$
declare t text;
begin
  foreach t in array array['hd_config','hd_participants','hd_entries','hd_owner_tokens','hd_owner_attempts','hd_lists','hd_items','hd_fields','hd_push','hd_restore','hd_recovery'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from public', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table %I from anon', t);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on table %I from authenticated', t);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ вспомогательные
create or replace function hd__err(msg text) returns void language plpgsql as $$
begin raise exception using message = msg, errcode = 'P0001'; end $$;

create or replace function hd__sha(t text) returns text language sql immutable as $$
  select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;

create or replace function hd__hash(p_client text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_client is null or p_client !~ '^[A-Za-z0-9-]{16,64}$' then
    perform hd__err('Не удалось определить браузер. Обновите страницу.');
  end if;
  return hd__sha((select pepper from hd_config where id = 1) || p_client);
end $$;

create or replace function hd__in(p_kind text, p_sex text, p_id text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from hd_lists where kind = p_kind and (p_sex is null or sex = p_sex) and id = p_id) $$;

create or replace function hd__int(v jsonb, lo int, hi int, name text) returns int language plpgsql immutable as $$
declare n numeric;
begin
  if v is null or jsonb_typeof(v) = 'null' or v = '""'::jsonb then return null; end if;
  if jsonb_typeof(v) <> 'number' then perform hd__err('Некорректное значение: ' || name); end if;
  n := v::text::numeric;
  if n <> trunc(n) or n < lo or n > hi then perform hd__err('Значение вне допустимого диапазона: ' || name); end if;
  return n::int;
end $$;

create or replace function hd__text(v jsonb) returns text language sql immutable as $$
  select case when v is null or jsonb_typeof(v) <> 'string' then '' else left(btrim(v #>> '{}'), 1000) end $$;

-- Ответы на вопросы с вариантами (профиль участницы и поля записи): значения только из справочника.
create or replace function hd__fields(p_sex text, p_scope text, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o jsonb := '{}'::jsonb; k text; v jsonb; f hd_fields; x text;
begin
  if p is null or jsonb_typeof(p) = 'null' then return o; end if;
  if jsonb_typeof(p) <> 'object' then perform hd__err('Некорректные ответы'); end if;
  for k, v in select * from jsonb_each(p) loop
    select * into f from hd_fields where sex = p_sex and scope = p_scope and id = k;
    if not found then perform hd__err('Неизвестный вопрос: ' || k); end if;
    continue when jsonb_typeof(v) = 'null' or v = '""'::jsonb or v = '[]'::jsonb;
    if f.kind = 'text' then
      x := hd__text(v);
      if x <> '' then o := o || jsonb_build_object(k, x); end if;
    elsif f.kind = 'single' then
      if jsonb_typeof(v) <> 'string' or not hd__in('opt', p_sex, p_scope || '.' || k || '.' || (v #>> '{}')) then
        perform hd__err('Некорректный ответ: ' || k);
      end if;
      o := o || jsonb_build_object(k, v);
    else
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 20 then perform hd__err('Некорректный ответ: ' || k); end if;
      for x in select jsonb_array_elements_text(v) loop
        if not hd__in('opt', p_sex, p_scope || '.' || k || '.' || x) then perform hd__err('Некорректный ответ: ' || k); end if;
      end loop;
      o := o || jsonb_build_object(k, (select jsonb_agg(distinct e order by e) from jsonb_array_elements_text(v) e));
    end if;
  end loop;
  return o;
end $$;

create or replace function hd__profile(p_sex text, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d date;
begin
  if p is null or jsonb_typeof(p) <> 'object' then perform hd__err('Не заполнены исходные данные'); end if;
  if not hd__in('age', null, p->>'age_group') then perform hd__err('Выберите возрастную группу'); end if;
  begin
    if coalesce(p->>'start_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad'; end if;
    d := (p->>'start_date')::date;
  exception when others then
    perform hd__err('Некорректная дата начала применения');
  end;
  if d < current_date - 3650 or d > current_date + 90 then perform hd__err('Проверьте дату начала применения'); end if;
  return jsonb_build_object(
    'age_group', p->>'age_group',
    'start_date', d,
    'cycle_day_at_start', case when p_sex = 'female' then hd__int(p->'cycle_day_at_start', 1, 90, 'день цикла') end,
    'fields', hd__fields(p_sex, 'profile', p->'fields'));
end $$;

create or replace function hd__data(p_sex text, p_period text, d jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  na jsonb := coalesce(d->'na', '[]'::jsonb);
  vals jsonb := coalesce(d->'values', '{}'::jsonb);
  out_vals jsonb := '{}'::jsonb;
  r jsonb := coalesce(d->'reactions', '[]'::jsonb);
  res jsonb;
  k text; v jsonb; it hd_items; x text;
begin
  if d is null or jsonb_typeof(d) <> 'object' then perform hd__err('Некорректные данные анкеты'); end if;
  if jsonb_typeof(na) <> 'array' then perform hd__err('Некорректная отметка «Не применимо»'); end if;
  for x in select jsonb_array_elements_text(na) loop
    if not exists (select 1 from hd_items i where i.sex = p_sex and i.section = x and i.na) then
      perform hd__err('Некорректная отметка «Не применимо»');
    end if;
  end loop;
  na := coalesce((select jsonb_agg(distinct e order by e) from jsonb_array_elements_text(na) e), '[]'::jsonb);
  if jsonb_typeof(vals) <> 'object' then perform hd__err('Некорректные оценки'); end if;
  for k, v in select * from jsonb_each(vals) loop
    select * into it from hd_items i where i.sex = p_sex and i.id = k;
    if not found then perform hd__err('Неизвестный показатель: ' || k); end if;
    continue when jsonb_typeof(v) = 'null' or na ? it.section;  -- пустое значение не превращается в ноль
    out_vals := out_vals || jsonb_build_object(k, hd__int(v, 0, it.maxv, k));
  end loop;
  res := jsonb_build_object('values', out_vals, 'na', na, 'notes', hd__text(d->'notes'));
  if exists (select 1 from hd_fields f where f.sex = p_sex and f.scope = 'entry') then
    res := res || jsonb_build_object('choices', hd__fields(p_sex, 'entry', d->'choices'));
  end if;
  if p_sex = 'female' then
    if d->>'menstrual_status' is not null and not hd__in('menstrual', null, d->>'menstrual_status') then
      perform hd__err('Некорректный менструальный статус');
    end if;
    res := res || jsonb_build_object(
      'menstrual_status', d->>'menstrual_status',
      'cycle_day', case when d->>'menstrual_status' = 'menopause' then null else hd__int(d->'cycle_day', 1, 90, 'день цикла') end);
  end if;
  if p_period <> 'baseline' then
    if jsonb_typeof(r) <> 'array' then perform hd__err('Некорректный список нежелательных реакций'); end if;
    for x in select jsonb_array_elements_text(r) loop
      if not hd__in('reaction', p_sex, x) then perform hd__err('Некорректный список нежелательных реакций'); end if;
    end loop;
    if d->>'overall' is not null and not hd__in('overall', null, d->>'overall') then
      perform hd__err('Некорректная общая оценка');
    end if;
    if exists (select 1 from hd_lists where kind = 'count' and sex = p_sex) then
      res := res || jsonb_build_object('supp_count', hd__int(d->'supp_count', 0,
        (select id::int from hd_lists where kind = 'count' and sex = p_sex), 'количество'));
    end if;
    res := res || jsonb_build_object(
      'reactions', coalesce((select jsonb_agg(distinct e order by e) from jsonb_array_elements_text(r) e), '[]'::jsonb),
      'other_reactions', hd__text(d->'other_reactions'),
      'overall', d->>'overall');
    if hd__in('bp', p_sex, 'yes') then
      res := res || jsonb_build_object(
        'bp_sys', hd__int(d->'bp_sys', 60, 260, 'систолическое давление'),
        'bp_dia', hd__int(d->'bp_dia', 30, 160, 'диастолическое давление'));
    end if;
  end if;
  return res;
end $$;

create or replace function hd__state(p_hash text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'profiles', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'sex', p.sex, 'age_group', p.age_group, 'start_date', p.start_date,
        'cycle_day_at_start', p.cycle_day_at_start, 'profile', p.profile) order by p.id)
      from hd_participants p where p.client_hash = p_hash), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'participant_id', e.participant_id, 'sex', p.sex, 'period', e.period,
        'filled_at', e.filled_at, 'data', e.data, 'created_at', e.created_at, 'updated_at', e.updated_at)
        order by e.filled_at, e.id)
      from hd_entries e join hd_participants p on p.id = e.participant_id
      where p.client_hash = p_hash and e.deleted_at is null), '[]'::jsonb))
$$;

-- ------------------------------------------------------------ API участника
create or replace function hd_me(p_client text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select hd__state(hd__hash(p_client)) $$;

create or replace function hd_save(p_client text, p_payload jsonb, p_entry_id bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  h text := hd__hash(p_client);
  v_sex text; v_period text; prof jsonb; dat jsonb; pid bigint; eid bigint; fd date;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or length(p_payload::text) > 30000 then
    perform hd__err('Некорректный запрос');
  end if;
  if p_entry_id is not null then
    select p.sex into v_sex from hd_entries e join hd_participants p on p.id = e.participant_id
      where e.id = p_entry_id and p.client_hash = h and e.deleted_at is null;
    if not found then perform hd__err('Запись не найдена'); end if;
  else
    v_sex := p_payload->>'sex';
    if v_sex is null or not hd__in('diary', null, v_sex) then perform hd__err('Не выбран тип дневника'); end if;
  end if;
  v_period := p_payload->>'period';
  if not hd__in('period', null, v_period) then perform hd__err('Выберите период заполнения'); end if;
  if exists (select 1 from hd_lists where kind = 'dperiod' and sex = v_sex) and not hd__in('dperiod', v_sex, v_period) then
    perform hd__err('Этот срок не предусмотрен для выбранного дневника');
  end if;
  prof := hd__profile(v_sex, p_payload->'profile');
  dat := hd__data(v_sex, v_period, p_payload->'data');

  insert into hd_participants (client_hash, sex, age_group, start_date, cycle_day_at_start, profile)
  values (h, v_sex, prof->>'age_group', (prof->>'start_date')::date, (prof->>'cycle_day_at_start')::int,
          case when prof->'fields' = '{}'::jsonb then null else prof->'fields' end)
  on conflict (client_hash, sex) do update
    set age_group = excluded.age_group, start_date = excluded.start_date,
        cycle_day_at_start = excluded.cycle_day_at_start, profile = excluded.profile, updated_at = now()
  returning id into pid;

  if p_entry_id is not null then
    update hd_entries set period = v_period, data = dat, updated_at = now() where id = p_entry_id;
    eid := p_entry_id;
  else
    if (select count(*) from hd_entries where participant_id = pid) >= 400 then
      perform hd__err('Превышено допустимое количество анкет');
    end if;
    -- дата заполнения фиксируется автоматически (дата устройства, не дальше ±1 дня от сервера)
    begin
      fd := (p_payload->>'filled_at')::date;
    exception when others then fd := null;
    end;
    if fd is null or abs(fd - current_date) > 1 then fd := current_date; end if;
    insert into hd_entries (participant_id, period, filled_at, data) values (pid, v_period, fd, dat) returning id into eid;
  end if;
  return hd__state(h) || jsonb_build_object('saved_id', eid);
end $$;

-- Отвязать запись участника от устройства: история у него исчезает, анкеты остаются у владельца.
create or replace function hd__detach(p_pid bigint) returns void
language sql security definer set search_path = public, pg_temp as $$
  update hd_entries set deleted_at = now(), deleted_kind = 'all' where participant_id = p_pid and deleted_at is null;
  update hd_participants set client_hash = 'deleted:' || id, deleted_at = now(), updated_at = now() where id = p_pid;
$$;

create or replace function hd_delete_entry(p_client text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); pid bigint;
begin
  select e.participant_id into pid from hd_entries e join hd_participants p on p.id = e.participant_id
    where e.id = p_id and p.client_hash = h and e.deleted_at is null;
  if not found then perform hd__err('Запись не найдена'); end if;
  update hd_entries set deleted_at = now(), deleted_kind = 'entry' where id = p_id;
  if not exists (select 1 from hd_entries where participant_id = pid and deleted_at is null) then
    perform hd__detach(pid);
  end if;
  if not exists (select 1 from hd_participants where client_hash = h) then
    delete from hd_push where client_hash = h;
    delete from hd_recovery where client_hash = h;
  end if;
  return hd__state(h);
end $$;

create or replace function hd_delete_all(p_client text, p_sex text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); pid bigint;
begin
  for pid in select id from hd_participants where client_hash = h and (p_sex is null or sex = p_sex) loop
    perform hd__detach(pid);
  end loop;
  if not exists (select 1 from hd_participants where client_hash = h) then
    delete from hd_push where client_hash = h;
    delete from hd_recovery where client_hash = h;  -- история удалена — напоминания больше не нужны
  end if;
  return hd__state(h);
end $$;

-- ------------------------------------------------------------ восстановление истории
-- Объединяет две записи одного человека: анкеты переносятся в более раннюю запись
-- (её номер и дата начала сохраняются), доступ получает устройство p_hash.
create or replace function hd__merge(p_keep bigint, p_drop bigint, p_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_keep = p_drop then
    update hd_participants set client_hash = p_hash, deleted_at = null, updated_at = now() where id = p_keep;
    return;
  end if;
  update hd_entries set participant_id = p_keep where participant_id = p_drop;
  delete from hd_participants where id = p_drop;
  -- у устройства могла остаться запись того же дневника — освобождаем место
  if exists (select 1 from hd_participants where client_hash = p_hash and id <> p_keep
             and sex = (select sex from hd_participants where id = p_keep)) then
    perform hd__err('Не удалось объединить записи');
  end if;
  update hd_participants set client_hash = p_hash, deleted_at = null, updated_at = now() where id = p_keep;
end $$;

-- Переход на новый формат кода браузера (старые длинные идентификаторы → код восстановления).
create or replace function hd_rekey(p_old text, p_new text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h_old text := hd__hash(p_old); h_new text := hd__hash(p_new);
begin
  if p_new !~ '^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$' then perform hd__err('Некорректный код'); end if;
  if exists (select 1 from hd_participants where client_hash = h_new) then perform hd__err('Код уже используется'); end if;
  update hd_participants set client_hash = h_new where client_hash = h_old;
  update hd_push set client_hash = h_new where client_hash = h_old;
  return hd__state(h_new);
end $$;

-- Что восстановит ссылка владельца (для экрана подтверждения).
create or replace function hd_restore_info(p_token text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('valid', true, 'participant', p.id, 'sex', p.sex,
                              'entries', (select count(*) from hd_entries e where e.participant_id = p.id))
    from hd_restore r join hd_participants p on p.id = r.participant_id
    where r.token_hash = hd__sha(coalesce(p_token, '')) and r.used_at is null and r.expires_at > now()),
    jsonb_build_object('valid', false)) $$;

-- Памятка: 4 новых одноразовых кода восстановления (прежние неиспользованные перестают действовать).
create or replace function hd_recovery_new(p_client text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); codes text[] := '{}'; c text; raw text;
begin
  if not exists (select 1 from hd_participants where client_hash = h) then
    perform hd__err('Сначала заполните хотя бы одну анкету');
  end if;
  delete from hd_recovery where client_hash = h and used_at is null;
  for i in 1..4 loop
    raw := upper(substr(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), 1, 20));
    c := substr(raw, 1, 4) || '-' || substr(raw, 5, 4) || '-' || substr(raw, 9, 4) || '-' || substr(raw, 13, 4) || '-' || substr(raw, 17, 4);
    insert into hd_recovery (code_hash, client_hash) values (hd__sha(c), h);
    codes := codes || c;
  end loop;
  return jsonb_build_object('codes', to_jsonb(codes));
end $$;

create or replace function hd_recovery_info(p_code text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('valid', true,
      'profiles', coalesce((select jsonb_agg(jsonb_build_object('sex', p.sex,
          'entries', (select count(*) from hd_entries e where e.participant_id = p.id and e.deleted_at is null)))
        from hd_participants p where p.client_hash = r.client_hash), '[]'::jsonb))
    from hd_recovery r where r.code_hash = hd__sha(upper(btrim(coalesce(p_code, '')))) and r.used_at is null),
    jsonb_build_object('valid', false)) $$;

-- Вход по одноразовому коду: история переходит на текущее устройство, код больше не действует.
create or replace function hd_recovery_claim(p_client text, p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); h_old text; p record; other bigint;
begin
  select client_hash into h_old from hd_recovery
    where code_hash = hd__sha(upper(btrim(coalesce(p_code, '')))) and used_at is null for update;
  if not found then perform hd__err('Код недействителен или уже использован'); end if;
  if h_old <> h then
    for p in select id, sex from hd_participants where client_hash = h_old loop
      select id into other from hd_participants where client_hash = h and sex = p.sex;
      if other is null then
        perform hd__merge(p.id, p.id, h);
      else
        perform hd__merge(least(p.id, other), greatest(p.id, other), h);
      end if;
    end loop;
    update hd_push set client_hash = h where client_hash = h_old;
    update hd_recovery set client_hash = h where client_hash = h_old;
  end if;
  update hd_recovery set used_at = now() where code_hash = hd__sha(upper(btrim(p_code)));
  return hd__state(h);
end $$;

-- Участник открыл ссылку владельца: история переходит на его текущее устройство.
-- Если на устройстве уже начат новый дневник того же типа, записи объединяются.
create or replace function hd_restore_claim(p_client text, p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); pid bigint; v_sex text; other bigint;
begin
  select r.participant_id, p.sex into pid, v_sex from hd_restore r join hd_participants p on p.id = r.participant_id
    where r.token_hash = hd__sha(coalesce(p_token, '')) and r.used_at is null and r.expires_at > now()
    for update of r;
  if not found then perform hd__err('Ссылка восстановления недействительна или уже использована'); end if;
  select id into other from hd_participants where client_hash = h and sex = v_sex and id <> pid;
  if other is null then
    perform hd__merge(pid, pid, h);
  else
    perform hd__merge(least(pid, other), greatest(pid, other), h);
  end if;
  update hd_restore set used_at = now() where token_hash = hd__sha(p_token);
  return hd__state(h) || jsonb_build_object('restored_sex', v_sex);
end $$;

-- ------------------------------------------------------------ напоминания
create or replace function hd_push_key() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select vapid_public from hd_config where id = 1 $$;

create or replace function hd_push_subscribe(p_client text, p_sub jsonb, p_hour int, p_tz text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text := hd__hash(p_client); ep text := p_sub->>'endpoint';
  k1 text := p_sub#>>'{keys,p256dh}'; k2 text := p_sub#>>'{keys,auth}'; tz text := coalesce(p_tz, 'UTC');
begin
  if ep is null or ep !~ '^https://' or length(ep) > 1000 then perform hd__err('Некорректная подписка на уведомления'); end if;
  if coalesce(k1, '') !~ '^[A-Za-z0-9_-]{40,200}$' or coalesce(k2, '') !~ '^[A-Za-z0-9_-]{8,100}$' then
    perform hd__err('Некорректная подписка на уведомления');
  end if;
  if p_hour is null or p_hour < 0 or p_hour > 23 then perform hd__err('Выберите время напоминания'); end if;
  if length(tz) > 64 or not exists (select 1 from pg_timezone_names where name = tz) then tz := 'UTC'; end if;
  if (select count(*) from hd_push where client_hash = h and endpoint <> ep) >= 5 then
    perform hd__err('Слишком много устройств с напоминаниями');
  end if;
  insert into hd_push (client_hash, endpoint, p256dh, auth, hour, tz) values (h, ep, k1, k2, p_hour, tz)
  on conflict (endpoint) do update set client_hash = excluded.client_hash, p256dh = excluded.p256dh,
    auth = excluded.auth, hour = excluded.hour, tz = excluded.tz;
  return jsonb_build_object('subscribed', true, 'hour', p_hour);
end $$;

create or replace function hd_push_status(p_client text, p_endpoint text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('subscribed', true, 'hour', hour) from hd_push
                   where client_hash = hd__hash(p_client) and endpoint = p_endpoint),
                  jsonb_build_object('subscribed', false)) $$;

create or replace function hd_push_unsubscribe(p_client text, p_endpoint text) returns jsonb
language sql security definer set search_path = public, pg_temp as $$
  delete from hd_push where client_hash = hd__hash(p_client) and endpoint = p_endpoint;
  select jsonb_build_object('subscribed', false) $$;

-- ------------------------------------------------------------ владелец
-- Ключи VAPID для напоминаний задаются один раз (python -m backend.send_reminders --keys
-- печатает готовый запрос). Закрытый ключ хранится только в базе.
create or replace function hd_set_vapid(p_public text, p_private text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(p_public, '') !~ '^[A-Za-z0-9_-]{80,100}$' or coalesce(p_private, '') !~ '^[A-Za-z0-9_-]{40,50}$' then
    perform hd__err('Некорректные ключи VAPID');
  end if;
  update hd_config set vapid_public = p_public, vapid_private = p_private where id = 1;
  delete from hd_push;  -- старые подписки привязаны к прежнему ключу
  return 'Ключи напоминаний сохранены.';
end $$;

-- Код активации задаётся только в SQL Editor (функция недоступна из браузера):
--   select hd_set_owner_code('длинный-случайный-код');
create or replace function hd_set_owner_code(p_code text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_code is null or length(p_code) < 12 then perform hd__err('Код должен быть не короче 12 символов'); end if;
  update hd_config set owner_code_hash = hd__sha(p_code) where id = 1;
  delete from hd_owner_tokens;  -- старые устройства отключаются
  return 'Код владельца сохранён. Все ранее активированные устройства отключены.';
end $$;

-- Или сгенерировать надёжный код автоматически (код показывается один раз — сохраните его):
--   select hd_new_owner_code();
create or replace function hd_new_owner_code() returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare c text := substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 32);
begin
  perform hd_set_owner_code(c);
  return c;
end $$;

create or replace function hd__owner_ok(p_token text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_token is null or length(p_token) > 200 then return false; end if;
  update hd_owner_tokens set last_used_at = now() where token_hash = hd__sha(p_token);
  return found;
end $$;

-- Возвращает {"token": ...} или {"error": ...}: ошибка не должна откатывать учёт неудачных попыток.
create or replace function hd_owner_activate(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ch text := (select owner_code_hash from hd_config where id = 1); tok text;
begin
  if ch is null then return jsonb_build_object('error', 'Режим владельца не настроен: задайте код в Supabase (см. README).'); end if;
  delete from hd_owner_attempts where ts < now() - interval '1 day';
  if (select count(*) from hd_owner_attempts where ts > now() - interval '15 minutes') >= 10 then
    return jsonb_build_object('error', 'Слишком много попыток. Повторите через 15 минут.');
  end if;
  if p_code is null or hd__sha(btrim(p_code)) <> ch then
    insert into hd_owner_attempts default values;
    return jsonb_build_object('error', 'Неверный код активации');
  end if;
  tok := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
  insert into hd_owner_tokens (token_hash) values (hd__sha(tok));
  return jsonb_build_object('token', tok);
end $$;

create or replace function hd_owner_check(p_token text) returns boolean
language sql security definer set search_path = public, pg_temp as $$ select hd__owner_ok(p_token) $$;

create or replace function hd_owner_logout(p_token text) returns boolean
language sql security definer set search_path = public, pg_temp as $$
  delete from hd_owner_tokens where token_hash = hd__sha(coalesce(p_token, '')) returning true $$;

-- Обезличенные данные для вкладки «Все результаты» (без идентификаторов браузеров).
create or replace function hd_owner_data(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  return jsonb_build_object(
    'participants', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'sex', sex, 'age_group', age_group, 'start_date', start_date,
        'cycle_day_at_start', cycle_day_at_start, 'profile', profile, 'deleted_at', deleted_at) order by id) from hd_participants), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'participant_id', participant_id, 'period', period, 'filled_at', filled_at,
        'data', data, 'created_at', created_at, 'updated_at', updated_at,
        'deleted_at', deleted_at, 'deleted_kind', deleted_kind) order by participant_id, filled_at, id)
      from hd_entries), '[]'::jsonb));
end $$;

-- Полная копия для резервного копирования (включая хеши, чтобы участники не потеряли историю после восстановления).
create or replace function hd_owner_backup(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  return jsonb_build_object(
    'format', 'health-diary-backup-1',
    'created_at', now(),
    'pepper', (select pepper from hd_config where id = 1),
    'participants', coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from hd_participants p), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from hd_entries e), '[]'::jsonb));
end $$;

-- Кому пора напомнить (вызывает ежечасный workflow GitHub Actions с токеном владельца).
-- Анкеты: каждый день с 0-го по 14-й, затем раз в неделю до 12 недель. Напоминание
-- отправляется один раз в день, не раньше выбранного часа по местному времени участника
-- и только если анкета за сегодня ещё не заполнена.
create or replace function hd_owner_push_due(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  return jsonb_build_object(
    'vapid_public', (select vapid_public from hd_config where id = 1),
    'vapid_private', (select vapid_private from hd_config where id = 1),
    'items', coalesce((
      select jsonb_agg(x) from (
        -- одно уведомление на подписку; если сегодня положено заполнить несколько дневников — перечислены все
        select jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh,
               'auth', s.auth, 'sex', min(p.sex), 'sexes', jsonb_agg(distinct p.sex),
               'day', min((now() at time zone s.tz)::date - p.start_date)) as x
        from hd_push s
        join hd_participants p on p.client_hash = s.client_hash
        cross join lateral (select (now() at time zone s.tz) as lt) t
        where extract(hour from t.lt) >= s.hour
          and (s.last_sent is null or s.last_sent < t.lt::date)
          and ((t.lt::date - p.start_date) between 0 and 14
               or ((t.lt::date - p.start_date) between 15 and coalesce((select l.id::int from hd_lists l where l.kind = 'lastday' and l.sex = p.sex), 84)
               and (t.lt::date - p.start_date) % 7 = 0))
          and not exists (select 1 from hd_entries e where e.participant_id = p.id and e.filled_at = t.lt::date)
        group by s.id, s.endpoint, s.p256dh, s.auth
      ) q), '[]'::jsonb));
end $$;

create or replace function hd_owner_push_done(p_token text, p_sent bigint[], p_gone bigint[]) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  update hd_push set last_sent = (now() at time zone tz)::date where id = any(coalesce(p_sent, '{}'));
  delete from hd_push where id = any(coalesce(p_gone, '{}'));
  return true;
end $$;

-- Владелец: одноразовая ссылка восстановления для участника (действует 14 дней).
create or replace function hd_owner_restore_link(p_token text, p_participant bigint) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare tok text;
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  if not exists (select 1 from hd_participants where id = p_participant) then perform hd__err('Участник не найден'); end if;
  delete from hd_restore where participant_id = p_participant and used_at is null;
  tok := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex');
  insert into hd_restore (token_hash, participant_id, expires_at) values (hd__sha(tok), p_participant, now() + interval '14 days');
  return tok;
end $$;

-- Владелец: объединить две записи одного человека (например, после очистки браузера).
create or replace function hd_owner_merge(p_token text, p_a bigint, p_b bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare keep bigint := least(p_a, p_b); drop_id bigint := greatest(p_a, p_b); active text;
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  if p_a = p_b or (select count(*) from hd_participants where id in (p_a, p_b)) <> 2 then
    perform hd__err('Выберите двух разных участников');
  end if;
  if (select count(distinct sex) from hd_participants where id in (p_a, p_b)) <> 1 then
    perform hd__err('Объединять можно только дневники одного типа');
  end if;
  -- доступ остаётся у устройства, с которого заполняли последним
  select p.client_hash into active from hd_participants p
    left join hd_entries e on e.participant_id = p.id
    where p.id in (p_a, p_b) group by p.id, p.client_hash
    order by max(e.created_at) desc nulls last, max(e.id) desc nulls last limit 1;
  perform hd__merge(keep, drop_id, active);
  return jsonb_build_object('kept', keep);
end $$;

-- Владелец: окончательно удалить анкету (например, тестовую). Пустой участник удаляется целиком.
create or replace function hd_owner_delete_entry(p_token text, p_id bigint) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare pid bigint;
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  delete from hd_entries where id = p_id returning participant_id into pid;
  if pid is null then perform hd__err('Анкета не найдена'); end if;
  if not exists (select 1 from hd_entries where participant_id = pid) then
    perform hd_owner_delete_participant(p_token, pid);
  end if;
  return true;
end $$;

-- Владелец: окончательно удалить участника со всеми анкетами (например, тестового).
create or replace function hd_owner_delete_participant(p_token text, p_id bigint) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare h text;
begin
  if not hd__owner_ok(p_token) then raise exception using message = 'Доступ запрещён', errcode = '42501'; end if;
  delete from hd_participants where id = p_id returning client_hash into h;
  if h is null then perform hd__err('Участник не найден'); end if;
  if not exists (select 1 from hd_participants where client_hash = h) then
    delete from hd_push where client_hash = h;
    delete from hd_recovery where client_hash = h;
  end if;
  return true;
end $$;

-- права: браузер (роль anon) может вызывать только публичные функции
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'hd\_%' loop
    execute 'revoke all on function ' || f || ' from public';
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute 'revoke all on function ' || f || ' from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute 'revoke all on function ' || f || ' from authenticated';
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function hd_me(text), hd_save(text, jsonb, bigint), hd_delete_entry(text, bigint),
      hd_delete_all(text, text), hd_owner_activate(text), hd_owner_check(text), hd_owner_logout(text),
      hd_owner_data(text), hd_owner_backup(text), hd_push_key(), hd_push_subscribe(text, jsonb, int, text),
      hd_push_status(text, text), hd_push_unsubscribe(text, text), hd_owner_push_due(text),
      hd_owner_push_done(text, bigint[], bigint[]), hd_rekey(text, text), hd_restore_info(text),
      hd_restore_claim(text, text), hd_owner_restore_link(text, bigint), hd_owner_merge(text, bigint, bigint), hd_owner_delete_entry(text, bigint), hd_owner_delete_participant(text, bigint),
      hd_recovery_new(text), hd_recovery_info(text), hd_recovery_claim(text, text) to anon;
  end if;
end $$;

notify pgrst, 'reload schema';
