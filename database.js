// ================================================================
// database.js — SQLite persistence layer for WaterGuard IoT
// ================================================================
'use strict';

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'pipeline.db');
const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Schema creation ───────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS sensors (
    id            TEXT PRIMARY KEY,
    location      TEXT,
    zone          TEXT,
    pressure      REAL DEFAULT 0,
    flow          REAL DEFAULT 0,
    temperature   REAL DEFAULT 0,
    status        TEXT DEFAULT 'normal',
    battery       REAL DEFAULT 100,
    health        TEXT DEFAULT 'good',
    leaking       INTEGER DEFAULT 0,
    leak_severity REAL DEFAULT 0,
    updated_at    TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sensor_readings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sensor_id   TEXT NOT NULL,
    pressure    REAL,
    flow        REAL,
    temperature REAL,
    recorded_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (sensor_id) REFERENCES sensors(id)
  );

  CREATE TABLE IF NOT EXISTS valves (
    id             TEXT PRIMARY KEY,
    location       TEXT,
    zone           TEXT,
    status         TEXT DEFAULT 'open',
    last_operation TEXT DEFAULT 'Never',
    updated_at     TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id              INTEGER PRIMARY KEY,
    type            TEXT,
    message         TEXT,
    sensor_id       TEXT,
    acknowledged    INTEGER DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now')),
    acknowledged_at TEXT
  );

  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS system_metrics (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    health_score   INTEGER,
    active_sensors INTEGER,
    current_leaks  INTEGER,
    water_saved    INTEGER,
    uptime         TEXT,
    recorded_at    TEXT DEFAULT (datetime('now'))
  );

  -- Index for fast history queries
  CREATE INDEX IF NOT EXISTS idx_readings_sensor ON sensor_readings(sensor_id, recorded_at DESC);
  CREATE INDEX IF NOT EXISTS idx_alerts_created  ON alerts(created_at DESC);
