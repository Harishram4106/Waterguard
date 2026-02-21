// ================================================================
// WaterGuard IoT — Full Pipeline Simulation
// Architecture: DataLayer | UILayer | ChartLayer | EventLayer
// ================================================================

class PipelineMonitoringSystem {

  constructor() {
    this.state = { sensors: [], valves: [], alerts: [], analytics: {}, settings: {}, systemMetrics: {} };
    this.previousState = {};
    this.charts = {};
    this.isFetching = false;
    this.lastUpdateTime = null;
    this.timerInterval = null;
    this.pollInterval = null;
    this.knownAlertIds = new Set();
    this.currentFilter = 'all';
    this.modalSensorId = null;
    this.UPDATE_INTERVAL = 30000;
    this.init();
  }

  // ==============================================================
  // DATA LAYER
  // ==============================================================

  async fetchWithRetry(endpoint, retries = 3) {
    for (let i = 1; i <= retries; i++) {
      try {
        const res = await fetch(`/api/${endpoint}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        console.warn(`[DataLayer] Attempt ${i} failed: /api/${endpoint} — ${err.message}`);
        if (i < retries) await new Promise(r => setTimeout(r, 2000 * i));
      }
    }
    return null;
  }

  async fetchAllData() {
    if (this.isFetching) return false;
    this.isFetching = true;
    this.showSpinner(true);
    console.log('[RealTime] Fetching all data...');

    const [sensors, valves, alerts, analytics, settings, systemMetrics] = await Promise.all([
      this.fetchWithRetry('sensors'), this.fetchWithRetry('valves'),
      this.fetchWithRetry('alerts'), this.fetchWithRetry('analytics'),
      this.fetchWithRetry('settings'), this.fetchWithRetry('system')
    ]);

    if (!sensors && !valves && !alerts) {
      this.showError('Connection failed — retrying on next cycle. Showing last known data.');
      this.showSpinner(false); this.isFetching = false; return false;
    }

    this.previousState = JSON.parse(JSON.stringify(this.state));
    if (sensors) this.state.sensors = sensors;
    if (valves) this.state.valves = valves;
    if (alerts) this.state.alerts = alerts;
    if (analytics) this.state.analytics = analytics;
    if (settings) this.state.settings = settings;
    if (systemMetrics) this.state.systemMetrics = systemMetrics;

    this.hideError();
    this.lastUpdateTime = Date.now();
    this.showSpinner(false);
    this.isFetching = false;
    return true;
  }

  async postData(endpoint, body = {}) {
    try {
      const res = await fetch(`/api/${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      return await res.json();
    } catch (err) { console.error('[DataLayer] POST failed:', err); return { error: 'Network error' }; }
  }

  hasChanged(key) {
    return JSON.stringify(this.state[key]) !== JSON.stringify(this.previousState[key]);
  }

  // ==============================================================
  // UI LAYER
  // ==============================================================

  flashElement(el) {
    if (!el) return;
    el.classList.remove('flash-update'); void el.offsetWidth;
    el.classList.add('flash-update');
    setTimeout(() => el.classList.remove('flash-update'), 700);
  }

  setTextIfChanged(el, newValue) {
    if (!el) return;
    const str = String(newValue);
    if (el.textContent !== str) { el.textContent = str; this.flashElement(el); }
  }

  // ── Overview Cards ────────────────────────────────────────────
  updateOverviewCards() {
    const m = this.state.systemMetrics;
    // Fall back to live sensor state so counts update immediately after Add Sensor
    const totalPipelines = (m && m.totalPipelines) ? m.totalPipelines : (this.state.sensors.length + 6);
    const activeSensors = (m && m.activeSensors != null) ? m.activeSensors : this.state.sensors.filter(s => s.status !== 'critical').length;
    const currentLeaks = (m && m.currentLeaks != null) ? m.currentLeaks : this.state.sensors.filter(s => s.leaking).length;
    this.setTextIfChanged(document.getElementById('totalPipelines'), totalPipelines);
    this.setTextIfChanged(document.getElementById('activeSensors'), activeSensors);
    this.setTextIfChanged(document.getElementById('currentLeaks'), currentLeaks);
    if (m) {
      this.setTextIfChanged(document.getElementById('waterSaved'), (m.waterSavedToday || 0).toLocaleString());
      this.setTextIfChanged(document.getElementById('systemUptime'), m.systemUptime);
      this.setTextIfChanged(document.getElementById('lastMaintenance'), m.lastMaintenance);
    }
  }

  // ── Health Score Ring ─────────────────────────────────────────
  updateSystemHealth() {
    const m = this.state.systemMetrics;
    if (!m) return;
    const score = m.healthScore || 0;
    this.setTextIfChanged(document.getElementById('healthScore'), `${score}%`);
    const ring = document.getElementById('healthRingFill');
    if (ring) {
      const circum = 2 * Math.PI * 54; // 339.3
      ring.style.strokeDashoffset = circum * (1 - score / 100);
      ring.style.stroke = score > 80 ? 'var(--color-success)' : score > 60 ? 'var(--color-warning)' : 'var(--color-error)';
    }
    // Zone badges
    const zs = m.zoneStatus || {};
    ['A', 'B', 'C'].forEach(z => {
      const el = document.getElementById(`zone${z}Status`);
      if (!el) return;
      const st = zs[z] || 'normal';
      el.className = `zone-badge zone-badge--${st}`;
      el.textContent = `Zone ${z} · ${st.charAt(0).toUpperCase() + st.slice(1)}`;
    });
  }

  // ── Pipeline Nodes & Animated Connections ─────────────────────
  updatePipelineNodes() {
    const map = document.querySelector('.pipeline-network');
    const dynamicPipeLinesSvg = document.getElementById('dynamicPipeLines');
    if (!map || !dynamicPipeLinesSvg) return;

    // Update pipeline sensor count badge
    const pipelineSensorCountEl = document.getElementById('pipelineSensorCount');
    if (pipelineSensorCountEl) {
      this.setTextIfChanged(pipelineSensorCountEl, this.state.sensors.length);
    }

    // Define placement slots for dynamically added sensors per zone
    const zoneSlots = {
      'A': [{ top: '20%', left: '15%' }, { top: '30%', left: '10%' }, { top: '40%', left: '15%' }],
      'B': [{ top: '20%', left: '45%' }, { top: '30%', left: '40%' }, { top: '40%', left: '45%' }],
      'C': [{ top: '20%', left: '75%' }, { top: '30%', left: '70%' }, { top: '40%', left: '75%' }],
      'D': [{ top: '60%', left: '15%' }, { top: '70%', left: '10%' }, { top: '80%', left: '15%' }], // Example for more zones
      'E': [{ top: '60%', left: '45%' }, { top: '70%', left: '40%' }, { top: '80%', left: '45%' }],
      'F': [{ top: '60%', left: '75%' }, { top: '70%', left: '70%' }, { top: '80%', left: '75%' }],
    };
    const zoneSlotIndices = { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0 };

    const knownOriginals = new Set(['P001', 'P002', 'P003', 'P004', 'P005', 'P006']);
    const currentSensorIds = new Set(this.state.sensors.map(s => s.id));

    // --- Remove orphaned nodes and their SVG lines ---
    document.querySelectorAll('.pipeline-node[data-sensor]').forEach(node => {
      const sensorId = node.dataset.sensor;
      if (!currentSensorIds.has(sensorId) && !knownOriginals.has(sensorId)) {
        node.remove();
        document.querySelectorAll(`.dynamic-pipe-line[data-from="${sensorId}"], .dynamic-pipe-line[data-to="${sensorId}"]`).forEach(line => line.remove());
      }
    });

    this.state.sensors.forEach(sensor => {
      let node = document.querySelector(`.pipeline-node[data-sensor="${sensor.id}"]`);
      const isOriginal = knownOriginals.has(sensor.id);

      if (node) {
        // Update existing node
        node.classList.remove('pipeline-node--normal', 'pipeline-node--warning', 'pipeline-node--critical', 'pipeline-node--offline');
        node.classList.add(`pipeline-node--${sensor.status}`);
        const pLabel = node.querySelector('.node-pressure');
        if (pLabel) pLabel.textContent = `${sensor.pressure.toFixed(0)} PSI`;
        const deleteBtn = node.querySelector('.delete-sensor-btn');
        if (deleteBtn) deleteBtn.style.display = isOriginal ? 'none' : 'block'; // Hide delete for original nodes
      } else {
        // Dynamically inject new node if not in original HTML and not an original sensor
        if (!isOriginal) {
          const zone = sensor.zone || 'A'; // Default to Zone A if not specified
          const slot = zoneSlots[zone] ? zoneSlots[zone][zoneSlotIndices[zone]++ % zoneSlots[zone].length] : { top: '50%', left: '50%' };

          node = document.createElement('div');
          node.className = `pipeline-node pipeline-node--${sensor.status}`;
          node.dataset.sensor = sensor.id;
          node.style.top = slot.top;
          node.style.left = slot.left;
          node.innerHTML = `
            <div class="node-label">${sensor.id}</div>
            <div class="node-pressure">${sensor.pressure.toFixed(0)} PSI</div>
            <button class="delete-sensor-btn" title="Delete Sensor" onclick="window.system.deleteSensor('${sensor.id}')">×</button>
          `;
          node.title = `${sensor.id} — ${sensor.location} (Zone ${sensor.zone})`;
          map.appendChild(node);
        }
      }
    });

    this.updatePipelineConnections();
  }

  updatePipelineConnections() {
    const zoneValveMap = { 'V001': 'A', 'V002': 'B', 'V003': 'C' };
    const closedZones = new Set();
    this.state.valves.forEach(v => { if (v.status === 'closed' && zoneValveMap[v.id]) closedZones.add(zoneValveMap[v.id]); });
    const zoneWorst = { A: 'normal', B: 'normal', C: 'normal' };
    this.state.sensors.forEach(s => {
      if (!s.zone) return;
      if (s.status === 'critical' && zoneWorst[s.zone] !== 'critical') zoneWorst[s.zone] = 'critical';
      else if (s.status === 'warning' && zoneWorst[s.zone] === 'normal') zoneWorst[s.zone] = 'warning';
    });
    document.querySelectorAll('.pipe-segment').forEach(seg => {
      const zone = seg.dataset.zone;
      if (!zone) return;
      if (closedZones.has(zone)) { seg.className.baseVal = 'pipe-segment pipe-segment--stopped'; return; }
      const st = zoneWorst[zone];
      seg.className.baseVal = `pipe-segment pipe-segment--${st === 'normal' ? 'flowing' : st === 'warning' ? 'warning' : 'critical'}`;
    });

    // Update dynamic SVG connections for newly added sensors
    const dynamicPipeLinesSvg = document.getElementById('dynamicPipeLines');
    if (!dynamicPipeLinesSvg) return;

    // Clear existing dynamic lines
    dynamicPipeLinesSvg.innerHTML = '';

    // Define connections for dynamic sensors (e.g., connect to a central node or other sensors in the same zone)
    // This is a simplified example; a more complex logic might be needed based on actual pipeline topology
    const centralNodes = { 'A': 'P001', 'B': 'P002', 'C': 'P003' }; // Example central nodes for each zone

    this.state.sensors.forEach(sensor => {
      const isOriginal = ['P001', 'P002', 'P003', 'P004', 'P005', 'P006'].includes(sensor.id);
      if (!isOriginal) {
        const fromNode = document.querySelector(`.pipeline-node[data-sensor="${sensor.id}"]`);
        const toNodeId = centralNodes[sensor.zone] || 'P001'; // Connect to central node of its zone, or P001
        const toNode = document.querySelector(`.pipeline-node[data-sensor="${toNodeId}"]`);

        if (fromNode && toNode) {
          const fromRect = fromNode.getBoundingClientRect();
          const toRect = toNode.getBoundingClientRect();
          const mapRect = fromNode.closest('.pipeline-network').getBoundingClientRect();

          const x1 = fromRect.left + fromRect.width / 2 - mapRect.left;
          const y1 = fromRect.top + fromRect.height / 2 - mapRect.top;
          const x2 = toRect.left + toRect.width / 2 - mapRect.left;
          const y2 = toRect.top + toRect.height / 2 - mapRect.top;

          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('x1', x1);
          line.setAttribute('y1', y1);
          line.setAttribute('x2', x2);
          line.setAttribute('y2', y2);
          line.setAttribute('stroke', 'var(--color-text-secondary)');
          line.setAttribute('stroke-width', '2');
          line.setAttribute('class', 'dynamic-pipe-line');
          line.setAttribute('data-from', sensor.id);
          line.setAttribute('data-to', toNodeId);
          dynamicPipeLinesSvg.appendChild(line);
        }
      }
    });
  }

  // ── Sensor Cards ──────────────────────────────────────────────
  updateSensors() {
    const grid = document.getElementById('sensorsGrid');
    if (!grid) return;
    const existing = {};
    grid.querySelectorAll('.sensor-card[data-sensor-id]').forEach(c => { existing[c.dataset.sensorId] = c; });

    // --- FIX 1: Remove orphaned cards for sensors no longer in state ---
    const liveIds = new Set(this.state.sensors.map(s => s.id));
    Object.keys(existing).forEach(id => {
      if (!liveIds.has(id)) existing[id].remove();
    });

    this.state.sensors.forEach((sensor, idx) => {
      const prev = (this.previousState.sensors || [])[idx];
      let card = existing[sensor.id];

      if (!card) {
        card = document.createElement('div');
        card.className = 'sensor-card'; card.dataset.sensorId = sensor.id;
        card.innerHTML = this._sensorCardHTML(sensor);
        card.querySelector('.sensor-card__id')?.addEventListener('click', () => this.openSensorModal(sensor.id));
        grid.appendChild(card); return;
      }

      // Status badge
      const statusEl = card.querySelector('.status');
      if (statusEl && (!prev || prev.status !== sensor.status)) {
        statusEl.className = `status status--${sensor.status}`;
        statusEl.textContent = sensor.status; this.flashElement(statusEl);
      }

      // Reading values with trend arrows
      const readings = card.querySelectorAll('.reading__value');
      if (readings.length >= 3) {
        if (!prev || prev.pressure !== sensor.pressure) { readings[0].textContent = sensor.pressure.toFixed(1); this.flashElement(readings[0]); }
        if (!prev || prev.flow !== sensor.flow) { readings[1].textContent = sensor.flow.toFixed(1); this.flashElement(readings[1]); }
        if (!prev || prev.temperature !== sensor.temperature) { readings[2].textContent = sensor.temperature.toFixed(1); this.flashElement(readings[2]); }
      }

      // Trend arrow
      const trendEl = card.querySelector('.sensor-trend');
      if (trendEl) {
        const hist = sensor.history || [];
        const trend = hist.length >= 2 ? (hist[hist.length - 1] > hist[hist.length - 2] ? '↑' : hist[hist.length - 1] < hist[hist.length - 2] ? '↓' : '→') : '→';
        trendEl.textContent = trend;
        trendEl.className = `sensor-trend ${trend === '↑' ? 'trend-up' : trend === '↓' ? 'trend-down' : 'trend-stable'}`;
      }

      // Battery bar
      const battFill = card.querySelector('.battery-bar__fill');
      if (battFill) battFill.style.width = `${sensor.battery}%`;
      const battLabel = card.querySelector('.battery-label');
      if (battLabel) battLabel.textContent = `${Math.round(sensor.battery)}%`;

      // Health badge
      const healthEl = card.querySelector('.health-badge');
      if (healthEl && (!prev || prev.health !== sensor.health)) {
        healthEl.className = `health-badge health-badge--${sensor.health}`;
        healthEl.textContent = sensor.health;
      }

      // Leak indicator
      const leakEl = card.querySelector('.leak-indicator');
      if (leakEl) leakEl.style.display = sensor.leaking ? 'inline-flex' : 'none';
    });
  }

  _sensorCardHTML(s) {
    const hist = s.history || [];
    const trend = hist.length >= 2 ? (hist[hist.length - 1] > hist[hist.length - 2] ? '↑' : hist[hist.length - 1] < hist[hist.length - 2] ? '↓' : '→') : '→';
    const trendClass = trend === '↑' ? 'trend-up' : trend === '↓' ? 'trend-down' : 'trend-stable';
    return `
      <div class="sensor-card__header">
        <div style="display:flex;align-items:center;gap:8px">
          <div class="sensor-card__id" style="cursor:pointer;text-decoration:underline dotted" title="Click for details">${s.id}</div>
          <span class="sensor-trend ${trendClass}">${trend}</span>
          <span class="leak-indicator" style="display:${s.leaking ? 'inline-flex' : 'none'}">💧 Leak</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="health-badge health-badge--${s.health}">${s.health}</span>
          <div class="status status--${s.status}">${s.status}</div>
        </div>
      </div>
      <div class="sensor-card__location">${s.location}</div>
      <div class="sensor-readings">
        <div class="reading"><div class="reading__value">${s.pressure.toFixed(1)}</div><div class="reading__label">PSI</div></div>
        <div class="reading"><div class="reading__value">${s.flow.toFixed(1)}</div><div class="reading__label">GPM</div></div>
        <div class="reading"><div class="reading__value">${s.temperature.toFixed(1)}</div><div class="reading__label">°C</div></div>
      </div>
      <div class="sensor-battery">
        <div style="display:flex;justify-content:space-between;font-size:0.75rem;color:var(--color-text-secondary);margin-bottom:4px">
          <span>Battery</span><span class="battery-label">${Math.round(s.battery)}%</span>
        </div>
        <div class="battery-bar"><div class="battery-bar__fill ${s.battery > 50 ? '' : 'battery-bar__fill--low'}" style="width:${s.battery}%"></div></div>
      </div>
    `;
  }

  // ── Valves ────────────────────────────────────────────────────
  updateValves(disableButtons = false) {
    const grid = document.getElementById('valvesGrid');
    if (!grid) return;
    const existing = {};
    grid.querySelectorAll('.valve-card[data-valve-id]').forEach(c => { existing[c.dataset.valveId] = c; });

    this.state.valves.forEach((valve, idx) => {
      const prev = (this.previousState.valves || [])[idx];
      let card = existing[valve.id];
      if (!card || !prev || prev.status !== valve.status) {
        if (!card) { card = document.createElement('div'); card.dataset.valveId = valve.id; grid.appendChild(card); }
        card.className = `valve-card ${valve.status === 'closed' ? 'valve-card--closed' : ''}`;
        card.dataset.valveId = valve.id;
        card.innerHTML = this._valveCardHTML(valve, disableButtons);
        if (prev && prev.status !== valve.status) this.flashElement(card.querySelector('.status'));
        return;
      }
      const btn = card.querySelector('button'); if (btn) btn.disabled = disableButtons;
      const lastOpEl = card.querySelector('.valve-last-op');
      if (lastOpEl) this.setTextIfChanged(lastOpEl, `Last Op: ${valve.lastOperation}`);
    });
  }

  _valveCardHTML(v, disabled = false) {
    const isOpen = v.status === 'open';
    return `
      <div style="display:flex;justify-content:space-between;margin-bottom:1rem;align-items:center">
        <div>
          <div style="font-weight:700;font-size:1.1rem">${v.id}</div>
          <div style="font-size:0.8rem;color:var(--color-text-secondary)">${v.zone ? `Zone ${v.zone}` : ''}</div>
        </div>
        <span class="status status--${isOpen ? 'normal' : 'critical'}">${v.status.toUpperCase()}</span>
      </div>
      <p style="color:var(--color-text-secondary);margin-bottom:0.5rem">${v.location}</p>
      <p class="valve-last-op" style="font-size:0.85rem;color:var(--color-text-secondary);margin-bottom:1.5rem">Last Op: ${v.lastOperation}</p>
      <button class="btn ${isOpen ? 'btn--warn' : 'btn--primary'}" style="width:100%" ${disabled ? 'disabled' : ''} onclick="window.system.toggleValve('${v.id}')">
        ${isOpen ? '🔴 Close Valve' : '🟢 Open Valve'}
      </button>`;
  }

  // ── Alerts ────────────────────────────────────────────────────
  updateAlerts(filter) {
    if (filter !== undefined) this.currentFilter = filter;
    if (this.state.alerts.length > 20) this.state.alerts = this.state.alerts.slice(0, 20);

    const newAlerts = this.state.alerts.filter(a => !this.knownAlertIds.has(a.id));
    newAlerts.forEach(a => this.knownAlertIds.add(a.id));

    // --- FIX 4: Prune knownAlertIds to only live alert IDs (no accumulation) ---
    const liveAlertIds = new Set(this.state.alerts.map(a => a.id));
    this.knownAlertIds.forEach(id => { if (!liveAlertIds.has(id)) this.knownAlertIds.delete(id); });

    const activeCount = this.state.alerts.filter(a => !a.acknowledged && (a.type === 'critical' || a.type === 'warning')).length;
    const criticalCount = this.state.alerts.filter(a => a.type === 'critical').length;
    const warningCount = this.state.alerts.filter(a => a.type === 'warning').length;
    const infoCount = this.state.alerts.filter(a => a.type === 'info').length;
    const ackedCount = this.state.alerts.filter(a => a.acknowledged).length;

    const badge = document.querySelector('.alert-count');
    if (badge) this.setTextIfChanged(badge, `${activeCount} Active`);

    // Summary bar
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('summaryActive', activeCount);
    set('summaryCritical', criticalCount);
    set('summaryWarning', warningCount);
    set('summaryInfo', infoCount);
    set('summaryAcked', ackedCount);

    // Dashboard preview (top 5)
    const dashAlerts = document.getElementById('liveAlerts');
    if (dashAlerts && (newAlerts.length > 0 || dashAlerts.children.length === 0)) {
      dashAlerts.innerHTML = '';
      this.state.alerts.slice(0, 5).forEach(a => dashAlerts.appendChild(this.createAlertElement(a, false)));
    }

    // Full list
    const listAlerts = document.getElementById('alertsList');
    if (listAlerts) {
      if (newAlerts.length > 0 && listAlerts.children.length > 0) {
        newAlerts.forEach(alert => {
          if (this.currentFilter !== 'all' && alert.type !== this.currentFilter) return;
          listAlerts.insertBefore(this.createAlertElement(alert, true), listAlerts.firstChild);
          while (listAlerts.children.length > 20) listAlerts.removeChild(listAlerts.lastChild);
        });
      } else {
        listAlerts.innerHTML = '';
        const filtered = this.currentFilter === 'all' ? this.state.alerts : this.state.alerts.filter(a => a.type === this.currentFilter);
        filtered.forEach(a => listAlerts.appendChild(this.createAlertElement(a, false)));
      }
    }
  }

  createAlertElement(alert, isNew = false) {
    const div = document.createElement('div');
    div.className = `alert-item alert-item--${alert.type}${isNew ? ' alert-new' : ''}${alert.acknowledged ? ' alert-item--acknowledged' : ''}`;
    div.dataset.alertId = alert.id;
    div.innerHTML = `
      <div class="alert-item__body">
        <div class="alert-item__message">${alert.message}</div>
        <div class="alert-item__time">${this.formatTime(alert.timestamp)}</div>
      </div>
      <div class="alert-item__actions">
        ${!alert.acknowledged
        ? `<button class="btn btn--sm ack-btn" onclick="window.system.acknowledgeAlert(${alert.id})">✓ Ack</button>`
        : `<span class="ack-badge">✓ Acknowledged</span>`}
      </div>`;
    if (isNew) setTimeout(() => div.classList.remove('alert-new'), 600);
    return div;
  }

  // ── Analytics (Leak Events) ───────────────────────────────────
  updateAnalytics() {
    const container = document.getElementById('leakEvents');
    if (!container || !this.state.analytics.leakEvents) return;
    if (!this.hasChanged('analytics')) return;
    container.innerHTML = '';
    this.state.analytics.leakEvents.forEach(event => {
      const div = document.createElement('div');
      div.className = `leak-event ${event.acknowledged ? 'leak-event--ack' : ''}`;
      div.style.cssText = 'padding:1rem;border-bottom:1px solid var(--border-color)';
      div.innerHTML = `
        <div style="display:flex;justify-content:space-between;color:var(--color-warning)">
          <strong>${event.severity} Severity Leak</strong><span>${event.time}</span>
        </div>
        <div style="color:var(--color-text-secondary);margin-top:0.25rem">📍 ${event.location}</div>
        ${event.acknowledged ? '<span class="ack-badge">✓ Acknowledged</span>' : ''}`;
      container.appendChild(div);
    });
  }

  // ── Reports ───────────────────────────────────────────────────
  updateReports() {
    const m = this.state.systemMetrics;
    if (!m) return;
    this.setTextIfChanged(document.getElementById('reportWaterSaved'), `${(m.waterSavedToday || 0).toLocaleString()} gallons`);
    this.setTextIfChanged(document.getElementById('reportUptime'), m.systemUptime || '--');
    this.setTextIfChanged(document.getElementById('reportHealthScore'), `${m.healthScore || 0}%`);

    // Update health score bar width
    const hbar = document.getElementById('healthScoreBar');
    if (hbar) hbar.style.width = `${m.healthScore || 0}%`;

    // Report detail row
    const set = (id, v) => { const el = document.getElementById(id); if (el) this.setTextIfChanged(el, v); };
    set('rptSensorCount', this.state.sensors.length);
    set('rptAlertCount', this.state.alerts.length);
    set('rptValveCount', this.state.valves.length);
    set('rptLastMaintenance', m.lastMaintenance || '--');

    // Wire generate report button to same handler as before
    const genBtn = document.getElementById('generateReportBtn');
    if (genBtn && !genBtn._bound) {
      genBtn._bound = true;
      genBtn.addEventListener('click', () => this.handleGenerateReport());
    }
  }

  // ── Settings ──────────────────────────────────────────────────
  updateSettings() {
    const s = this.state.settings; if (!s) return;
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (!el || el === document.activeElement) return;
      if (el.type === 'checkbox') el.checked = !!val; else if (el.value !== String(val)) el.value = val;
    };
    set('pressureMin', s.pressureMin); set('pressureMax', s.pressureMax);
    set('flowMin', s.flowMin); set('flowMax', s.flowMax);
    set('emailNotif', s.emailNotifications); set('smsAlerts', s.smsAlerts); set('pushNotif', s.pushNotifications);
    set('leakThreshold', s.leakThreshold); set('criticalThreshold', s.criticalThreshold);
  }

  // ── Spinner / Error ───────────────────────────────────────────
  showSpinner(v) {
    const dot = document.getElementById('loadingDot'); if (dot) dot.classList.toggle('loading-dot--active', v);
    if (v) this.updateValves(true);
  }
  showError(msg) { const b = document.getElementById('errorBanner'); if (!b) return; b.querySelector('#errorMsg').textContent = msg; b.style.display = 'flex'; }
  hideError() { const b = document.getElementById('errorBanner'); if (b) b.style.display = 'none'; }

  // ── Last Updated timer ────────────────────────────────────────
  startLastUpdatedTimer() {
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      const el = document.getElementById('lastUpdated');
      if (!el || !this.lastUpdateTime) return;
      el.textContent = `Last updated: ${Math.floor((Date.now() - this.lastUpdateTime) / 1000)}s ago`;
    }, 1000);
  }

