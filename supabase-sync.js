// ================================================================
// supabase-sync.js — Async cloud sync layer for WaterGuard IoT
// Architecture: SQLite is primary (sync). Supabase receives async
// fire-and-forget snapshots — zero latency on the hot path.
// ================================================================
'use strict';

let supabase = null;
let lastSyncTime = null;
let syncEnabled = false;

// Lazy-init: only load the client if credentials are present
function getClient() {
    if (supabase) return supabase;
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_ANON_KEY;
    if (!url || !key || url.includes('your-project-ref')) {
        return null;
    }
    const { createClient } = require('@supabase/supabase-js');
    supabase = createClient(url, key);
    syncEnabled = true;
    console.log('[Supabase] Client initialised — cloud sync enabled.');
    return supabase;
}

// Helper: silently catch errors so sync failures never crash the server
async function run(label, fn) {
    const client = getClient();
    if (!client) return;
    try {
        await fn(client);
        lastSyncTime = new Date().toISOString();
    } catch (err) {
        console.error(`[Supabase] Sync error (${label}):`, err.message);
    }
}

// ── Sensors ───────────────────────────────────────────────────────
async function syncSensors(sensors) {
    await run('sensors', async (sb) => {
        const rows = sensors.map(s => ({
            id: s.id,
            location: s.location,
            zone: s.zone,
            pressure: s.pressure,
            flow: s.flow,
            temperature: s.temperature,
            status: s.status,
            battery: s.battery,
            health: s.health,
            leaking: !!s.leaking,
            leak_severity: s.leakSeverity || s.leak_severity || 0,
            updated_at: new Date().toISOString(),
        }));
        const { error } = await sb.from('sensors').upsert(rows, { onConflict: 'id' });
        if (error) throw error;
    });
}

// ── Sensor Readings (history) ─────────────────────────────────────
async function syncReadings(sensors) {
    await run('sensor_readings', async (sb) => {
        const rows = sensors.map(s => ({
            sensor_id: s.id,
            pressure: s.pressure,
            flow: s.flow,
            temperature: s.temperature,
            recorded_at: new Date().toISOString(),
        }));
        const { error } = await sb.from('sensor_readings').insert(rows);
        if (error) throw error;
    });
}

// ── Single sensor upsert (after add/delete) ───────────────────────
async function upsertSensor(sensor) {
    await run('upsert-sensor', async (sb) => {
        const { error } = await sb.from('sensors').upsert({
            id: sensor.id,
            location: sensor.location,
            zone: sensor.zone,
            pressure: sensor.pressure,
            flow: sensor.flow,
            temperature: sensor.temperature,
            status: sensor.status,
            battery: sensor.battery,
            health: sensor.health,
            leaking: !!sensor.leaking,
            leak_severity: sensor.leakSeverity || sensor.leak_severity || 0,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
        if (error) throw error;
    });
}

async function deleteSensor(sensorId) {
    await run('delete-sensor', async (sb) => {
        // Cascade deletes sensor_readings too (FK ON DELETE CASCADE)
        const { error } = await sb.from('sensors').delete().eq('id', sensorId);
        if (error) throw error;
    });
}

// ── Valves ────────────────────────────────────────────────────────
async function syncValves(valves) {
    await run('valves', async (sb) => {
        const rows = valves.map(v => ({
            id: v.id,
            location: v.location,
            zone: v.zone,
            status: v.status,
            last_operation: v.lastOperation || v.last_operation || 'Never',
            updated_at: new Date().toISOString(),
        }));
        const { error } = await sb.from('valves').upsert(rows, { onConflict: 'id' });
        if (error) throw error;
    });
}

// ── Alerts ────────────────────────────────────────────────────────
async function syncAlert(alert) {
    await run('insert-alert', async (sb) => {
        const { error } = await sb.from('alerts').upsert({
            id: alert.id,
            type: alert.type,
            message: alert.message,
            sensor_id: alert.sensor_id || alert.sensorId || null,
            acknowledged: false,
            created_at: alert.created_at || alert.timestamp || new Date().toISOString(),
        }, { onConflict: 'id', ignoreDuplicates: true });
        if (error) throw error;
    });
}

async function acknowledgeAlert(alertId) {
    await run('ack-alert', async (sb) => {
        const { error } = await sb
            .from('alerts')
            .update({ acknowledged: true, acknowledged_at: new Date().toISOString() })
            .eq('id', alertId);
        if (error) throw error;
    });
}

// ── Settings ─────────────────────────────────────────────────────
async function syncSettings(s) {
    await run('settings', async (sb) => {
        const { error } = await sb.from('settings').upsert({
            id: 1,
            pressure_min: s.pressureMin,
            pressure_max: s.pressureMax,
            flow_min: s.flowMin,
            flow_max: s.flowMax,
            leak_threshold: s.leakThreshold,
            critical_threshold: s.criticalThreshold,
            maintenance_interval: s.maintenanceInterval,
            email_notifications: !!s.emailNotifications,
            sms_alerts: !!s.smsAlerts,
            push_notifications: !!s.pushNotifications,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
        if (error) throw error;
    });
}

// ── System Metrics ────────────────────────────────────────────────
async function syncMetrics(m) {
    await run('metrics', async (sb) => {
        const { error } = await sb.from('system_metrics').insert({
            health_score: m.healthScore,
            active_sensors: m.activeSensors,
            current_leaks: m.currentLeaks,
            water_saved: m.waterSavedToday,
            uptime: m.systemUptime,
            zone_status: m.zoneStatus || {},
            recorded_at: new Date().toISOString(),
        });
        if (error) throw error;
    });
}

// ── Full sync (called after every simulation tick) ────────────────
async function syncAll(DATA) {
    if (!getClient()) return;  // no-op when not configured
    // Run all syncs in parallel for speed
    await Promise.allSettled([
        syncSensors(DATA.sensors),
        syncReadings(DATA.sensors),
        syncValves(DATA.valves),
        syncMetrics(DATA.system),
    ]);
}

// ── Connection health check ───────────────────────────────────────
async function isConnected() {
    const client = getClient();
    if (!client) return false;
    try {
        const { error } = await client.from('sensors').select('id').limit(1);
        return !error;
    } catch {
        return false;
    }
}

function getLastSyncTime() { return lastSyncTime; }
function isSyncEnabled() { return syncEnabled; }

module.exports = {
    syncAll,
    syncSensors, syncReadings,
    upsertSensor, deleteSensor,
    syncValves,
    syncAlert, acknowledgeAlert,
    syncSettings,
    syncMetrics,
    isConnected,
    getLastSyncTime,
    isSyncEnabled,
};