`);

// ── Schema migrations (safe for older databases) ──────────────────
// Add leak_severity column if it doesn't exist (older DB versions lacked it)
const existingCols = db.pragma('table_info(sensors)').map(c => c.name);
if (!existingCols.includes('leak_severity')) {
    db.exec('ALTER TABLE sensors ADD COLUMN leak_severity REAL DEFAULT 0');
    console.log('[DB] Migration: added leak_severity column to sensors table.');
}

// ── Seed default data if tables are empty ─────────────────────────
function seedIfEmpty(sensors, valves, settings) {
    const sensorCount = db.prepare('SELECT COUNT(*) as c FROM sensors').get().c;
    if (sensorCount === 0) {
        const ins = db.prepare(`
      INSERT INTO sensors (id, location, zone, pressure, flow, temperature, status, battery, health, leaking, leak_severity)
      VALUES (@id, @location, @zone, @pressure, @flow, @temperature, @status, @battery, @health, @leaking, @leak_severity)
    `);
        const insertMany = db.transaction(rows => {
            rows.forEach(r => ins.run({
                id: r.id, location: r.location, zone: r.zone,
                pressure: r.pressure, flow: r.flow, temperature: r.temperature,
                status: r.status, battery: r.battery, health: r.health,
                leaking: r.leaking ? 1 : 0,
                leak_severity: r.leakSeverity || r.leak_severity || 0
            }));
        });
        insertMany(sensors);

        // Seed history from existing in-memory history arrays
        const insReading = db.prepare('INSERT INTO sensor_readings (sensor_id, pressure, flow, temperature) VALUES (?, ?, ?, ?)');
        const seedHistory = db.transaction(() => {
            sensors.forEach(s => {
                (s.history || []).forEach(p => insReading.run(s.id, p, s.flow, s.temperature));
            });
        });
        seedHistory();
        console.log('[DB] Sensors seeded.');
    }

    const valveCount = db.prepare('SELECT COUNT(*) as c FROM valves').get().c;
    if (valveCount === 0) {
        const ins = db.prepare('INSERT INTO valves (id, location, zone, status, last_operation) VALUES (@id, @location, @zone, @status, @last_operation)');
        db.transaction(rows => rows.forEach(r => ins.run({
            id: r.id, location: r.location, zone: r.zone,
            status: r.status,
            last_operation: r.lastOperation || r.last_operation || 'Never'
        })))(valves);
        console.log('[DB] Valves seeded.');
    }

    const settingCount = db.prepare('SELECT COUNT(*) as c FROM settings').get().c;
    if (settingCount === 0) {
        const ins = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
        db.transaction(rows => rows.forEach(([k, v]) => ins.run(k, String(v))))(Object.entries(settings));
        console.log('[DB] Settings seeded.');
    }
}

// ── SENSORS ───────────────────────────────────────────────────────
function getSensors() {
    return db.prepare('SELECT * FROM sensors ORDER BY id').all().map(r => ({
        ...r, leaking: r.leaking === 1, history: getHistory(r.id, 12)
    }));
}

const _upsertSensor = db.prepare(`
  INSERT INTO sensors (id, location, zone, pressure, flow, temperature, status, battery, health, leaking, leak_severity, updated_at)
  VALUES (@id, @location, @zone, @pressure, @flow, @temperature, @status, @battery, @health, @leaking, @leak_severity, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    pressure=excluded.pressure, flow=excluded.flow, temperature=excluded.temperature,
    status=excluded.status, battery=excluded.battery, health=excluded.health,
    leaking=excluded.leaking, leak_severity=excluded.leak_severity, updated_at=excluded.updated_at
`);

function upsertSensor(sensor) {
    _upsertSensor.run({
        ...sensor,
        leaking: sensor.leaking ? 1 : 0,
        // normalise camelCase → snake_case
        leak_severity: sensor.leak_severity !== undefined ? sensor.leak_severity : (sensor.leakSeverity || 0)
    });
}

// ── SENSOR READINGS (history) ─────────────────────────────────────
const _insertReading = db.prepare(
    'INSERT INTO sensor_readings (sensor_id, pressure, flow, temperature) VALUES (?, ?, ?, ?)'
);

const _pruneReadings = db.prepare(
    `DELETE FROM sensor_readings WHERE sensor_id = ? AND id NOT IN
   (SELECT id FROM sensor_readings WHERE sensor_id = ? ORDER BY id DESC LIMIT 200)`
);

function saveReading(sensorId, pressure, flow, temperature) {
    _insertReading.run(sensorId, pressure, flow, temperature);
    _pruneReadings.run(sensorId, sensorId);
}

function getHistory(sensorId, limit = 12) {
    return db.prepare(
        'SELECT pressure FROM sensor_readings WHERE sensor_id = ? ORDER BY id DESC LIMIT ?'
    ).all(sensorId, limit).map(r => r.pressure).reverse();
}

function getFullHistory(sensorId, limit = 200) {
    return db.prepare(
        'SELECT pressure, flow, temperature, recorded_at FROM sensor_readings WHERE sensor_id = ? ORDER BY id DESC LIMIT ?'
    ).all(sensorId, limit).reverse();
}

// Batch save all sensors + readings in one transaction (called every 30s)
const saveSensorBatch = db.transaction((sensors) => {
    sensors.forEach(s => {
        upsertSensor(s);
        saveReading(s.id, s.pressure, s.flow, s.temperature);
    });
});

// ── VALVES ────────────────────────────────────────────────────────
function getValves() {
    return db.prepare('SELECT * FROM valves ORDER BY id').all();
}

const _upsertValve = db.prepare(`
  INSERT INTO valves (id, location, zone, status, last_operation, updated_at)
  VALUES (@id, @location, @zone, @status, @last_operation, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    status=excluded.status, last_operation=excluded.last_operation, updated_at=excluded.updated_at
`);

function upsertValve(valve) {
    _upsertValve.run(valve);
}

// ── ALERTS ────────────────────────────────────────────────────────
function getAlerts(limit = 20) {
    return db.prepare(
        'SELECT * FROM alerts ORDER BY created_at DESC LIMIT ?'
    ).all(limit).map(r => ({ ...r, acknowledged: r.acknowledged === 1 }));
}

function insertAlert(alert) {
    // Avoid duplicate alerts in last 90 seconds
    const recent = db.prepare(
        "SELECT id FROM alerts WHERE message = ? AND created_at > datetime('now', '-90 seconds')"
    ).get(alert.message);
    if (recent) return recent.id;

    const result = db.prepare(
        'INSERT INTO alerts (type, message, sensor_id, acknowledged, created_at) VALUES (@type, @message, @sensor_id, 0, @created_at)'
    ).run({ ...alert, sensor_id: alert.sensorId || null, created_at: alert.timestamp || new Date().toISOString() });
    return result.lastInsertRowid;
}

function acknowledgeAlert(alertId) {
    db.prepare(
        "UPDATE alerts SET acknowledged = 1, acknowledged_at = datetime('now') WHERE id = ?"
    ).run(alertId);
}

// ── SETTINGS ─────────────────────────────────────────────────────
function getSettings() {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const obj = {};
    rows.forEach(r => {
        const num = parseFloat(r.value);
        if (!isNaN(num) && r.value.trim() !== '') obj[r.key] = num;
        else if (r.value === 'true') obj[r.key] = true;
        else if (r.value === 'false') obj[r.key] = false;
        else obj[r.key] = r.value;
    });
    return obj;
}

const _upsertSetting = db.prepare(`
  INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);

function saveSettings(settingsObj) {
    db.transaction(obj => {
        Object.entries(obj).forEach(([k, v]) => _upsertSetting.run(k, String(v)));
    })(settingsObj);
}

// ── SYSTEM METRICS ────────────────────────────────────────────────
const _insertMetrics = db.prepare(
    'INSERT INTO system_metrics (health_score, active_sensors, current_leaks, water_saved, uptime) VALUES (?, ?, ?, ?, ?)'
);

const _pruneMetrics = db.prepare(
    `DELETE FROM system_metrics WHERE id NOT IN
   (SELECT id FROM system_metrics ORDER BY id DESC LIMIT 500)`
);

function saveSystemMetrics(m) {
    _insertMetrics.run(m.healthScore, m.activeSensors, m.currentLeaks, m.waterSavedToday, m.systemUptime);
    _pruneMetrics.run();
}

function getMetricsHistory(limit = 50) {
    return db.prepare('SELECT * FROM system_metrics ORDER BY id DESC LIMIT ?').all(limit).reverse();
}

// ── Exports ───────────────────────────────────────────────────────
module.exports = {
    db,
    seedIfEmpty,
    // Sensors
    getSensors, upsertSensor, saveSensorBatch,
    // Readings
    saveReading, getHistory, getFullHistory,
    // Valves
    getValves, upsertValve,
    // Alerts
    getAlerts, insertAlert, acknowledgeAlert,
    // Settings
    getSettings, saveSettings,
    // Metrics
    saveSystemMetrics, getMetricsHistory,
};