  // ==============================================================
  // SENSOR MODAL
  // ==============================================================

  openSensorModal(sensorId) {
    const sensor = this.state.sensors.find(s => s.id === sensorId);
    if (!sensor) return;
    this.modalSensorId = sensorId;

    document.getElementById('modalSensorId').textContent = `${sensor.id} — ${sensor.location}`;
    document.getElementById('modalStatus').textContent = sensor.status;
    document.getElementById('modalStatus').className = `status status--${sensor.status}`;
    document.getElementById('modalZone').textContent = `Zone ${sensor.zone}`;
    document.getElementById('modalPressure').textContent = `${sensor.pressure.toFixed(1)} PSI`;
    document.getElementById('modalFlow').textContent = `${sensor.flow.toFixed(1)} GPM`;
    document.getElementById('modalTemp').textContent = `${sensor.temperature.toFixed(1)} °C`;
    document.getElementById('modalBattery').textContent = `${Math.round(sensor.battery)}%`;
    document.getElementById('modalHealth').textContent = sensor.health;
    document.getElementById('modalHealth').className = `health-badge health-badge--${sensor.health}`;
    document.getElementById('modalLeaking').textContent = sensor.leaking ? `💧 Active — ${Math.round(sensor.leakSeverity * 100)}% severity` : '✓ None detected';
    document.getElementById('modalLeaking').style.color = sensor.leaking ? 'var(--color-warning)' : 'var(--color-success)';

    // Battery fill in modal
    const bf = document.getElementById('modalBatteryFill');
    if (bf) { bf.style.width = `${sensor.battery}%`; bf.className = `battery-bar__fill ${sensor.battery < 20 ? 'battery-bar__fill--low' : ''}`; }

    document.getElementById('sensorModal').style.display = 'flex';

    // Mini chart
    this._renderModalChart(sensor);
  }

