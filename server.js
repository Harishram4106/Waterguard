// ================================================================
// server.js — WaterGuard IoT backend with SQLite persistence
// ================================================================
'use strict';

require('dotenv').config();   // Load .env credentials before anything else

const http = require('http');
const fs = require('fs');
const path = require('path');
const DB = require('./database');
const SupabaseSync = require('./supabase-sync');

const PORT = 5000;

const MIME_TYPES = {
    '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
    '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.csv': 'text/csv'
};

// Prevent crash on unhandled errors
process.on('uncaughtException', (err) => {
    console.error('[CRITICAL] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('[CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

// ── Physics constants ─────────────────────────────────────────────
const VALVE_ZONE_MAP = { 'V001': ['P001', 'P002'], 'V002': ['P003', 'P004'], 'V003': ['P005', 'P006'] };
const SENSOR_BASELINE = {
    'P001': { pressure: 45.2, flow: 120.5, temperature: 22.1 },
    'P002': { pressure: 44.8, flow: 118.2, temperature: 21.8 },
    'P003': { pressure: 38.5, flow: 90.1, temperature: 24.5 },
    'P004': { pressure: 22.1, flow: 45.3, temperature: 26.2 },
    'P005': { pressure: 46.1, flow: 121.0, temperature: 21.5 },
    'P006': { pressure: 45.5, flow: 119.8, temperature: 21.9 }
};

function generateHistory(base, count = 12) {
    const out = []; let v = base;
    for (let i = 0; i < count; i++) { v = parseFloat((v + (Math.random() - 0.5) * 2).toFixed(1)); out.push(v); }
    return out;
}

// ── Default in-memory state (seeded from DB on start) ─────────────
const DEFAULT_SENSORS = [
    { id: 'P001', location: 'Sector A-1', zone: 'A', pressure: 45.2, flow: 120.5, temperature: 22.1, status: 'normal', battery: 94, health: 'good', leaking: false, leakSeverity: 0, history: generateHistory(45.2) },
    { id: 'P002', location: 'Sector A-2', zone: 'A', pressure: 44.8, flow: 118.2, temperature: 21.8, status: 'normal', battery: 87, health: 'good', leaking: false, leakSeverity: 0, history: generateHistory(44.8) },
    { id: 'P003', location: 'Sector B-1', zone: 'B', pressure: 38.5, flow: 90.1, temperature: 24.5, status: 'warning', battery: 76, health: 'degraded', leaking: false, leakSeverity: 0, history: generateHistory(38.5) },
    { id: 'P004', location: 'Sector B-2', zone: 'B', pressure: 22.1, flow: 45.3, temperature: 26.2, status: 'critical', battery: 62, health: 'fault', leaking: true, leakSeverity: 0.3, history: generateHistory(22.1) },
    { id: 'P005', location: 'Sector C-1', zone: 'C', pressure: 46.1, flow: 121.0, temperature: 21.5, status: 'normal', battery: 91, health: 'good', leaking: false, leakSeverity: 0, history: generateHistory(46.1) },
    { id: 'P006', location: 'Sector C-2', zone: 'C', pressure: 45.5, flow: 119.8, temperature: 21.9, status: 'normal', battery: 83, health: 'good', leaking: false, leakSeverity: 0, history: generateHistory(45.5) }
];
const DEFAULT_VALVES = [
    { id: 'V001', location: 'Sector A Main', zone: 'A', status: 'open', lastOperation: '2 hours ago' },
    { id: 'V002', location: 'Sector B Main', zone: 'B', status: 'open', lastOperation: '5 hours ago' },
    { id: 'V003', location: 'Sector C Main', zone: 'C', status: 'open', lastOperation: '1 day ago' },
    { id: 'V004', location: 'Emergency Relief A', zone: 'A', status: 'closed', lastOperation: 'Never' },
    { id: 'V005', location: 'Emergency Relief B', zone: 'B', status: 'closed', lastOperation: 'Never' }
];
const DEFAULT_SETTINGS = {
    pressureMin: 40, pressureMax: 50, flowMin: 100, flowMax: 150,
    leakThreshold: 35, criticalThreshold: 25, maintenanceInterval: 30,
    emailNotifications: true, smsAlerts: true, pushNotifications: false
};

// ── Seed DB on first run, then load live state ────────────────────
DB.seedIfEmpty(DEFAULT_SENSORS, DEFAULT_VALVES, DEFAULT_SETTINGS);

function dbRowToSensor(row) {
    return {
        id: row.id, location: row.location, zone: row.zone,
        pressure: row.pressure, flow: row.flow, temperature: row.temperature,
        status: row.status, battery: row.battery, health: row.health,
        leaking: row.leaking === 1 || row.leaking === true, leakSeverity: row.leak_severity || 0,
        history: DB.getHistory(row.id, 12)
    };
}

// ── Live DATA – loaded from DB ────────────────────────────────────
const DATA = {
    sensors: DB.getSensors().map(s => ({ ...s, leakSeverity: s.leak_severity || s.leakSeverity || 0 })),
    valves: DB.getValves().map(v => ({ ...v, lastOperation: v.last_operation || 'Never' })),
    alerts: DB.getAlerts(20),
    settings: DB.getSettings(),
    analytics: {
        pressureFormatted: {
            labels: ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'],
            data: [42, 43, 41, 45, 38, 44],
            sectorA: [45, 45.5, 44, 46, 45, 45.5],
            sectorB: [30, 32, 28, 35, 25, 30],
            sectorC: [46, 46, 45, 47, 46, 46]
        },
        leakEvents: []
    },
    system: {
        totalPipelines: 12, activeSensors: 5, currentLeaks: 1,
        waterSavedToday: 2850, systemUptime: '99.7%', lastMaintenance: '5 days ago',
        healthScore: 82, maintenanceDue: 25,
        zoneStatus: { A: 'normal', B: 'critical', C: 'normal' }
    }
};

// Build initial leakEvents from alerts
DATA.analytics.leakEvents = DATA.alerts
    .filter(a => a.message.includes('leak') || a.message.includes('Leak'))
    .slice(0, 10)
    .map(a => ({ id: a.id, location: a.message, severity: a.type === 'critical' ? 'High' : 'Low', time: 'Earlier', sensorId: a.sensor_id, acknowledged: a.acknowledged === 1 }));

// --- RESTORE IN-MEMORY STATE FOR DYNAMIC SENSORS ---
// We must rebuild SENSOR_BASELINE and VALVE_ZONE_MAP so physics simulation
// and valve toggling work for sensors loaded from the DB after restart.
DATA.sensors.forEach(s => {
    // 1. Ensure baseline exists
    if (!SENSOR_BASELINE[s.id]) {
        SENSOR_BASELINE[s.id] = { pressure: s.pressure, flow: s.flow, temperature: s.temperature };
    }
    // 2. Ensure VALVE_ZONE_MAP includes this sensor if it's dynamic
    const valveId = { A: 'V001', B: 'V002', C: 'V003' }[s.zone];
    if (valveId && !VALVE_ZONE_MAP[valveId].includes(s.id)) {
        VALVE_ZONE_MAP[valveId].push(s.id);
    }
});

console.log(`[DB] Loaded ${DATA.sensors.length} sensors, ${DATA.valves.length} valves, ${DATA.alerts.length} alerts from pipeline.db`);

// ── Physics simulation ────────────────────────────────────────────
function simulateDataChanges() {
    const closedSensors = new Set();
    for (const [vid, sids] of Object.entries(VALVE_ZONE_MAP)) {
        const v = DATA.valves.find(x => x.id === vid);
        if (v && v.status === 'closed') sids.forEach(s => closedSensors.add(s));
    }

    let activeSensorCount = 0;
    const zoneStatus = { A: 'normal', B: 'normal', C: 'normal' };

    DATA.sensors.forEach(sensor => {
        const bl = SENSOR_BASELINE[sensor.id];
        const valveOff = closedSensors.has(sensor.id);
        const pTarget = valveOff ? 0 : bl.pressure;
        const fTarget = valveOff ? 0 : bl.flow;

        // 1% chance new leak per cycle
        if (!sensor.leaking && !valveOff && Math.random() < 0.01) {
            sensor.leaking = true; sensor.leakSeverity = 0.05;
            const msg = `New leak detected at ${sensor.location}`;
            const alertId = Data_insertAlert({ id: Date.now(), type: 'warning', message: msg, sensorId: sensor.id, timestamp: new Date().toISOString() });
            DATA.analytics.leakEvents.unshift({ id: alertId, location: sensor.location, severity: 'Low', time: 'Just now', sensorId: sensor.id, acknowledged: false });
            if (DATA.analytics.leakEvents.length > 10) DATA.analytics.leakEvents.pop();
        }

        // Worsen leak
        if (sensor.leaking && !valveOff) {
            sensor.leakSeverity = Math.min(sensor.leakSeverity + 0.015, 0.6);
            if (sensor.leakSeverity > 0.3) {
                const msg = `Leak worsening at ${sensor.location} — severity ${Math.round(sensor.leakSeverity * 100)}%`;
                Data_insertAlert({ id: Date.now(), type: 'critical', message: msg, sensorId: sensor.id, timestamp: new Date().toISOString() });
            }
        }

        // Physics: move toward target
        const leakDrop = sensor.leaking ? sensor.leakSeverity * 14 : 0;
        const desiredP = pTarget - leakDrop;
        const pDiff = desiredP - sensor.pressure;
        sensor.pressure = parseFloat(Math.max(0, sensor.pressure + Math.min(Math.abs(pDiff), 8) * Math.sign(pDiff) + (Math.random() - 0.5) * 1.5).toFixed(1));
        const fDiff = fTarget - sensor.flow;
        sensor.flow = parseFloat(Math.max(0, sensor.flow + Math.min(Math.abs(fDiff), 12) * Math.sign(fDiff) + (Math.random() - 0.5) * 2).toFixed(1));
        sensor.temperature = parseFloat((sensor.temperature + (Math.random() - 0.5) * 0.4).toFixed(1));
        sensor.battery = Math.max(0, parseFloat((sensor.battery - 0.02).toFixed(2)));

        // Status & health
        const crit = DATA.settings.criticalThreshold || 25;
        const warn = DATA.settings.leakThreshold || 35;
        if (sensor.pressure < crit) {
            sensor.status = 'critical';
            if (zoneStatus[sensor.zone] !== 'critical') zoneStatus[sensor.zone] = 'critical';
            const msg = valveOff ? `Valve-closed pressure drop at ${sensor.location}` : `Critical pressure at ${sensor.location}: ${sensor.pressure} PSI`;
            Data_insertAlert({ id: Date.now(), type: 'critical', message: msg, sensorId: sensor.id, timestamp: new Date().toISOString() });
        } else if (sensor.pressure < warn) {
            sensor.status = 'warning'; activeSensorCount++;
            if (zoneStatus[sensor.zone] === 'normal') zoneStatus[sensor.zone] = 'warning';
        } else {
            sensor.status = 'normal'; activeSensorCount++;
        }
        sensor.health = (sensor.battery < 20 || sensor.status === 'critical') ? 'fault' : (sensor.battery < 50 || sensor.status === 'warning' || sensor.leaking) ? 'degraded' : 'good';

        // Push history (in-memory)
        sensor.history.push(parseFloat(sensor.pressure.toFixed(1)));
        if (sensor.history.length > 12) sensor.history.shift();
    });

    // Trim in-memory alerts
    DATA.alerts = DB.getAlerts(20);
    if (DATA.analytics.leakEvents.length > 10) DATA.analytics.leakEvents = DATA.analytics.leakEvents.slice(0, 10);

    // System metrics
    DATA.system.currentLeaks = DATA.sensors.filter(s => s.leaking).length;
    DATA.system.activeSensors = activeSensorCount;
    DATA.system.zoneStatus = zoneStatus;
    if (Math.random() > 0.5) DATA.system.waterSavedToday += Math.floor(Math.random() * 15);
    const normalRatio = DATA.sensors.filter(s => s.status === 'normal').length / DATA.sensors.length;
    const batteryAvg = DATA.sensors.reduce((a, s) => a + s.battery, 0) / DATA.sensors.length;
    const unackCount = DATA.alerts.filter(a => !a.acknowledged).length;
    DATA.system.healthScore = Math.round(normalRatio * 60 + (batteryAvg / 100) * 25 + Math.max(0, 1 - (unackCount / 10)) * 15);

    // Rolling analytics sector data
    const sectorAvg = zone => Math.round(DATA.sensors.filter(s => s.zone === zone).reduce((a, s) => a + s.pressure, 0) / DATA.sensors.filter(s => s.zone === zone).length);
    const pf = DATA.analytics.pressureFormatted; const len = pf.data.length - 1;
    for (let i = 0; i < len; i++) { pf.data[i] = pf.data[i + 1]; pf.sectorA[i] = pf.sectorA[i + 1]; pf.sectorB[i] = pf.sectorB[i + 1]; pf.sectorC[i] = pf.sectorC[i + 1]; }
    pf.data[len] = Math.round(DATA.sensors.reduce((a, s) => a + s.pressure, 0) / DATA.sensors.length);
    pf.sectorA[len] = sectorAvg('A'); pf.sectorB[len] = sectorAvg('B'); pf.sectorC[len] = sectorAvg('C');

    // ── PERSIST to DB ──────────────────────────────────────────────
    DB.saveSensorBatch(DATA.sensors.map(s => ({
        id: s.id, location: s.location, zone: s.zone,
        pressure: s.pressure, flow: s.flow, temperature: s.temperature,
        status: s.status, battery: s.battery, health: s.health,
        leaking: s.leaking, leak_severity: s.leakSeverity
    })));
    DB.saveSystemMetrics(DATA.system);

    console.log(`[Sim] Cycle complete — health:${DATA.system.healthScore}% leaks:${DATA.system.currentLeaks}`);
}

// Helper: insert alert in DB AND in-memory
function Data_insertAlert(alert) {
    // Dedup in memory
    const recent = DATA.alerts.find(a => a.message === alert.message && Date.now() - new Date(a.created_at || a.timestamp) < 90000);
    if (recent) return recent.id;
    const id = DB.insertAlert(alert);
    // Reload from DB
    DATA.alerts = DB.getAlerts(20);
    return id;
}

function runSimulationSafe() {
    try {
        simulateDataChanges();
        // Async cloud sync — fire-and-forget, never blocks the simulation
        SupabaseSync.syncAll(DATA).catch(err => console.error('[Supabase] syncAll error:', err.message));
    } catch (err) {
        console.error('[Sim] Error in simulation cycle:', err);
    }
}
setInterval(runSimulationSafe, 30000);

// ── CSV export ────────────────────────────────────────────────────
function generateCSV() {
    const rows = [['Sensor ID', 'Location', 'Zone', 'Pressure', 'Flow', 'Temperature', 'Status', 'Battery', 'Health', 'Leaking', 'Recorded At']];
    DATA.sensors.forEach(s => {
        const hist = DB.getFullHistory(s.id, 50);
        if (hist.length) {
            hist.forEach(h => rows.push([s.id, s.location, s.zone, h.pressure, h.flow, h.temperature, s.status, s.battery.toFixed(1), s.health, s.leaking ? 'Yes' : 'No', h.recorded_at]));
        } else {
            rows.push([s.id, s.location, s.zone, s.pressure, s.flow, s.temperature, s.status, s.battery.toFixed(1), s.health, s.leaking ? 'Yes' : 'No', new Date().toISOString()]);
        }
    });
    return rows.map(r => r.join(',')).join('\n');
}

// ── HTTP server ───────────────────────────────────────────────────
const server = http.createServer((req, res) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    if (req.url.startsWith('/api/')) {
        if (req.url === '/api/export/csv') {
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename="pipeline_data.csv"');
            return res.end(generateCSV());
        }
        res.setHeader('Content-Type', 'application/json');

        if (req.method === 'GET') {
            const pathname = req.url.split('?')[0];
            switch (pathname) {
                case '/api/sensors':
                    // Always return fresh from DB (with latest history)
                    return res.end(JSON.stringify(DATA.sensors));
                case '/api/valves': return res.end(JSON.stringify(DATA.valves));
                case '/api/alerts': return res.end(JSON.stringify(DATA.alerts));
                case '/api/analytics': return res.end(JSON.stringify(DATA.analytics));
                case '/api/settings': return res.end(JSON.stringify(DATA.settings));
                case '/api/system': return res.end(JSON.stringify(DATA.system));
                case '/api/cloud-status': {
                    SupabaseSync.isConnected().then(connected => {
                        res.end(JSON.stringify({
                            connected,
                            enabled: SupabaseSync.isSyncEnabled(),
                            lastSync: SupabaseSync.getLastSyncTime(),
                        }));
                    }).catch(() => res.end(JSON.stringify({ connected: false, enabled: false, lastSync: null })));
                    return; // response sent inside promise
                }
                case '/api/reports': {
                    const url = new URL(req.url, `http://${req.headers.host}`);
                    const period = url.searchParams.get('period') || '24h';
                    let rd = {
                        waterSaved: DATA.system.waterSavedToday,
                        uptime: DATA.system.systemUptime,
                        costSavings: '$4,275',
                        healthScore: DATA.system.healthScore,
                        sensorCount: DATA.sensors.length,
                        alertCount: DATA.alerts.length,
                        valveCount: DATA.valves.length,
                        lastMaintenance: DATA.system.lastMaintenance,
                        period,
                        generatedAt: new Date().toISOString(),
                        metricsHistory: DB.getMetricsHistory(50)
                    };
                    // Support both short keys ('7d') and legacy long strings ('Last Week')
                    if (period === '7d' || period === 'Last Week') {
                        rd.waterSaved = 18500; rd.uptime = '99.2%'; rd.costSavings = '$28,450';
                    } else if (period === '30d' || period === 'Last Month') {
                        rd.waterSaved = 85200; rd.uptime = '99.8%'; rd.costSavings = '$124,500';
                    }
                    return res.end(JSON.stringify(rd));
                }
                default:
                    // /api/history/:sensorId
                    const histMatch = pathname.match(/^\/api\/history\/(.+)$/);
                    if (histMatch) {
                        const hist = DB.getFullHistory(histMatch[1], 200);
                        return res.end(JSON.stringify(hist));
                    }
                    res.statusCode = 404; return res.end(JSON.stringify({ error: 'Not found' }));
            }
        }

        if (req.method === 'POST') {
            let body = '';
            req.on('data', c => body += c.toString());
            req.on('end', () => {
                try {
                    const payload = body ? JSON.parse(body) : {};

                    // Alert acknowledge
                    const ackMatch = req.url.match(/^\/api\/alerts\/(\d+)\/acknowledge$/);
                    if (ackMatch) {
                        const alertId = parseInt(ackMatch[1]);
                        const alert = DATA.alerts.find(a => a.id === alertId);
                        if (alert) {
                            DB.acknowledgeAlert(alertId);
                            alert.acknowledged = true;
                            // Clear leak if linked sensor
                            if (alert.sensor_id || alert.sensorId) {
                                const s = DATA.sensors.find(x => x.id === (alert.sensor_id || alert.sensorId));
                                if (s) { s.leaking = false; s.leakSeverity = 0; DB.upsertSensor({ id: s.id, location: s.location, zone: s.zone, pressure: s.pressure, flow: s.flow, temperature: s.temperature, status: s.status, battery: s.battery, health: s.health, leaking: false, leak_severity: 0 }); }
                            }
                            DATA.alerts = DB.getAlerts(20);
                            // Sync alert ack to Supabase
                            SupabaseSync.acknowledgeAlert(alertId);
                            return res.end(JSON.stringify({ success: true, alert }));
                        }
                        res.statusCode = 404; return res.end(JSON.stringify({ error: 'Alert not found' }));
                    }

                    // Valve toggle
                    if (req.url === '/api/valves/toggle') {
                        const valve = DATA.valves.find(v => v.id === payload.id);
                        if (valve) {
                            valve.status = valve.status === 'open' ? 'closed' : 'open';
                            valve.lastOperation = 'Just now';
                            DB.upsertValve({ id: valve.id, location: valve.location, zone: valve.zone, status: valve.status, last_operation: 'Just now' });
                            // Clear leaks if re-opening
                            if (valve.status === 'open') {
                                (VALVE_ZONE_MAP[valve.id] || []).forEach(sid => {
                                    const s = DATA.sensors.find(x => x.id === sid);
                                    if (s) { s.leaking = false; s.leakSeverity = 0; }
                                });
                            }
                            Data_insertAlert({ id: Date.now(), type: 'info', message: `Valve ${valve.id} (${valve.location}) ${valve.status} by operator`, sensorId: null, timestamp: new Date().toISOString() });
                            // Sync valve state to Supabase
                            SupabaseSync.syncValves(DATA.valves);
                            return res.end(JSON.stringify({ success: true, valve }));
                        }
                        res.statusCode = 404; return res.end(JSON.stringify({ error: 'Valve not found' }));
                    }

                    // Emergency shutoff
                    if (req.url === '/api/system/emergency-shutoff') {
                        DATA.valves.forEach(v => { v.status = 'closed'; v.lastOperation = 'Emergency Shutoff'; DB.upsertValve({ id: v.id, location: v.location, zone: v.zone, status: 'closed', last_operation: 'Emergency Shutoff' }); });
                        Data_insertAlert({ id: Date.now(), type: 'critical', message: 'EMERGENCY SHUTOFF INITIATED — ALL VALVES CLOSED', sensorId: null, timestamp: new Date().toISOString() });
                        return res.end(JSON.stringify({ success: true }));
                    }

                    // System reset
                    if (req.url === '/api/system/reset') {
                        DATA.valves.forEach(v => { if (!v.id.includes('Relief')) { v.status = 'open'; v.lastOperation = 'System Reset'; DB.upsertValve({ id: v.id, location: v.location, zone: v.zone, status: 'open', last_operation: 'System Reset' }); } });
                        DATA.sensors.forEach(s => { s.leaking = false; s.leakSeverity = 0; });
                        Data_insertAlert({ id: Date.now(), type: 'info', message: 'System reset — main valves opened, leaks cleared', sensorId: null, timestamp: new Date().toISOString() });
                        return res.end(JSON.stringify({ success: true }));
                    }

                    // Add new sensor
                    if (req.url === '/api/sensors' && req.method === 'POST') {
                        const { id, location, zone, pressure, flow, temperature } = payload;

                        // Validate required fields
                        if (!id || !location || !zone) {
                            res.statusCode = 400;
                            return res.end(JSON.stringify({ error: 'id, location and zone are required' }));
                        }
                        // Sanitise ID (uppercase, alphanumeric)
                        const sensorId = String(id).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
                        if (!sensorId) {
                            res.statusCode = 400;
                            return res.end(JSON.stringify({ error: 'Invalid sensor ID' }));
                        }
                        // Check duplicate
                        if (DATA.sensors.find(s => s.id === sensorId)) {
                            res.statusCode = 409;
                            return res.end(JSON.stringify({ error: `Sensor ${sensorId} already exists` }));
                        }

                        const initPressure = parseFloat(pressure) || 45.0;
                        const initFlow = parseFloat(flow) || 110.0;
                        const initTemperature = parseFloat(temperature) || 22.0;
                        const validZones = ['A', 'B', 'C'];
                        const sensorZone = validZones.includes(String(zone).toUpperCase())
                            ? String(zone).toUpperCase() : 'A';

                        // Build new sensor object
                        const newSensor = {
                            id: sensorId, location: String(location).slice(0, 60),
                            zone: sensorZone,
                            pressure: initPressure, flow: initFlow, temperature: initTemperature,
                            status: 'normal', battery: 100.0, health: 'good',
                            leaking: false, leakSeverity: 0,
                            history: Array.from({ length: 12 }, (_, i) =>
                                parseFloat((initPressure + (Math.random() - 0.5) * 2).toFixed(1)))
                        };

                        // Add baseline for physics simulation
                        SENSOR_BASELINE[sensorId] = {
                            pressure: initPressure, flow: initFlow, temperature: initTemperature
                        };

                        // Persist to DB
                        DB.upsertSensor({
                            id: newSensor.id, location: newSensor.location, zone: newSensor.zone,
                            pressure: newSensor.pressure, flow: newSensor.flow,
                            temperature: newSensor.temperature, status: newSensor.status,
                            battery: newSensor.battery, health: newSensor.health,
                            leaking: false, leak_severity: 0
                        });
                        // Seed history in DB
                        newSensor.history.forEach(p =>
                            DB.saveReading(sensorId, p, newSensor.flow, newSensor.temperature)
                        );

                        // Add to in-memory state
                        DATA.sensors.push(newSensor);

                        // Register in VALVE_ZONE_MAP so valve close/open affects this sensor
                        const zoneValveId = { A: 'V001', B: 'V002', C: 'V003' }[sensorZone];
                        if (zoneValveId) {
                            if (!VALVE_ZONE_MAP[zoneValveId]) VALVE_ZONE_MAP[zoneValveId] = [];
                            VALVE_ZONE_MAP[zoneValveId].push(sensorId);
                        }

                        // Update system metrics from actual sensor count
                        DATA.system.totalPipelines = DATA.sensors.length + 6;
                        DATA.system.activeSensors = DATA.sensors.filter(s => s.status !== 'critical').length;

                        Data_insertAlert({
                            id: Date.now(), type: 'info',
                            message: `New sensor ${sensorId} added at ${newSensor.location} (Zone ${sensorZone})`,
                            sensorId: sensorId, timestamp: new Date().toISOString()
                        });

                        // Sync new sensor to Supabase
                        SupabaseSync.upsertSensor(newSensor);

                        console.log(`[API] Sensor ${sensorId} added at ${newSensor.location}`);
                        return res.end(JSON.stringify({ success: true, sensor: newSensor }));
                    }

                    // Delete sensor
                    const delMatch = req.url.match(/^\/api\/sensors\/([A-Z0-9_-]+)\/delete$/i);
                    if (delMatch) {
                        const delId = delMatch[1].toUpperCase();
                        const idx = DATA.sensors.findIndex(s => s.id === delId);
                        if (idx === -1) {
                            res.statusCode = 404;
                            return res.end(JSON.stringify({ error: 'Sensor not found' }));
                        }
                        DATA.sensors.splice(idx, 1);
                        delete SENSOR_BASELINE[delId];
                        // Remove from DB
                        try { DB.db.prepare('DELETE FROM sensors WHERE id = ?').run(delId); } catch (e) { }
                        try { DB.db.prepare('DELETE FROM sensor_readings WHERE sensor_id = ?').run(delId); } catch (e) { }
                        Data_insertAlert({
                            id: Date.now(), type: 'info',
                            message: `Sensor ${delId} removed from system`,
                            sensorId: null, timestamp: new Date().toISOString()
                        });
                        // Sync deletion to Supabase
                        SupabaseSync.deleteSensor(delId);
                        return res.end(JSON.stringify({ success: true, id: delId }));
                    }

                    // Save settings

                    if (req.url === '/api/settings') {
                        DATA.settings = { ...DATA.settings, ...payload };
                        DB.saveSettings(DATA.settings);
                        // Sync settings to Supabase
                        SupabaseSync.syncSettings(DATA.settings);
                        return res.end(JSON.stringify({ success: true, settings: DATA.settings }));
                    }

                    res.statusCode = 404; return res.end(JSON.stringify({ error: 'Not found' }));
                } catch (e) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
            });
            return;
        }
    }

    // Static files
    const filePath = req.url === '/' ? path.join(__dirname, 'index.html') : path.join(__dirname, req.url.split('?')[0]);
    const mimeType = MIME_TYPES[path.extname(filePath)] || 'application/octet-stream';
    fs.readFile(filePath, (err, content) => {
        if (err) { res.writeHead(err.code === 'ENOENT' ? 404 : 500); res.end(err.code === 'ENOENT' ? '404 Not Found' : 'Server Error'); }
        else { res.writeHead(200, { 'Content-Type': mimeType }); res.end(content, 'utf-8'); }
    });
});

server.listen(PORT, () => {
    console.log(`[Server] Running at http://localhost:${PORT}/`);
    console.log(`[DB]     Database file: pipeline.db`);
});

// Graceful shutdown — flush final state to DB
process.on('SIGINT', () => {
    console.log('\n[Server] Shutting down — saving final state...');
    DB.saveSensorBatch(DATA.sensors.map(s => ({
        id: s.id, location: s.location, zone: s.zone,
        pressure: s.pressure, flow: s.flow, temperature: s.temperature,
        status: s.status, battery: s.battery, health: s.health,
        leaking: s.leaking, leak_severity: s.leakSeverity
    })));
    DB.saveSystemMetrics(DATA.system);
    console.log('[Server] State saved. Goodbye.');
    process.exit(0);
});
