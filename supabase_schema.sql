-- ================================================================
-- WaterGuard IoT — Supabase Schema
-- Run this ONCE in your Supabase project's SQL Editor.
-- ================================================================

-- ── Sensors ───────────────────────────────────────────────────────
create table if not exists sensors (
  id            text primary key,
  location      text,
  zone          text,
  pressure      float default 0,
  flow          float default 0,
  temperature   float default 0,
  status        text default 'normal',
  battery       float default 100,
  health        text default 'good',
  leaking       boolean default false,
  leak_severity float default 0,
  updated_at    timestamptz default now()
);

-- ── Sensor Readings (history) ─────────────────────────────────────
create table if not exists sensor_readings (
  id          bigint generated always as identity primary key,
  sensor_id   text not null references sensors(id) on delete cascade,
  pressure    float,
  flow        float,
  temperature float,
  recorded_at timestamptz default now()
);
create index if not exists idx_readings_sensor on sensor_readings(sensor_id, recorded_at desc);

-- ── Valves ────────────────────────────────────────────────────────
create table if not exists valves (
  id             text primary key,
  location       text,
  zone           text,
  status         text default 'open',
  last_operation text default 'Never',
  updated_at     timestamptz default now()
);

-- ── Alerts ────────────────────────────────────────────────────────
create table if not exists alerts (
  id              bigint primary key,
  type            text,
  message         text,
  sensor_id       text,
  acknowledged    boolean default false,
  acknowledged_at timestamptz,
  created_at      timestamptz default now()
);
create index if not exists idx_alerts_created on alerts(created_at desc);

-- ── Settings (single-row upsert) ──────────────────────────────────
create table if not exists settings (
  id                   int primary key default 1,
  pressure_min         float,
  pressure_max         float,
  flow_min             float,
  flow_max             float,
  leak_threshold       float,
  critical_threshold   float,
  maintenance_interval float,
  email_notifications  boolean,
  sms_alerts           boolean,
  push_notifications   boolean,
  updated_at           timestamptz default now()
);

-- ── System Metrics (rolling history) ─────────────────────────────
create table if not exists system_metrics (
  id             bigint generated always as identity primary key,
  health_score   int,
  active_sensors int,
  current_leaks  int,
  water_saved    float,
  uptime         text,
  zone_status    jsonb,
  recorded_at    timestamptz default now()
);
create index if not exists idx_metrics_recorded on system_metrics(recorded_at desc);

-- ── Disable RLS for simplicity (anon key is sufficient) ───────────
alter table sensors        disable row level security;
alter table sensor_readings disable row level security;
alter table valves         disable row level security;
alter table alerts         disable row level security;
alter table settings       disable row level security;
alter table system_metrics disable row level security;