  _renderModalChart(sensor) {
    const ctx = document.getElementById('sensorModalChart');
    if (!ctx) return;
    const hist = sensor.history || [];
    const labels = hist.map((_, i) => `-${hist.length - 1 - i}m`);

    if (this.charts.modal) {
      this.charts.modal.data.labels = labels;
      this.charts.modal.data.datasets[0].data = hist;
      this.charts.modal.update('active');
    } else {
      this.charts.modal = new Chart(ctx, {
        type: 'line',
        data: {
          labels,
          datasets: [{
            label: 'Pressure (PSI)', data: hist,
            borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.1)',
            tension: 0.4, fill: true, pointRadius: 3
          }]
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: false } }
        }
      });
    }
  }

  closeSensorModal() {
    document.getElementById('sensorModal').style.display = 'none';
    this.modalSensorId = null;
  }

  // Update modal if it's open
  refreshOpenModal() {
    if (!this.modalSensorId) return;
    const sensor = this.state.sensors.find(s => s.id === this.modalSensorId);
    if (sensor) { this.openSensorModal(sensor.id); }
  }

  // ==============================================================
  // CHART LAYER
  // ==============================================================

  initCharts() { this.initSensorCharts(); this.initAnalyticsCharts(); }

  initSensorCharts() {
    if (!this.state.sensors.length) return;
    const pCtx = document.getElementById('pressureChart');
    if (pCtx && !this.charts.pressure) {
      this.charts.pressure = new Chart(pCtx, {
        type: 'bar',
        data: { labels: this.state.sensors.map(s => s.id), datasets: [{ label: 'Pressure (PSI)', data: this.state.sensors.map(s => s.pressure), backgroundColor: 'rgba(56,189,248,0.5)', borderColor: '#38bdf8', borderWidth: 1 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, animation: { duration: 600 } }
      });
    }
    const fCtx = document.getElementById('flowChart');
    if (fCtx && !this.charts.flow) {
      this.charts.flow = new Chart(fCtx, {
        type: 'line',
        data: { labels: this.state.sensors.map(s => s.id), datasets: [{ label: 'Flow (GPM)', data: this.state.sensors.map(s => s.flow), borderColor: '#10b981', tension: 0.4, fill: false }] },
        options: { responsive: true, maintainAspectRatio: false, animation: { duration: 600 } }
      });
    }
  }

  initAnalyticsCharts() {
    const fmt = this.state.analytics?.pressureFormatted;
    if (!fmt) return;

    // Multi-line sector pressure chart
    const adCtx = document.getElementById('pressureDiffChart');
    if (adCtx && !this.charts.diff) {
      this.charts.diff = new Chart(adCtx, {
        type: 'line',
        data: {
          labels: [...fmt.labels],
          datasets: [
            { label: 'Sector A', data: [...(fmt.sectorA || [])], borderColor: '#38bdf8', tension: 0.4, fill: false },
            { label: 'Sector B', data: [...(fmt.sectorB || [])], borderColor: '#f59e0b', tension: 0.4, fill: false },
            { label: 'Sector C', data: [...(fmt.sectorC || [])], borderColor: '#10b981', tension: 0.4, fill: false }
          ]
        },
        options: { responsive: true, maintainAspectRatio: false, animation: { duration: 600 } }
      });
    }

    // Flow rate horizontal bar chart
    const frCtx = document.getElementById('flowRateChart');
    if (frCtx && !this.charts.flowRate) {
      this.charts.flowRate = new Chart(frCtx, {
        type: 'bar',
        data: {
          labels: this.state.sensors.map(s => s.id),
          datasets: [{
            label: 'Flow Rate (GPM)', data: this.state.sensors.map(s => s.flow),
            backgroundColor: this.state.sensors.map(s => s.status === 'critical' ? 'rgba(239,68,68,0.7)' : s.status === 'warning' ? 'rgba(245,158,11,0.7)' : 'rgba(16,185,129,0.7)'),
            borderColor: this.state.sensors.map(s => s.status === 'critical' ? '#ef4444' : s.status === 'warning' ? '#f59e0b' : '#10b981'), borderWidth: 1
          }]
        },
        options: { responsive: true, maintainAspectRatio: false, indexAxis: 'y', animation: { duration: 600 }, plugins: { legend: { display: false } } }
      });
    }
  }

  updateSensorCharts() {
    // --- FIX 2: Always rebuild labels so added/removed sensors sync immediately ---
    const labels = this.state.sensors.map(s => s.id);
    const pressureData = this.state.sensors.map(s => s.pressure);
    const flowData = this.state.sensors.map(s => s.flow);
    const bgColors = this.state.sensors.map(s => s.status === 'critical' ? 'rgba(244,63,94,0.6)' : s.status === 'warning' ? 'rgba(245,158,11,0.6)' : 'rgba(16,185,129,0.6)');
    const bdColors = this.state.sensors.map(s => s.status === 'critical' ? '#f43f5e' : s.status === 'warning' ? '#f59e0b' : '#10b981');

    if (this.charts.pressure) {
      this.charts.pressure.data.labels = labels;
      this.charts.pressure.data.datasets[0].data = pressureData;
      this.charts.pressure.update('active');
    }
    if (this.charts.flow) {
      this.charts.flow.data.labels = labels;
      this.charts.flow.data.datasets[0].data = flowData;
      this.charts.flow.update('active');
    }
    // --- FIX 3: Fully sync flowRateChart (analytics tab) labels + data + colours ---
    if (this.charts.flowRate) {
      this.charts.flowRate.data.labels = labels;
      this.charts.flowRate.data.datasets[0].data = flowData;
      this.charts.flowRate.data.datasets[0].backgroundColor = bgColors;
      this.charts.flowRate.data.datasets[0].borderColor = bdColors;
      this.charts.flowRate.update('active');
    }
  }

  updateAnalyticsChart() {
    if (!this.charts.diff || !this.state.analytics?.pressureFormatted) return;
    if (!this.hasChanged('analytics')) return;
    const { labels, sectorA, sectorB, sectorC } = this.state.analytics.pressureFormatted;
    this.charts.diff.data.labels = [...labels];
    this.charts.diff.data.datasets[0].data = [...(sectorA || [])];
    this.charts.diff.data.datasets[1].data = [...(sectorB || [])];
    this.charts.diff.data.datasets[2].data = [...(sectorC || [])];
    this.charts.diff.update('active');
  }

  // ==============================================================
  // EVENT LAYER
  // ==============================================================

  setupTabNavigation() {
    const tabs = document.querySelectorAll('.nav__tab');
    const contents = document.querySelectorAll('.tab-content');
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('nav__tab--active')); tab.classList.add('nav__tab--active');
        contents.forEach(c => c.classList.remove('tab-content--active'));
        document.getElementById(tab.dataset.tab)?.classList.add('tab-content--active');
        setTimeout(() => { this.initCharts(); this.updateSensorCharts(); this.updateAnalyticsChart(); }, 100);
      });
    });
  }

  setupEventListeners() {
    // Pipeline node click
    document.addEventListener('click', e => {
      const node = e.target.closest('.pipeline-node');
      if (node) this.openSensorModal(node.dataset.sensor);
    });

    // Sensor card ID click (delegated)
    document.addEventListener('click', e => {
      if (e.target.closest('.sensor-card__id')) {
        const card = e.target.closest('.sensor-card[data-sensor-id]');
        if (card) this.openSensorModal(card.dataset.sensorId);
      }
    });

    // Modal close
    document.getElementById('modalClose')?.addEventListener('click', () => this.closeSensorModal());
    document.getElementById('modalOverlay')?.addEventListener('click', () => this.closeSensorModal());
    document.addEventListener('keydown', e => { if (e.key === 'Escape') this.closeSensorModal(); });

    // Emergency controls
    document.getElementById('emergencyShutoff')?.addEventListener('click', () => this.handleEmergencyShutoff());
    document.getElementById('systemReset')?.addEventListener('click', () => this.handleSystemReset());

    // Settings save
    document.querySelector('.settings-actions .btn--primary')?.addEventListener('click', () => this.saveSettings());

    // Report generate
    document.querySelector('#reports .btn--primary')?.addEventListener('click', () => this.handleGenerateReport());

    // Alert filters
    document.querySelectorAll('.filter-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('filter-btn--active'));
        e.target.classList.add('filter-btn--active');
        this.updateAlerts(e.target.dataset.filter);
      });
    });

    // Export CSV
    document.getElementById('exportCsvBtn')?.addEventListener('click', () => this.exportCSV());

    // Add Sensor modal
    document.getElementById('addSensorBtn')?.addEventListener('click', () => this.openAddSensorModal());
    document.getElementById('addSensorClose')?.addEventListener('click', () => this.closeAddSensorModal());
    document.getElementById('addSensorCancel')?.addEventListener('click', () => this.closeAddSensorModal());
    document.getElementById('addSensorOverlay')?.addEventListener('click', () => this.closeAddSensorModal());
    document.getElementById('addSensorSubmit')?.addEventListener('click', () => this.submitAddSensor());
    // Enter in sensor-id or location fields submits
    ['asSensorId', 'asLocation', 'asPressure', 'asFlow', 'asTemp'].forEach(elId => {
      document.getElementById(elId)?.addEventListener('keydown', e => {
        if (e.key === 'Enter') this.submitAddSensor();
      });
    });

    // Error banner retry
    document.getElementById('retryBtn')?.addEventListener('click', () => this.runUpdateCycle());
    document.getElementById('dismissError')?.addEventListener('click', () => this.hideError());
  }


  // ── Update cycle ──────────────────────────────────────────────
  async runUpdateCycle() {
    const ok = await this.fetchAllData();
    if (!ok) return;
    this.updateOverviewCards();
    this.updateSystemHealth();
    this.updatePipelineNodes();
    this.updateSensors();
    this.updateValves(false);
    this.updateAlerts();
    this.updateAnalytics();
    this.updateSensorCharts();
    this.updateAnalyticsChart();
    this.updateReports();
    this.updateSettings();
    this.refreshOpenModal();
  }

  startRealTimeLoop() {
    this.pollInterval = setInterval(() => this.runUpdateCycle(), this.UPDATE_INTERVAL);
    this.startLastUpdatedTimer();
    console.log(`[RealTime] Update loop started — interval: ${this.UPDATE_INTERVAL / 1000}s`);
  }

  // ==============================================================
  // INIT
  // ==============================================================

  async init() {
    this.setupTabNavigation();
    this.setupEventListeners();
    await this.fetchAllData();

    this.updateOverviewCards();
    this.updateSystemHealth();
    this.updatePipelineNodes();
    this.updateSensors();
    this.updateValves(false);
    this.updateAlerts();
    this.updateAnalytics();
    this.updateReports();
    this.updateSettings();

    this.state.alerts.forEach(a => this.knownAlertIds.add(a.id));

    setTimeout(() => { this.initCharts(); this.updateSensorCharts(); this.updateAnalyticsChart(); }, 250);
    this.startRealTimeLoop();
  }

  // ==============================================================
  // ACTIONS
  // ==============================================================

  async toggleValve(id) {
    this.updateValves(true);
    await this.postData('valves/toggle', { id });
    await this.runUpdateCycle();
  }

  async acknowledgeAlert(alertId) {
    const result = await this.postData(`alerts/${alertId}/acknowledge`);
    if (result?.success) {
      const a = this.state.alerts.find(x => x.id === alertId);
      if (a) a.acknowledged = true;
      this.updateAlerts();
    }
  }

  exportCSV() {
    const a = document.createElement('a');
    a.href = '/api/export/csv';
    a.download = `pipeline_data_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }

  async handleEmergencyShutoff() {
    if (!confirm('⚠️ EMERGENCY SHUTOFF — Close ALL valves immediately?')) return;
    await this.postData('system/emergency-shutoff');
    await this.runUpdateCycle();
    alert('EMERGENCY SHUTOFF EXECUTED — All valves closed.');
  }

  async handleSystemReset() {
    if (!confirm('Reset system to normal operating state?')) return;
    await this.postData('system/reset');
    await this.runUpdateCycle();
  }

  async saveSettings() {
    const gv = id => document.getElementById(id)?.value;
    const gc = id => document.getElementById(id)?.checked ?? false;
    const settings = {
      pressureMin: parseFloat(gv('pressureMin') || 40), pressureMax: parseFloat(gv('pressureMax') || 50),
      flowMin: parseFloat(gv('flowMin') || 100), flowMax: parseFloat(gv('flowMax') || 150),
      leakThreshold: parseFloat(gv('leakThreshold') || 35), criticalThreshold: parseFloat(gv('criticalThreshold') || 25),
      emailNotifications: gc('emailNotif'), smsAlerts: gc('smsAlerts'), pushNotifications: gc('pushNotif')
    };
    const r = await this.postData('settings', settings);
    if (r?.success) { this.state.settings = r.settings; alert('✓ Settings saved!'); }
    else alert('Failed to save settings.');
  }

  async handleGenerateReport() {
    // --- FIX 5: Use #reportPeriod (new select id) with fallback ---
    const select = document.getElementById('reportPeriod') || document.querySelector('#reports select');
    const period = select?.value || '24h';
    const btn = document.getElementById('generateReportBtn') || document.querySelector('#reports .btn--primary');
    const orig = btn?.innerHTML;
    if (btn) { btn.innerHTML = 'Generating…'; btn.disabled = true; }
    try {
      const data = await this.fetchWithRetry(`reports?period=${encodeURIComponent(period)}`);
      if (data) { this.updateReportData(data); await this.generatePDF(data, period); }
    } catch (e) { alert('Failed to generate report.'); }
    finally { if (btn) { btn.innerHTML = orig; btn.disabled = false; } }
  }

  updateReportData(data) {
    // --- FIX 6: Also update healthScore field and bar ---
    this.setTextIfChanged(document.getElementById('reportWaterSaved'), `${(data.waterSaved || 0).toLocaleString()} gallons`);
    this.setTextIfChanged(document.getElementById('reportUptime'), data.uptime || '--');
    this.setTextIfChanged(document.getElementById('reportCostSavings'), data.costSavings || '--');
    if (data.healthScore != null) {
      this.setTextIfChanged(document.getElementById('reportHealthScore'), `${data.healthScore}%`);
      const hbar = document.getElementById('healthScoreBar');
      if (hbar) hbar.style.width = `${data.healthScore}%`;
    }
    // Sync detail row from API response
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null) this.setTextIfChanged(el, v); };
    set('rptSensorCount', data.sensorCount ?? this.state.sensors.length);
    set('rptAlertCount', data.alertCount ?? this.state.alerts.length);
    set('rptValveCount', data.valveCount ?? this.state.valves.length);
    set('rptLastMaintenance', data.lastMaintenance || this.state.systemMetrics?.lastMaintenance || '--');
  }

  async generatePDF(data, period) {
    if (!window.jspdf) { alert('PDF library not loaded.'); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    doc.setFontSize(22); doc.setTextColor(56, 189, 248);
    doc.text('WaterGuard IoT — Pipeline System Report', 20, 20);
    doc.setFontSize(11); doc.setTextColor(100);
    doc.text(`Period: ${period}`, 20, 34);
    doc.text(`Generated: ${new Date().toLocaleString()}`, 20, 40);
    doc.text(`System Health: ${this.state.systemMetrics.healthScore || '--'}%`, 20, 46);
    doc.setDrawColor(200); doc.line(20, 52, 190, 52);

    doc.setFontSize(15); doc.setTextColor(0); doc.text('Key Metrics', 20, 62);
    doc.autoTable({
      startY: 66, head: [['Metric', 'Value', 'Description']],
      body: [['Water Saved', `${data.waterSaved.toLocaleString()} gal`, 'Loss prevention'], ['System Uptime', data.uptime, 'Operational availability'], ['Cost Savings', data.costSavings, 'Financial impact'], ['Health Score', `${this.state.systemMetrics.healthScore || '--'}%`, 'Overall system health'], ['Active Sensors', String(this.state.systemMetrics.activeSensors || '--'), 'Monitoring count']],
      theme: 'grid', headStyles: { fillColor: [56, 189, 248] }, styles: { fontSize: 11 }
    });

    const y = doc.lastAutoTable.finalY + 14;
    doc.setFontSize(15); doc.text('Sensor Readings', 20, y);
    doc.autoTable({
      startY: y + 4, head: [['ID', 'Location', 'Pressure', 'Flow', 'Temp', 'Status', 'Health']],
      body: this.state.sensors.map(s => [s.id, s.location, `${s.pressure} PSI`, `${s.flow} GPM`, `${s.temperature}°C`, s.status, s.health]),
      theme: 'striped', headStyles: { fillColor: [56, 189, 248] }
    });

    const y2 = doc.lastAutoTable.finalY + 14;
    doc.setFontSize(15); doc.text('Recent Alerts', 20, y2);
    doc.autoTable({
      startY: y2 + 4, head: [['Time', 'Type', 'Message', 'Ack']],
      body: this.state.alerts.slice(0, 10).map(a => [new Date(a.timestamp).toLocaleString(), a.type.toUpperCase(), a.message, a.acknowledged ? 'Yes' : 'No']),
      theme: 'striped', headStyles: { fillColor: [200, 50, 50] }
    });

    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(9); doc.setTextColor(150); doc.text(`Page ${i} of ${pages}`, 105, 290, { align: 'center' }); }
    doc.save(`WaterGuard_Report_${period.replace(/ /g, '_')}.pdf`);
  }

  // ==============================================================
  // ADD SENSOR MODAL
  // ==============================================================

  openAddSensorModal() {
    // Reset form
    ['asSensorId', 'asLocation', 'asPressure', 'asFlow', 'asTemp'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const zoneEl = document.getElementById('asZone');
    if (zoneEl) zoneEl.value = 'A';
    const errEl = document.getElementById('addSensorError');
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

    const modal = document.getElementById('addSensorModal');
    if (modal) {
      modal.style.display = 'flex';
      setTimeout(() => document.getElementById('asSensorId')?.focus(), 80);
    }
  }

  closeAddSensorModal() {
    const modal = document.getElementById('addSensorModal');
    if (modal) modal.style.display = 'none';
  }

  async submitAddSensor() {
    const gv = id => document.getElementById(id)?.value?.trim() || '';
    const errEl = document.getElementById('addSensorError');
    const showErr = msg => {
      if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; }
    };
    const btn = document.getElementById('addSensorSubmit');

    // Client-side validation
    const id = gv('asSensorId');
    const location = gv('asLocation');
    const zone = gv('asZone') || 'A';
    if (!id) return showErr('Sensor ID is required.');
    if (!location) return showErr('Location is required.');
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return showErr('Sensor ID must be letters and numbers only.');
    if (this.state.sensors.find(s => s.id === id.toUpperCase()))
      return showErr(`Sensor ${id.toUpperCase()} already exists.`);

    // Submit
    if (btn) { btn.textContent = 'Adding…'; btn.disabled = true; }
    if (errEl) { errEl.style.display = 'none'; }

    try {
      const result = await fetch('/api/sensors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id, location, zone,
          pressure: parseFloat(gv('asPressure')) || undefined,
          flow: parseFloat(gv('asFlow')) || undefined,
          temperature: parseFloat(gv('asTemp')) || undefined
        })
      }).then(r => r.json());

      if (result.error) { showErr(result.error); return; }

      // Optimistically add to local state & re-render
      this.state.sensors.push(result.sensor);
      this.closeAddSensorModal();
      // --- FIX 7a: Full sync after add ---
      this.updateSensors();
      this.updateOverviewCards();
      this.updatePipelineNodes();
      this.updateSensorCharts();
      this.updateReports();

      // Flash the new card
      setTimeout(() => {
        const card = document.querySelector(`.sensor-card[data-sensor-id="${result.sensor.id}"]`);
        if (card) { card.style.outline = '2px solid var(--color-primary)'; setTimeout(() => card.style.outline = '', 2000); }
      }, 100);

    } catch (err) {
      showErr('Network error — could not add sensor.');
    } finally {
      if (btn) { btn.textContent = '✚ Add Sensor'; btn.disabled = false; }
    }
  }

  async deleteSensor(sensorId) {
    if (!confirm(`Remove sensor ${sensorId} from the system? This cannot be undone.`)) return;
    try {
      const result = await fetch(`/api/sensors/${sensorId}/delete`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }
      }).then(r => r.json());
      if (result.error) { alert(result.error); return; }
      // Remove from state
      this.state.sensors = this.state.sensors.filter(s => s.id !== sensorId);
      // Remove from dashboard pipeline map
      const mapNode = document.querySelector(`.pipeline-node[data-sensor="${sensorId}"]`);
      if (mapNode) mapNode.remove();
      // --- FIX 7b: Full sync after delete — sensors, charts, connections, cards, overview, reports ---
      this.updateSensors();
      this.updateSensorCharts();
      this.updateOverviewCards();
      this.updatePipelineConnections();
      this.updateReports();
    } catch (e) {
      alert('Failed to remove sensor.');
    }
  }

  // ==============================================================
  // UTILITIES
  // ==============================================================

  formatTime(ts) {
    if (!ts) return 'Unknown';
    const diff = Math.floor((Date.now() - new Date(ts)) / 60000);
    if (diff < 1) return 'Just now';
    if (diff < 60) return `${diff} min ago`;
    return `${Math.floor(diff / 60)} hr ago`;
  }

  // ==============================================================
  // CLOUD SYNC STATUS
  // ==============================================================

  async updateCloudSyncBadge() {
    const badge = document.getElementById('cloudSyncBadge');
    const label = document.getElementById('cloudSyncLabel');
    if (!badge || !label) return;

    try {
      const res = await fetch('/api/cloud-status');
      const data = await res.json();

      badge.className = 'cloud-sync-badge';

      if (!data.enabled) {
        badge.classList.add('cloud-sync-badge--disabled');
        label.textContent = 'Cloud';
        badge.title = 'Supabase not configured — add credentials to .env to enable cloud sync';
      } else if (data.connected) {
        badge.classList.add('cloud-sync-badge--connected');
        label.textContent = data.lastSync
          ? `Synced ${this.formatTime(data.lastSync)}`
          : 'Connected';
        badge.title = `Supabase connected — last sync: ${data.lastSync || 'pending'}`;
      } else {
        badge.classList.add('cloud-sync-badge--syncing');
        label.textContent = 'Reconnecting…';
        badge.title = 'Supabase configured but cannot reach the server';
      }
    } catch {
      // Server unreachable — don't change badge from last known state
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.system = new PipelineMonitoringSystem();
  // Check cloud status 3s after boot, then every 60s
  setTimeout(() => {
    system.updateCloudSyncBadge();
    setInterval(() => system.updateCloudSyncBadge(), 60000);
  }, 3000);
});
