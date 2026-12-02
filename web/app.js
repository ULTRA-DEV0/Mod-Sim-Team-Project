const DEFAULT_CONFIG = {
  arrival_rate: 12,
  service_rate: 4,
  officers: 5,
  customers: 500,
  seed: 42,
  order_up_to: 12,
  reorder_point: 5,
  cycles: 5,
  init_inv: 5,
  init_order: 0,
  demand_values: "0,1,2,3,4",
  demand_bounds: "10,30,60,85,100",
  lead_values: "1,2,3",
  lead_bounds: "3,6,10",
  demand_digits: "",
  lead_digits: ""
};

const PAGE_TITLES = {
  queue: "Incident queue",
  inventory: "Supply inventory",
  validation: "Model validation",
  floor: "Live station"
};

let state = { ...DEFAULT_CONFIG };
let results = null;
let activePage = "queue";
let toastTimer = null;
let animationFrame = null;
let animationElapsedMs = 0;
let animationLastFrameAt = 0;
let animationPaused = false;
let simulationSpeed = 0.1;
let floorMaxTime = 1;
let floorView = "3d";
let threeModulesPromise = null;
let threeSceneState = null;

try {
  const saved = JSON.parse(localStorage.getItem("station-model-config") || "{}");
  state = { ...state, ...saved };
} catch {
  localStorage.removeItem("station-model-config");
}

const formatNumber = (value, digits = 2) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2900);
}

function field(name, label, value, options = {}) {
  const min = options.min ?? 0;
  const max = options.max ?? "";
  const step = options.step ?? 1;
  const hint = options.hint ? `<span class="field-hint">${options.hint}</span>` : "";
  return `<div class="field"><label for="${name}">${label}</label><input id="${name}" data-config="${name}" type="number" min="${min}" max="${max}" step="${step}" value="${escapeHtml(value)}" required>${hint}</div>`;
}

function textField(name, label, value, hint = "") {
  return `<div class="field"><label for="${name}">${label}</label><input id="${name}" data-config="${name}" type="text" value="${escapeHtml(value)}" spellcheck="false">${hint ? `<span class="field-hint">${hint}</span>` : ""}</div>`;
}

function areaField(name, label, value, hint) {
  return `<div class="field"><label for="${name}">${label}</label><textarea id="${name}" data-config="${name}" spellcheck="false" placeholder="Leave blank to generate seeded digits">${escapeHtml(value)}</textarea><span class="field-hint">${hint}</span></div>`;
}

function metric(label, value, unit, foot, accent = "") {
  return `<div class="metric"><span class="metric-label">${label}</span><strong class="metric-value ${accent}">${value}<span class="metric-unit">${unit}</span></strong><span class="metric-foot">${foot}</span></div>`;
}

function tableMarkup(headers, rows, valueForRow) {
  const headings = headers.map((header) => `<th scope="col">${header.label}</th>`).join("");
  const body = rows.map((row) => `<tr>${headers.map((header) => `<td>${valueForRow(row, header.key)}</td>`).join("")}</tr>`).join("");
  return `<div class="table-wrap"><table><thead><tr>${headings}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function numericCell(value, digits = 2) {
  return typeof value === "number" ? formatNumber(value, digits) : escapeHtml(value ?? "—");
}

function currentMetrics() {
  const queue = results?.queue;
  const current = queue?.current;
  const simulation = queue?.simulation;
  if (!queue || !current) {
    return `<div class="notice notice-danger">This arrival rate is at or above total service capacity. Steady-state queue metrics do not exist; increase the officer count or service rate.</div>`;
  }
  return `<div class="metric-row">
    ${metric("UTILIZATION", formatNumber(current.rho * 100, 1), "%", `Across ${state.officers} incident-report desks`, current.rho > .85 ? "metric-warn" : "metric-accent")}
    ${metric("MEAN QUEUE WAIT", formatNumber(current.Wq * 60), "min", "M/M/c steady-state estimate")}
    ${metric("ARRIVAL FINDS ALL BUSY", formatNumber(current.Pwait * 100, 1), "%", "Erlang-C probability")}
    ${metric("SIMULATED WAIT", formatNumber(simulation.Wq_min), "min", `${simulation.customers.toLocaleString()} seeded citizens`)}
  </div>`;
}

function queuePage() {
  const byOfficer = results?.queue.by_c ?? [];
  const stable = byOfficer.filter((row) => row.stable);
  const assignment = results?.queue.assignment ?? [];
  const recommended = results?.queue.recommended_c;
  const header = [
    { key: "c", label: "Desks" },
    { key: "rho", label: "Utilization" },
    { key: "Pwait", label: "P(wait)" },
    { key: "Lq", label: "Mean queue" },
    { key: "Wq_min", label: "Wait (min)" },
    { key: "TC_per_hour", label: "Cost / hour" },
    { key: "meets_target", label: "5-min target" }
  ];
  return `<div class="page-intro"><div><div class="section-kicker">SERVICE SYSTEM · FIFO</div><h2>Incident-report desk</h2><p>One public line feeding parallel reporting desks. Adjust the arrival and service assumptions to compare staffing plans.</p></div>${recommended ? `<div class="recommendation"><strong>${recommended} desks recommended</strong><p>Lowest modeled hourly cost while meeting the five-minute wait target.</p></div>` : ""}</div>
    <form class="control-band" id="queue-form">
      ${field("arrival_rate", "Arrivals · λ / hour", state.arrival_rate, { min: .1, max: 100, step: .1 })}
      ${field("service_rate", "Service · μ / desk / hour", state.service_rate, { min: .1, max: 100, step: .1 })}
      ${field("officers", "Active desks · c", state.officers, { min: 1, max: 20 })}
      ${field("customers", "Citizens to simulate", state.customers, { min: 10, max: 5000, step: 10 })}
      ${field("seed", "Random seed", state.seed, { min: 0, max: 2147483647 })}
      <div class="form-actions"><button class="button button-primary" type="submit">Run queue model</button></div>
    </form>
    ${currentMetrics()}
    <div class="split-layout">
      <section class="chart-section" aria-labelledby="wait-chart-title"><div class="section-heading"><h3 id="wait-chart-title">Wait by staffing level</h3><span class="unit-note">Expected queue wait · minutes</span></div><div class="chart-frame"><canvas id="wait-chart" aria-label="Expected wait by officer count"></canvas></div><div class="chart-legend"><span class="legend-item"><i class="legend-dot" style="background:var(--blue)"></i>Mean wait</span><span class="legend-item"><i class="legend-dot" style="background:var(--coral)"></i>Selected desks</span></div></section>
      <section class="chart-section" aria-labelledby="cost-chart-title"><div class="section-heading"><h3 id="cost-chart-title">Staffing cost curve</h3><span class="unit-note">Waiting + officer cost / hour</span></div><div class="chart-frame"><canvas id="cost-chart" aria-label="Total hourly cost by officer count"></canvas></div><div class="recommendation"><strong>${recommended ? `Plan ${recommended}` : "No feasible plan"}</strong><p>Cost model: ${formatNumber(results?.queue.params.Cw, 0)} per waiting citizen-hour + ${formatNumber(results?.queue.params.Cs, 0)} per officer-hour.</p></div></section>
    </div>
    <div class="divider"></div>
    <section><div class="section-heading"><h3>Steady-state staffing table</h3><span class="unit-note">Unstable configurations are excluded</span></div>
      ${tableMarkup(header, byOfficer, (row, key) => {
        if (!row.stable) return key === "c" ? row.c : key === "meets_target" ? `<span class="fail-mark">Unstable</span>` : "—";
        if (key === "rho") return `${formatNumber(row.rho * 100, 1)}%`;
        if (key === "meets_target") return row.meets_target ? `<span class="pass-mark">Met</span>` : "Not met";
        return numericCell(row[key], key === "TC_per_hour" ? 1 : 2);
      })}
    </section>
    <div class="divider"></div>
    <section><div class="section-heading"><h3>Assignment check · 10 citizens, one desk</h3><span class="unit-note">Cumulative arrivals from the supplied exercise</span></div>
      ${tableMarkup([
        { key: "citizen_id", label: "Citizen" }, { key: "interarrival_min", label: "IAT" }, { key: "arrival_min", label: "Arrival" },
        { key: "service_min", label: "Service" }, { key: "service_start_min", label: "Start" }, { key: "wait_min", label: "Wait" },
        { key: "service_end_min", label: "End" }, { key: "time_in_system_min", label: "In system" }
      ], assignment, (row, key) => numericCell(row[key], 0))}
      <p class="table-note">The corrected schedule totals 3 minutes waiting and ends at minute 103. The assignment document’s worked totals (98 waiting, minute 45) do not follow its own recurrence rules.</p>
    </section>`;
}

function inventoryPage() {
  const inventory = results?.inventory;
  const hand = inventory?.hand_summary;
  const rows = inventory?.hand_table ?? [];
  const grid = inventory?.grid ?? [];
  const best = inventory?.best;
  const maxCost = Math.max(1, ...grid.map((item) => item.cost_per_day));
  const orderLevels = [...new Set(grid.map((item) => item.M))].sort((a, b) => a - b);
  const reorderLevels = [...new Set(grid.map((item) => item.N))].sort((a, b) => a - b);
  return `<div class="page-intro"><div><div class="section-kicker">PERIODIC REVIEW · BACKLOG</div><h2>Police-station supplies</h2><p>Track stock, replenishment lead times, unmet demand, and the long-run cost of candidate (M,N) policies.</p></div></div>
    <div class="inventory-layout">
      <form id="inventory-form">
        <div class="inventory-controls">
          ${field("order_up_to", "M · order-up-to level", state.order_up_to, { min: 2, max: 100 })}
          ${field("reorder_point", "N · reorder point", state.reorder_point, { min: 1, max: 99 })}
          ${field("cycles", "Review cycles", state.cycles, { min: 1, max: 20 })}
          ${field("init_inv", "Starting stock", state.init_inv, { min: 0, max: 200 })}
          ${field("init_order", "Opening delivery", state.init_order, { min: 0, max: 200 })}
          ${field("seed", "Random seed", state.seed, { min: 0, max: 2147483647 })}
        </div>
        <details class="distribution-block"><summary>Demand and lead-time distributions</summary>
          <div class="distribution-fields">
            ${textField("demand_values", "Demand values", state.demand_values, "Discrete daily demand")}
            ${textField("demand_bounds", "Demand upper bounds", state.demand_bounds, "Random digits 1–100")}
            ${textField("lead_values", "Lead days", state.lead_values, "Delivery lead time")}
            ${textField("lead_bounds", "Lead upper bounds", state.lead_bounds, "Random digits 1–10")}
            ${areaField("demand_digits", "Demand random digits", state.demand_digits, "Optional; paste one digit per day, comma-separated.")}
            ${areaField("lead_digits", "Lead-time random digits", state.lead_digits, "Optional; consumed only when an order is placed.")}
          </div>
        </details>
        <div class="form-actions" style="margin-top:12px"><button class="button button-primary" type="submit">Run inventory model</button></div>
      </form>
      <div class="inventory-side">
        <div class="section-heading"><h3>Hand-run summary</h3><span class="unit-note">${hand?.days ?? 0} modeled days</span></div>
        <div class="metric-row">
          ${metric("ENDING STOCK · TOTAL", formatNumber(hand?.sum_end, 0), "units", "Across the hand-run horizon")}
          ${metric("AVERAGE ENDING STOCK", formatNumber(hand?.avg_end), "units", "Mean on-hand after receipts")}
          ${metric("SHORTAGE DAYS", formatNumber(hand?.shortage_days, 0), "days", `${formatNumber(hand?.total_short, 0)} units backlogged`)}
          ${metric("LONG-RUN SHORTAGE DAYS", formatNumber(inventory?.long_run.shortage_days_pct), "%", `${inventory?.long_run.days.toLocaleString()} seeded days`)}
        </div>
        <div class="section-heading"><h3>Cost by (M,N) policy</h3><span class="unit-note">Daily cost · lower is better</span></div>
        ${grid.length ? `<div class="heatmap" style="--columns:${reorderLevels.length}"><span class="heat-cell heat-head">M \ N</span>${reorderLevels.map((value) => `<span class="heat-cell heat-head">${value}</span>`).join("")}${orderLevels.map((orderUpTo) => `<span class="heat-cell heat-row-head">${orderUpTo}</span>${reorderLevels.map((reorderPoint) => { const cell = grid.find((item) => item.M === orderUpTo && item.N === reorderPoint); if (!cell) return `<span class="heat-cell"></span>`; const intensity = Math.round(92 - cell.cost_per_day / maxCost * 33); const isBest = best && cell.M === best.M && cell.N === best.N; return `<span class="heat-cell heat-value ${isBest ? "order-row" : ""}" title="M ${cell.M}, N ${cell.N}: ${formatNumber(cell.cost_per_day)} per day" style="background:hsl(105 23% ${intensity}%);${isBest ? "outline:2px solid var(--coral);outline-offset:-2px;" : ""}">${formatNumber(cell.cost_per_day, 1)}</span>`; }).join("")}`).join("")}</div>` : `<p class="table-note">Run the inventory model to calculate the policy grid.</p>`}
        ${best ? `<p class="table-note">Lowest tested cost: <strong>(M,N) = (${best.M}, ${best.N})</strong> at ${formatNumber(best.cost_per_day)} cost units per day.</p>` : ""}
      </div>
    </div>
    <div class="divider"></div>
    <section><div class="section-heading"><h3>Day-by-day inventory ledger</h3><span class="unit-note">Receipts post at the end of the lead-time day; shortages remain backlogged</span></div>
      ${tableMarkup([
        { key: "day", label: "Day" }, { key: "begin", label: "Beginning" }, { key: "rd", label: "Demand RD" }, { key: "demand", label: "Demand" },
        { key: "arrived", label: "Received" }, { key: "end", label: "Ending" }, { key: "shortage", label: "Backlog" },
        { key: "order_q", label: "Order qty" }, { key: "rd_lead", label: "Lead RD" }, { key: "lead_days", label: "Lead days" }
      ], rows, (row, key) => numericCell(row[key], 0))}
    </section>
    <div class="divider"></div><p class="notice">The source bundle gives two lookup examples (demand RD 57 → 2, 95 → 4; lead RD 9 → 3 days), but not the full probability tables or 25-day random sequence. These defaults satisfy those examples and are editable above; the hand-run total will therefore differ from the missing guide table.</p>`;
}

function validationPage() {
  const validation = results?.queue.validation;
  const assignment = results?.queue.assignment ?? [];
  if (!validation) {
    return `<div class="page-intro"><div><div class="section-kicker">VERIFICATION · VALIDATION</div><h2>Model checks</h2><p>Compare the analytical queue against seeded discrete-event runs and the supplied worked exercise.</p></div></div>
      <div class="notice notice-danger">The selected queue is unstable, so no steady-state analytical validation is available. Increase the service capacity.</div>`;
  }
  const [lower, upper] = validation.ci95_min;
  const span = Math.max(upper * 1.6, validation.theory_Wq_min * 1.4, .01);
  const left = Math.min(93, Math.max(3, lower / span * 100));
  const width = Math.min(90 - left, Math.max(2, (upper - lower) / span * 100));
  const marker = Math.min(96, Math.max(2, validation.theory_Wq_min / span * 100));
  const within = validation.theory_inside_ci;
  return `<div class="page-intro"><div><div class="section-kicker">VERIFICATION · VALIDATION</div><h2>Model checks</h2><p>Analytical M/M/c results are compared with independent seeded event simulations. The hand-run exercise is checked against its stated recurrence.</p></div>
      <form id="validation-form"><button class="button button-primary" type="submit">Re-run validation</button></form></div>
    <div class="validation-banner ${within ? "" : "is-warning"}"><span class="validation-symbol">${within ? "✓" : "!"}</span><span>${within ? "Theory falls inside the 95% confidence interval for the simulation mean." : "Theory falls outside this run’s 95% confidence interval. Increase the simulated citizens per run or inspect the model assumptions."}</span></div>
    <div class="metric-row">
      ${metric("THEORY · Wq", formatNumber(validation.theory_Wq_min), "min", "M/M/c analytical value")}
      ${metric("SIMULATION MEAN", formatNumber(validation.simulation_Wq_min), "min", "Across five independent seeds")}
      ${metric("95% CONFIDENCE INTERVAL", `${formatNumber(lower)}–${formatNumber(upper)}`, "min", "Normal approximation across run means")}
      ${metric("RELATIVE ERROR", formatNumber(validation.error_percent, 2), "%", "Simulation mean vs. theory", within ? "metric-accent" : "metric-warn")}
    </div>
    <div class="validation-grid">
      <section><div class="section-heading"><h3>Confidence interval</h3><span class="unit-note">red marker = theoretical wait</span></div><div class="ci-track"><span class="ci-line" style="left:${left}%;width:${width}%"></span><span class="ci-marker" style="left:${marker}%"></span></div><div class="ci-labels"><span>0 min</span><span>${formatNumber(span)} min</span></div>
        <div class="divider"></div><div class="section-heading"><h3>Replicate means</h3><span class="unit-note">Wait time · minutes</span></div>
        ${tableMarkup([{ key: "run", label: "Run" }, { key: "Wq_min", label: "Simulated Wq" }, { key: "Pwait", label: "P(wait)" }, { key: "Lq", label: "Lq" }], validation.runs, (row, key) => key === "run" ? validation.runs.indexOf(row) + 1 : key === "Pwait" ? `${formatNumber(row[key] * 100, 1)}%` : numericCell(row[key]))}
      </section>
      <section><div class="section-heading"><h3>Assignment recurrence</h3><span class="unit-note">M/M/1 · one reporting desk</span></div>
        ${tableMarkup([{ key: "citizen_id", label: "Citizen" }, { key: "arrival_min", label: "Arrival" }, { key: "service_start_min", label: "Start" }, { key: "wait_min", label: "Wq" }, { key: "service_end_min", label: "End" }, { key: "time_in_system_min", label: "W" }], assignment, (row, key) => numericCell(row[key], 0))}
        <p class="table-note">Arrival(n) = Arrival(n−1) + IAT(n); Start(n) = max(Arrival(n), End(n−1)); W = Wq + service time.</p>
      </section>
    </div>
    <div class="divider"></div><section><div class="section-heading"><h3>Model assumptions</h3><span class="unit-note">The scope behind each result</span></div><ul class="assumption-list">${(results?.assumptions ?? []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>`;
}

function floorPage() {
  const events = results?.events ?? [];
  return `<div class="page-intro"><div><div class="section-kicker">DISCRETE-EVENT PLAYBACK</div><h2>Incident-report floor</h2><p>Citizen events are drawn from the seeded M/M/c run. Desks and queue positions follow the simulated arrival, start, and end times.</p></div></div>
    <div class="floor-toolbar"><div class="floor-key"><span><i></i>Waiting</span><span><i></i>At desk</span><span><i></i>Completed</span></div><div><button class="button" id="reset-floor-view" title="Reset the 3D camera">Reset view</button> <button class="button button-primary" id="play-floor">Pause playback</button> <span class="unit-note" id="floor-time">00:00</span></div></div>
    <div class="station-stage" id="station-stage" data-view="${floorView}">
      <div class="floor-view-toggle" role="group" aria-label="Station view">
        <button class="view-option" data-floor-view="3d" aria-pressed="${floorView === "3d"}">3D station</button>
        <button class="view-option" data-floor-view="2d" aria-pressed="${floorView === "2d"}">2D plan</button>
      </div>
      <div class="speed-float">
        <div class="speed-popover" id="speed-popover" hidden>
          <label for="sim-speed"><span>Simulation speed</span><strong id="speed-readout">${simulationSpeed.toFixed(1)}×</strong></label>
          <input id="sim-speed" type="range" min="0.1" max="3" step="0.1" value="${simulationSpeed}" aria-label="Simulation speed">
          <div class="speed-scale"><span>0.1× slower</span><span>3.0× faster</span></div>
        </div>
        <button class="speed-trigger" id="speed-trigger" aria-expanded="false" aria-controls="speed-popover" aria-label="Adjust simulation playback speed" title="Adjust simulation playback speed"><span>Speed</span><strong id="speed-button-value">${simulationSpeed.toFixed(1)}×</strong></button>
      </div>
      <canvas id="floor-canvas" aria-label="Two-dimensional station floor plan" hidden></canvas>
      <canvas id="floor-three" aria-label="Interactive three-dimensional station floor"></canvas>
      <div class="scene-status" id="scene-status" role="status">Loading 3D station</div>
    </div>
    <div class="floor-readout"><div><small>SIMULATION TIME</small><strong id="floor-minute">0.0 min</strong></div><div><small>CITIZENS ARRIVED</small><strong id="floor-arrivals">0</strong></div><div><small>DESKS OCCUPIED</small><strong id="floor-occupied">0 / ${state.officers}</strong></div></div>
    <div class="divider"></div><section><div class="section-heading"><h3>Station state</h3><span class="unit-note">${events.length} citizens · ${state.officers} reporting desks</span></div><p class="table-note">Playback loops over the current seeded run. Use the export controls to inspect every event record.</p></section>`;
}

function renderPage() {
  document.querySelector("#page-title").textContent = PAGE_TITLES[activePage];
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.page === activePage));
  const content = document.querySelector("#page-content");
  if (!results) {
    content.innerHTML = `<div class="loading-state"><span class="loading-mark"></span><span>Preparing the station model</span></div>`;
    return;
  }
  content.innerHTML = activePage === "queue" ? queuePage() : activePage === "inventory" ? inventoryPage() : activePage === "validation" ? validationPage() : floorPage();
  bindForms();
  if (activePage === "queue") drawQueueCharts();
  if (activePage === "floor") startFloorAnimation();
  else stopFloorAnimation();
}

function bindForms() {
  const form = document.querySelector("#queue-form, #inventory-form, #validation-form");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    form.querySelectorAll("[data-config]").forEach((input) => { state[input.dataset.config] = input.value; });
    localStorage.setItem("station-model-config", JSON.stringify(state));
    await loadResults();
  });
}

async function loadResults() {
  document.querySelector("#engine-status").textContent = "Running";
  document.querySelector("#run-stamp").textContent = "Calculating model…";
  const params = new URLSearchParams(Object.entries(state).map(([key, value]) => [key, String(value)]));
  try {
    const response = await fetch(`/api/run?${params}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "The model could not run");
    results = payload;
    document.querySelector("#engine-status").textContent = "Ready";
    document.querySelector("#run-stamp").textContent = `Seed ${state.seed} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    document.querySelector("#download-json").disabled = false;
    document.querySelector("#download-csv").disabled = false;
    renderPage();
  } catch (error) {
    document.querySelector("#engine-status").textContent = "Check inputs";
    document.querySelector("#run-stamp").textContent = "Model not updated";
    showToast(error.message);
  }
}

function drawChart(canvas, values, selected, color, label) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  const width = rect.width;
  const height = rect.height;
  const left = 37;
  const right = 11;
  const top = 14;
  const bottom = 27;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maxValue = Math.max(...values.map((entry) => entry.value), 1) * 1.15;
  context.font = "10px Bahnschrift, Aptos, sans-serif";
  context.lineWidth = 1;
  context.textAlign = "right";
  context.textBaseline = "middle";
  for (let tick = 0; tick <= 4; tick += 1) {
    const y = top + plotHeight * tick / 4;
    context.strokeStyle = "#dfe5df";
    context.beginPath(); context.moveTo(left, y); context.lineTo(width - right, y); context.stroke();
    context.fillStyle = "#7b8781";
    context.fillText((maxValue * (4 - tick) / 4).toFixed(maxValue > 15 ? 0 : 1), left - 7, y);
  }
  const slot = plotWidth / Math.max(1, values.length);
  values.forEach((entry, index) => {
    const barWidth = Math.max(8, Math.min(30, slot * .46));
    const x = left + slot * index + (slot - barWidth) / 2;
    const barHeight = Math.max(1, plotHeight * entry.value / maxValue);
    const y = top + plotHeight - barHeight;
    context.fillStyle = entry.c === selected ? "#d87554" : color;
    context.fillRect(x, y, barWidth, barHeight);
    context.fillStyle = "#596660";
    context.textAlign = "center";
    context.textBaseline = "top";
    context.fillText(String(entry.c), x + barWidth / 2, height - bottom + 7);
  });
  context.fillStyle = "#718078";
  context.textAlign = "left";
  context.textBaseline = "top";
  context.fillText(label, left, 1);
}

function drawQueueCharts() {
  if (!results) return;
  const rows = results.queue.by_c.filter((row) => row.stable);
  drawChart(document.querySelector("#wait-chart"), rows.map((row) => ({ c: row.c, value: row.Wq_min })), Number(state.officers), "#54859a", "Wq · minutes");
  drawChart(document.querySelector("#cost-chart"), rows.map((row) => ({ c: row.c, value: row.TC_per_hour })), Number(results.queue.recommended_c), "#c69b42", "TC · cost units/hour");
}

function downloadFromServer(filename) {
  const params = new URLSearchParams(Object.entries(state).map(([key, value]) => [key, String(value)]));
  const link = document.createElement("a");
  link.href = `/api/export/${filename}?${params}`;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

function fitCanvas(canvas, context) {
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { width: rect.width, height: rect.height };
}

function getThreeModules() {
  if (!threeModulesPromise) {
    threeModulesPromise = Promise.all([import("three"), import("three/addons/controls/OrbitControls.js")]);
  }
  return threeModulesPromise;
}

function addFloorBox(THREE, scene, width, height, depth, x, y, z, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function addFloorPlane(THREE, scene, width, depth, x, z, material, y = 0.012) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function makeStationSignMaterial(THREE, title, subtitle, background = "#1d3733") {
  const signCanvas = document.createElement("canvas");
  signCanvas.width = 768;
  signCanvas.height = 192;
  const context = signCanvas.getContext("2d");
  context.fillStyle = background;
  context.fillRect(0, 0, signCanvas.width, signCanvas.height);
  context.fillStyle = "#d3e45d";
  context.fillRect(0, 0, 12, signCanvas.height);
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillStyle = "#f4f3e8";
  context.font = "700 42px Bahnschrift, Arial, sans-serif";
  context.fillText(title, 44, 75, 680);
  context.fillStyle = "#bfcec4";
  context.font = "600 21px Bahnschrift, Arial, sans-serif";
  context.fillText(subtitle, 46, 137, 670);
  const texture = new THREE.CanvasTexture(signCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
}

function makeFloorTileTexture(THREE) {
  const tileCanvas = document.createElement("canvas");
  tileCanvas.width = 512;
  tileCanvas.height = 512;
  const context = tileCanvas.getContext("2d");
  context.fillStyle = "#e5e9e2";
  context.fillRect(0, 0, 512, 512);
  context.strokeStyle = "#cbd3cc";
  context.lineWidth = 3;
  for (let tile = 0; tile <= 4; tile += 1) {
    const position = tile * 128 + 1.5;
    context.beginPath();
    context.moveTo(position, 0);
    context.lineTo(position, 512);
    context.moveTo(0, position);
    context.lineTo(512, position);
    context.stroke();
  }
  context.strokeStyle = "#f1f3ed";
  context.lineWidth = 1;
  for (let tile = 0; tile < 4; tile += 1) {
    context.strokeRect(tile * 128 + 5, tile * 128 + 5, 118, 118);
  }
  for (let index = 0; index < 85; index += 1) {
    const x = (index * 73 + 29) % 512;
    const y = (index * 137 + 41) % 512;
    context.fillStyle = index % 2 ? "#ffffff12" : "#8c9a8d12";
    context.fillRect(x, y, 2, 2);
  }
  const texture = new THREE.CanvasTexture(tileCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(10, 7);
  return texture;
}

function addFloorArrow(THREE, scene, x, z, angle, material) {
  const shape = new THREE.Shape();
  shape.moveTo(-0.24, -0.2);
  shape.lineTo(0.04, -0.2);
  shape.lineTo(0.04, -0.42);
  shape.lineTo(0.42, 0);
  shape.lineTo(0.04, 0.42);
  shape.lineTo(0.04, 0.2);
  shape.lineTo(-0.24, 0.2);
  shape.closePath();
  const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
  arrow.rotation.x = -Math.PI / 2;
  arrow.rotation.y = angle;
  arrow.position.set(x, 0.035, z);
  scene.add(arrow);
}

function addFloorLabel(THREE, scene, title, subtitle, x, z, width = 3.2) {
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(width, 0.52),
    makeStationSignMaterial(THREE, title, subtitle, "#36574f")
  );
  label.rotation.x = -Math.PI / 2;
  label.position.set(x, 0.04, z);
  scene.add(label);
  return label;
}

function makeQueueDisplay(THREE, scene, materials) {
  const displayCanvas = document.createElement("canvas");
  displayCanvas.width = 512;
  displayCanvas.height = 256;
  const context = displayCanvas.getContext("2d");
  const texture = new THREE.CanvasTexture(displayCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const frame = addFloorBox(THREE, scene, 2.55, 1.14, 0.14, 4.25, 2.42, -6.82, materials.dark);
  frame.castShadow = true;
  const panel = new THREE.Mesh(
    new THREE.PlaneGeometry(2.36, 0.94),
    new THREE.MeshBasicMaterial({ map: texture })
  );
  panel.position.set(4.25, 2.42, -6.73);
  scene.add(panel);
  let lastState = "";
  return {
    update(activeEvent, waitingCount) {
      const state = `${activeEvent?.citizen_id ?? 0}:${activeEvent?.desk ?? 0}:${waitingCount}`;
      if (state === lastState) return;
      lastState = state;
      context.fillStyle = "#172821";
      context.fillRect(0, 0, displayCanvas.width, displayCanvas.height);
      context.fillStyle = "#b9d089";
      context.font = "700 34px Bahnschrift, Arial, sans-serif";
      context.fillText("NOW SERVING", 26, 48);
      context.fillStyle = "#e8c579";
      context.font = "700 108px Bahnschrift, Arial, sans-serif";
      context.fillText(activeEvent ? `#${String(activeEvent.citizen_id).padStart(3, "0")}` : "---", 24, 164);
      context.fillStyle = "#d8e4d8";
      context.font = "600 30px Bahnschrift, Arial, sans-serif";
      context.fillText(activeEvent ? `WINDOW ${activeEvent.desk}` : "ALL WINDOWS READY", 28, 216);
      context.textAlign = "right";
      context.fillStyle = "#a8b8ac";
      context.font = "600 27px Bahnschrift, Arial, sans-serif";
      context.fillText(`${waitingCount} WAITING`, 486, 48);
      texture.needsUpdate = true;
    }
  };
}

function addPottedPlant(THREE, scene, x, z) {
  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.37, 0.58, 12),
    new THREE.MeshStandardMaterial({ color: "#b7664d", roughness: 0.84 })
  );
  pot.position.set(x, 0.29, z);
  pot.castShadow = true;
  scene.add(pot);
  const soil = new THREE.Mesh(
    new THREE.CylinderGeometry(0.27, 0.27, 0.05, 12),
    new THREE.MeshStandardMaterial({ color: "#453a2d", roughness: 1 })
  );
  soil.position.set(x, 0.57, z);
  scene.add(soil);
  const leaves = new THREE.MeshStandardMaterial({ color: "#557c58", roughness: 0.9 });
  for (let index = 0; index < 7; index += 1) {
    const angle = index * Math.PI * 2 / 7;
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.25, 9, 7), leaves);
    leaf.scale.set(0.75, 1.5, 0.72);
    leaf.position.set(x + Math.cos(angle) * 0.2, 0.94 + (index % 3) * 0.12, z + Math.sin(angle) * 0.2);
    leaf.castShadow = true;
    scene.add(leaf);
  }
}

function createThreeStation(THREE, OrbitControls, canvas) {
  const stage = document.querySelector("#station-stage");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#e8eee8");
  scene.fog = new THREE.Fog("#e8eee8", 25, 48);
  const camera = new THREE.PerspectiveCamera(39, stage.clientWidth / stage.clientHeight, 0.1, 80);
  const cameraHome = new THREE.Vector3(5.5, 11.5, 18.5);
  const targetHome = new THREE.Vector3(0, 0.7, 0);
  camera.position.copy(cameraHome);
  camera.lookAt(0, 0.65, 0);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.7, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.minDistance = 9;
  controls.maxDistance = 28;
  controls.maxPolarAngle = Math.PI * 0.48;

  scene.add(new THREE.HemisphereLight("#f5f7ed", "#84968a", 2.1));
  const keyLight = new THREE.DirectionalLight("#fff3d8", 2.6);
  keyLight.position.set(-7, 13, 8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.left = -14;
  keyLight.shadow.camera.right = 14;
  keyLight.shadow.camera.top = 12;
  keyLight.shadow.camera.bottom = -12;
  scene.add(keyLight);

  const materials = {
    floor: new THREE.MeshStandardMaterial({ color: "#ffffff", map: makeFloorTileTexture(THREE), roughness: 0.88 }),
    wall: new THREE.MeshStandardMaterial({ color: "#d8e1da", roughness: 0.88 }),
    accentWall: new THREE.MeshStandardMaterial({ color: "#c2d1c7", roughness: 0.84 }),
    waiting: new THREE.MeshStandardMaterial({ color: "#dfe8df", roughness: 0.96 }),
    service: new THREE.MeshStandardMaterial({ color: "#d9e3df", roughness: 0.95 }),
    wood: new THREE.MeshStandardMaterial({ color: "#ae7950", roughness: 0.68 }),
    woodLight: new THREE.MeshStandardMaterial({ color: "#d0a16b", roughness: 0.72 }),
    dark: new THREE.MeshStandardMaterial({ color: "#243b36", roughness: 0.6 }),
    screen: new THREE.MeshStandardMaterial({ color: "#54859a", emissive: "#142e37", roughness: 0.38 }),
    metal: new THREE.MeshStandardMaterial({ color: "#71847c", metalness: 0.32, roughness: 0.54 }),
    coral: new THREE.MeshStandardMaterial({ color: "#d87554", roughness: 0.72 }),
    seat: new THREE.MeshStandardMaterial({ color: "#577a70", roughness: 0.78 }),
    officer: new THREE.MeshStandardMaterial({ color: "#304f48", roughness: 0.76 }),
    skin: new THREE.MeshStandardMaterial({ color: "#c89772", roughness: 0.82 }),
    belt: new THREE.MeshStandardMaterial({ color: "#c69b42", roughness: 0.62 }),
    glass: new THREE.MeshStandardMaterial({ color: "#a4c7c7", roughness: 0.2, metalness: 0.12, transparent: true, opacity: 0.34 }),
    badge: new THREE.MeshStandardMaterial({ color: "#e2bd62", metalness: 0.62, roughness: 0.33 }),
    black: new THREE.MeshStandardMaterial({ color: "#222a28", roughness: 0.74 }),
    light: new THREE.MeshStandardMaterial({ color: "#fff4c9", emissive: "#d8c488", emissiveIntensity: 0.38, roughness: 0.42 }),
    paper: new THREE.MeshStandardMaterial({ color: "#ece7d8", roughness: 0.98 }),
    red: new THREE.MeshStandardMaterial({ color: "#b95845", roughness: 0.76 })
  };

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(22, 14), materials.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  addFloorPlane(THREE, scene, 22, 4.2, 0, 4.3, materials.waiting, 0.018);
  addFloorPlane(THREE, scene, 22, 2.5, 0, -0.5, materials.service, 0.02);
  addFloorBox(THREE, scene, 22, 3.5, 0.25, 0, 1.72, -7, materials.wall);
  addFloorBox(THREE, scene, 0.25, 3.5, 14, -11, 1.72, 0, materials.wall);
  addFloorBox(THREE, scene, 0.25, 3.5, 10.1, 11, 1.72, -1.95, materials.wall);
  addFloorBox(THREE, scene, 0.25, 3.5, 1.2, 11, 1.72, 6.4, materials.wall);
  addFloorBox(THREE, scene, 0.16, 2.9, 0.16, 10.86, 1.45, 3.15, materials.woodLight);
  addFloorBox(THREE, scene, 0.16, 2.9, 0.16, 10.86, 1.45, 5.85, materials.woodLight);
  addFloorBox(THREE, scene, 0.16, 0.18, 2.85, 10.86, 2.9, 4.5, materials.woodLight);
  addFloorBox(THREE, scene, 0.06, 2.4, 0.06, 10.65, 1.2, 4.5, materials.metal);
  addFloorPlane(THREE, scene, 2.9, 1.7, 9.2, 4.5, materials.accentWall, 0.026);

  const entryDoorPanels = [];
  for (const side of [-1, 1]) {
    const panel = new THREE.Group();
    const baseZ = 4.5 + side * 0.49;
    panel.position.set(10.73, 0, baseZ);
    addFloorBox(THREE, panel, 0.06, 2.4, 0.95, 0, 1.2, 0, materials.glass);
    for (const edge of [-0.46, 0.46]) {
      addFloorBox(THREE, panel, 0.085, 2.46, 0.05, 0, 1.2, edge, materials.metal);
    }
    addFloorBox(THREE, panel, 0.085, 0.05, 0.91, 0, 2.4, 0, materials.metal);
    addFloorBox(THREE, panel, 0.07, 0.06, 0.24, 0.06, 1.03, side * -0.28, materials.badge);
    scene.add(panel);
    entryDoorPanels.push({ panel, side, baseZ });
  }
  addFloorBox(THREE, scene, 0.08, 0.08, 0.7, 10.67, 2.55, 4.5, materials.light);

  const stationSign = new THREE.Mesh(
    new THREE.PlaneGeometry(5.2, 1.3),
    makeStationSignMaterial(THREE, "CENTRAL POLICE STATION", "PUBLIC SERVICE  /  INCIDENT REPORTING")
  );
  stationSign.position.set(0, 2.45, -6.82);
  scene.add(stationSign);
  const recordsSign = new THREE.Mesh(
    new THREE.PlaneGeometry(3.0, 0.75),
    makeStationSignMaterial(THREE, "RECORDS", "REPORTS  ·  ID CHECK", "#405a55")
  );
  recordsSign.position.set(-7.3, 2.38, -6.82);
  scene.add(recordsSign);
  const patrolMap = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 1.35),
    makeStationSignMaterial(THREE, "PATROL DISTRICT 03", "SHIFT MAP  ·  ZONE ASSIGNMENTS", "#405a55")
  );
  patrolMap.position.set(-4.3, 2.2, -6.82);
  scene.add(patrolMap);
  const entrySign = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 0.62),
    makeStationSignMaterial(THREE, "PUBLIC ENTRY", "PLEASE CHECK IN", "#405a55")
  );
  entrySign.position.set(10.82, 2.35, 4.5);
  entrySign.rotation.y = Math.PI / 2;
  scene.add(entrySign);
  const queueDisplay = makeQueueDisplay(THREE, scene, materials);

  addFloorBox(THREE, scene, 1.5, 0.08, 1.0, 9.05, 0.06, 4.5, materials.dark);
  addFloorBox(THREE, scene, 1.34, 0.025, 0.84, 9.05, 0.11, 4.5, materials.coral);

  const securityGate = new THREE.Group();
  securityGate.position.set(8.95, 0, 4.45);
  addFloorBox(THREE, securityGate, 0.12, 2.08, 0.12, -0.75, 1.04, 0, materials.metal);
  addFloorBox(THREE, securityGate, 0.12, 2.08, 0.12, 0.75, 1.04, 0, materials.metal);
  addFloorBox(THREE, securityGate, 1.62, 0.12, 0.12, 0, 2.05, 0, materials.metal);
  addFloorBox(THREE, securityGate, 1.3, 0.28, 0.035, 0, 1.79, 0.07, materials.screen);
  scene.add(securityGate);

  addFloorBox(THREE, scene, 0.72, 0.95, 0.48, 9.95, 0.48, 1.35, materials.dark);
  addFloorBox(THREE, scene, 0.58, 0.04, 0.34, 9.95, 0.98, 1.35, materials.metal);
  addFloorBox(THREE, scene, 0.45, 0.52, 0.035, 9.95, 0.72, 1.58, materials.screen);

  const bulletinBoard = new THREE.Mesh(
    new THREE.PlaneGeometry(3.0, 1.5),
    makeStationSignMaterial(THREE, "COMMUNITY NOTICES", "PROPERTY DESK  ·  VICTIM SUPPORT", "#405a55")
  );
  bulletinBoard.position.set(-10.82, 2.15, 0.55);
  bulletinBoard.rotation.y = Math.PI / 2;
  scene.add(bulletinBoard);

  const cctvMount = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.18), materials.metal);
  cctvMount.position.set(-10.55, 3.03, -5.85);
  cctvMount.rotation.y = -0.55;
  scene.add(cctvMount);
  const cctvLens = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.11, 0.22, 12), materials.dark);
  cctvLens.rotation.x = Math.PI / 2;
  cctvLens.position.set(-10.42, 2.97, -5.68);
  scene.add(cctvLens);

  const clockFace = new THREE.Mesh(new THREE.CylinderGeometry(0.53, 0.53, 0.13, 32), materials.light);
  clockFace.rotation.x = Math.PI / 2;
  clockFace.position.set(9.2, 2.65, -6.79);
  scene.add(clockFace);
  const clockHand = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.31, 0.045), materials.dark);
  clockHand.position.set(9.2, 2.7, -6.69);
  scene.add(clockHand);
  const clockHandShort = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.055, 0.045), materials.dark);
  clockHandShort.position.set(9.27, 2.62, -6.68);
  scene.add(clockHandShort);

  addFloorLabel(THREE, scene, "PUBLIC WAITING", "QUEUE IN ORDER", -5.7, 5.95, 4.0);
  addFloorLabel(THREE, scene, "INCIDENT REPORTS", "SECURE SERVICE DESKS", 0, -0.3, 5.2);
  addFloorLabel(THREE, scene, "ENTRY / EXIT", "PUBLIC ACCESS", 8.8, 6.05, 2.7);
  const wayfinding = new THREE.MeshStandardMaterial({ color: "#b6cb89", roughness: 0.84 });
  addFloorArrow(THREE, scene, 8.1, 4.5, Math.PI, wayfinding);
  addFloorArrow(THREE, scene, 6.45, 4.5, Math.PI, wayfinding);
  addFloorArrow(THREE, scene, 4.8, 4.5, Math.PI, wayfinding);
  addFloorArrow(THREE, scene, 3.15, 4.5, Math.PI, wayfinding);

  for (const xPosition of [-8.0, -5.2, -2.4, 0.4, 3.2, 6.0]) {
    for (const zPosition of [2.4, 5.35]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.065, 0.84, 10), materials.metal);
      post.position.set(xPosition, 0.42, zPosition);
      post.castShadow = true;
      scene.add(post);
    }
  }
  for (const zPosition of [2.4, 5.35]) {
    addFloorBox(THREE, scene, 14.0, 0.07, 0.055, -1.0, 0.66, zPosition, materials.belt);
  }

  addPottedPlant(THREE, scene, -9.1, -5.65);
  addPottedPlant(THREE, scene, 8.8, -5.8);
  for (const lightX of [-7.3, -3.7, 0, 3.7, 7.3]) {
    addFloorBox(THREE, scene, 1.3, 0.055, 0.32, lightX, 3.35, -0.2, materials.light);
  }

  const officers = Number(state.officers);
  const deskSpacing = Math.min(3.2, 16 / Math.max(1, officers - 1));
  const deskStart = -deskSpacing * (officers - 1) / 2;
  const deskWidth = Math.min(2.35, deskSpacing * 0.82);
  const officerGeometry = new THREE.CapsuleGeometry(0.2, 0.58, 4, 8);
  const headGeometry = new THREE.SphereGeometry(0.16, 12, 8);
  const officerAnimations = [];
  for (let deskIndex = 0; deskIndex < officers; deskIndex += 1) {
    const deskX = deskStart + deskIndex * deskSpacing;
    addFloorBox(THREE, scene, deskWidth, 0.2, 1.18, deskX, 1.0, -2.35, materials.woodLight);
    addFloorBox(THREE, scene, deskWidth - 0.16, 0.12, 0.93, deskX, 0.82, -2.35, materials.wood);
    for (const legOffset of [-deskWidth * 0.39, deskWidth * 0.39]) {
      addFloorBox(THREE, scene, 0.11, 0.78, 0.11, deskX + legOffset, 0.39, -2.7, materials.dark);
      addFloorBox(THREE, scene, 0.11, 0.78, 0.11, deskX + legOffset, 0.39, -2.0, materials.dark);
    }
    addFloorBox(THREE, scene, 0.62, 0.42, 0.12, deskX, 1.31, -2.78, materials.dark);
    addFloorBox(THREE, scene, 0.54, 0.32, 0.035, deskX, 1.32, -2.705, materials.screen);
    addFloorBox(THREE, scene, 0.58, 0.045, 0.24, deskX, 1.115, -2.12, materials.dark);
    addFloorBox(THREE, scene, 0.32, 0.025, 0.16, deskX - 0.48, 1.115, -2.1, materials.badge);
    addFloorBox(THREE, scene, 0.12, 0.035, 0.12, deskX + 0.42, 1.115, -2.12, materials.coral);
    addFloorBox(THREE, scene, 0.47, 0.035, 0.16, deskX, 1.12, -2.57, materials.black);
    for (let key = 0; key < 8; key += 1) {
      addFloorBox(THREE, scene, 0.035, 0.018, 0.022, deskX - 0.15 + (key % 4) * 0.1, 1.145, -2.58 + Math.floor(key / 4) * 0.05, materials.paper);
    }
    addFloorBox(THREE, scene, 0.32, 0.035, 0.21, deskX + 0.67, 1.12, -2.42, materials.paper);
    addFloorBox(THREE, scene, 0.28, 0.05, 0.18, deskX + 0.67, 1.16, -2.4, materials.paper);
    addFloorBox(THREE, scene, 0.18, 0.055, 0.16, deskX - 0.72, 1.13, -2.45, materials.dark);
    addFloorBox(THREE, scene, 0.025, 0.22, 0.025, deskX - 0.72, 1.27, -2.45, materials.metal);
    addFloorBox(THREE, scene, deskWidth - 0.08, 0.76, 0.055, deskX, 1.72, -1.67, materials.glass);
    addFloorBox(THREE, scene, deskWidth + 0.1, 0.07, 0.1, deskX, 1.35, -1.67, materials.metal);
    addFloorBox(THREE, scene, 0.34, 0.38, 0.055, deskX - deskWidth * 0.34, 1.72, -1.62, materials.metal);
    addFloorBox(THREE, scene, 0.34, 0.38, 0.055, deskX + deskWidth * 0.34, 1.72, -1.62, materials.metal);
    const chairSeat = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.37, 0.12, 16), materials.seat);
    chairSeat.position.set(deskX, 0.52, -4.15);
    chairSeat.castShadow = true;
    scene.add(chairSeat);
    addFloorBox(THREE, scene, 0.57, 0.63, 0.1, deskX, 0.88, -4.4, materials.seat);
    const officerBody = new THREE.Mesh(officerGeometry, materials.officer);
    officerBody.position.set(deskX, 0.78, -3.62);
    officerBody.castShadow = true;
    scene.add(officerBody);
    const officerHead = new THREE.Mesh(headGeometry, materials.skin);
    officerHead.position.set(deskX, 1.45, -3.62);
    officerHead.castShadow = true;
    scene.add(officerHead);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.12, 12), materials.dark);
    cap.position.set(deskX, 1.64, -3.62);
    cap.castShadow = true;
    scene.add(cap);
    addFloorBox(THREE, scene, 0.18, 0.19, 0.045, deskX - 0.1, 0.92, -3.43, materials.badge);
    addFloorBox(THREE, scene, 0.16, 0.1, 0.08, deskX + 0.18, 1.18, -3.52, materials.metal);
    const sleeves = [];
    const hands = [];
    for (const side of [-1, 1]) {
      const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.28, 3, 6), materials.officer);
      sleeve.position.set(deskX + side * 0.25, 0.91, -3.53);
      sleeve.rotation.z = side * 0.32;
      sleeve.castShadow = true;
      scene.add(sleeve);
      sleeves.push(sleeve);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), materials.skin);
      hand.position.set(deskX + side * 0.32, 0.77, -3.38);
      scene.add(hand);
      hands.push(hand);
    }
    officerAnimations.push({ head: officerHead, cap, sleeves, hands, phase: deskIndex * 1.73, deskX });
  }

  for (const chairX of [-8.1, -6.3, -4.5, 4.5, 6.3, 8.1]) {
    addFloorBox(THREE, scene, 0.92, 0.16, 0.68, chairX, 0.58, 6.0, materials.seat);
    addFloorBox(THREE, scene, 0.92, 0.78, 0.12, chairX, 1.01, 6.28, materials.seat);
    addFloorBox(THREE, scene, 0.08, 0.58, 0.08, chairX - 0.34, 0.29, 5.93, materials.metal);
    addFloorBox(THREE, scene, 0.08, 0.58, 0.08, chairX + 0.34, 0.29, 5.93, materials.metal);
    addFloorBox(THREE, scene, 0.07, 0.24, 0.68, chairX - 0.49, 0.73, 6.0, materials.metal);
    addFloorBox(THREE, scene, 0.07, 0.24, 0.68, chairX + 0.49, 0.73, 6.0, materials.metal);
  }

  addFloorPlane(THREE, scene, 3.6, 2.45, 8.95, -5.7, materials.service, 0.03);
  addFloorBox(THREE, scene, 0.12, 2.9, 2.45, 7.18, 1.45, -5.72, materials.wall);
  addFloorBox(THREE, scene, 1.18, 2.9, 0.12, 7.72, 1.45, -4.48, materials.wall);
  addFloorBox(THREE, scene, 1.12, 2.9, 0.12, 10.18, 1.45, -4.48, materials.wall);
  addFloorBox(THREE, scene, 1.24, 2.45, 0.075, 8.92, 1.24, -4.53, materials.woodLight);
  addFloorBox(THREE, scene, 0.58, 0.58, 0.04, 8.92, 1.76, -4.48, materials.glass);
  addFloorBox(THREE, scene, 0.08, 0.27, 0.1, 9.46, 1.2, -4.43, materials.metal);
  addFloorBox(THREE, scene, 0.13, 0.3, 0.08, 9.68, 1.26, -4.37, materials.dark);
  addFloorBox(THREE, scene, 0.055, 0.12, 0.035, 9.68, 1.32, -4.31, materials.light);
  addFloorBox(THREE, scene, 1.7, 0.12, 0.82, 9.0, 0.82, -5.65, materials.woodLight);
  addFloorBox(THREE, scene, 1.5, 0.07, 0.68, 9.0, 0.91, -5.65, materials.wood);
  for (const end of [-0.62, 0.62]) {
    addFloorBox(THREE, scene, 0.08, 0.78, 0.08, 9.0 + end, 0.39, -5.92, materials.dark);
    addFloorBox(THREE, scene, 0.08, 0.78, 0.08, 9.0 + end, 0.39, -5.38, materials.dark);
  }
  for (const chairZ of [-4.98, -6.35]) {
    addFloorBox(THREE, scene, 0.54, 0.12, 0.56, 9.0, 0.52, chairZ, materials.seat);
    addFloorBox(THREE, scene, 0.54, 0.62, 0.1, 9.0, 0.9, chairZ + (chairZ > -5.6 ? 0.22 : -0.22), materials.seat);
    addFloorBox(THREE, scene, 0.07, 0.44, 0.07, 8.78, 0.22, chairZ, materials.metal);
    addFloorBox(THREE, scene, 0.07, 0.44, 0.07, 9.22, 0.22, chairZ, materials.metal);
  }
  const interviewSign = new THREE.Mesh(
    new THREE.PlaneGeometry(1.7, 0.42),
    makeStationSignMaterial(THREE, "INTERVIEW 01", "SECURE ROOM", "#405a55")
  );
  interviewSign.position.set(8.92, 2.42, -4.39);
  scene.add(interviewSign);
  addFloorBox(THREE, scene, 0.36, 0.23, 0.1, 9.2, 2.72, -6.8, materials.dark);
  addFloorBox(THREE, scene, 0.14, 0.08, 0.07, 9.2, 2.72, -6.72, materials.coral);

  const eventCount = results?.events.length ?? 0;
  const bodyMaterial = new THREE.MeshStandardMaterial({ color: "#ffffff", vertexColors: true, roughness: 0.76 });
  const citizenTorsoGeometry = new THREE.CapsuleGeometry(0.17, 0.38, 3, 7);
  const citizenHeadGeometry = new THREE.SphereGeometry(0.14, 10, 8);
  const citizenLimbGeometry = new THREE.CapsuleGeometry(0.055, 0.25, 3, 6);
  const citizenLegGeometry = new THREE.CapsuleGeometry(0.07, 0.29, 3, 6);
  const citizenShoeGeometry = new THREE.BoxGeometry(0.14, 0.085, 0.24);
  const citizenMarkerGeometry = new THREE.SphereGeometry(0.068, 8, 6);
  const citizenBodies = new THREE.InstancedMesh(citizenTorsoGeometry, bodyMaterial, Math.max(1, eventCount));
  const citizenHeads = new THREE.InstancedMesh(headGeometry, materials.skin, Math.max(1, eventCount));
  const citizenArmsLeft = new THREE.InstancedMesh(citizenLimbGeometry, bodyMaterial, Math.max(1, eventCount));
  const citizenArmsRight = new THREE.InstancedMesh(citizenLimbGeometry, bodyMaterial, Math.max(1, eventCount));
  const citizenLegsLeft = new THREE.InstancedMesh(citizenLegGeometry, materials.dark, Math.max(1, eventCount));
  const citizenLegsRight = new THREE.InstancedMesh(citizenLegGeometry, materials.dark, Math.max(1, eventCount));
  const citizenShoesLeft = new THREE.InstancedMesh(citizenShoeGeometry, materials.black, Math.max(1, eventCount));
  const citizenShoesRight = new THREE.InstancedMesh(citizenShoeGeometry, materials.black, Math.max(1, eventCount));
  const citizenMarkers = new THREE.InstancedMesh(
    citizenMarkerGeometry,
    new THREE.MeshStandardMaterial({ color: "#ffffff", vertexColors: true, emissive: "#263b30", emissiveIntensity: 0.16 }),
    Math.max(1, eventCount)
  );
  citizenBodies.count = eventCount;
  citizenHeads.count = eventCount;
  const citizenMeshes = [citizenBodies, citizenHeads, citizenArmsLeft, citizenArmsRight, citizenLegsLeft, citizenLegsRight, citizenShoesLeft, citizenShoesRight, citizenMarkers];
  for (const mesh of citizenMeshes) {
    mesh.count = eventCount;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }

  const sceneState = {
    THREE,
    scene,
    camera,
    cameraHome,
    targetHome,
    controls,
    renderer,
    canvas,
    citizenBodies,
    citizenHeads,
    citizenArmsLeft,
    citizenArmsRight,
    citizenLegsLeft,
    citizenLegsRight,
    citizenShoesLeft,
    citizenShoesRight,
    citizenMarkers,
    citizenMeshes,
    officerAnimations,
    entryDoorPanels,
    queueDisplay,
    doorEventTimes: (results?.events ?? [])
      .flatMap((event) => [event.arrival_min, event.service_end_min])
      .sort((left, right) => left - right),
    events: results?.events ?? [],
    deskStart,
    deskSpacing,
    officers
  };
  resizeThreeScene(sceneState);
  return sceneState;
}

async function initializeThreeScene() {
  const canvas = document.querySelector("#floor-three");
  if (!canvas || activePage !== "floor" || floorView !== "3d") return;
  if (threeSceneState?.canvas === canvas) {
    resizeThreeScene(threeSceneState);
    return;
  }
  disposeThreeScene();
  const status = document.querySelector("#scene-status");
  status.hidden = false;
  status.textContent = "Loading 3D station";
  try {
    const [THREE, controlsModule] = await getThreeModules();
    if (!canvas.isConnected || activePage !== "floor" || floorView !== "3d") return;
    threeSceneState = createThreeStation(THREE, controlsModule.OrbitControls, canvas);
    status.hidden = true;
  } catch (error) {
    if (!canvas.isConnected || activePage !== "floor") return;
    floorView = "2d";
    document.querySelector("#station-stage").dataset.view = "2d";
    document.querySelector("#floor-three").hidden = true;
    document.querySelector("#floor-canvas").hidden = false;
    document.querySelectorAll("[data-floor-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.floorView === floorView));
    });
    status.hidden = false;
    status.textContent = "3D unavailable. 2D plan active.";
    showToast(`Three.js could not load: ${error.message}`);
  }
}

function resizeThreeScene(sceneState = threeSceneState) {
  if (!sceneState) return;
  const stage = document.querySelector("#station-stage");
  if (!stage) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  if (!width || !height) return;
  sceneState.camera.aspect = width / height;
  sceneState.camera.updateProjectionMatrix();
  sceneState.renderer.setSize(width, height, false);
}

function updateThreeCitizens(simulationMinute) {
  const sceneState = threeSceneState;
  if (!sceneState) return 0;
  const {
    THREE,
    citizenBodies,
    citizenHeads,
    citizenArmsLeft,
    citizenArmsRight,
    citizenLegsLeft,
    citizenLegsRight,
    citizenShoesLeft,
    citizenShoesRight,
    citizenMarkers,
    events
  } = sceneState;
  const completedDuration = 8;
  const completedIndices = [];
  const waitingEvents = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event.arrival_min <= simulationMinute && event.service_start_min > simulationMinute)
    .sort((left, right) => left.event.arrival_min - right.event.arrival_min);
  const waitingRank = new Map(waitingEvents.map(({ index }, rank) => [index, rank]));
  for (let index = 0; index < events.length; index += 1) {
    if (events[index].service_end_min <= simulationMinute && simulationMinute - events[index].service_end_min <= completedDuration) completedIndices.push(index);
  }
  const recentCompletedIndices = completedIndices.slice(-8);
  const recentCompleted = new Set(recentCompletedIndices);
  const dummy = new THREE.Object3D();
  const markerColors = {
    waiting: new THREE.Color("#d87554"),
    service: new THREE.Color("#54859a"),
    completed: new THREE.Color("#28715c")
  };
  const outfitColors = ["#637c84", "#85705d", "#687d68", "#806f7b", "#b67c5e", "#60748b", "#97856a"]
    .map((color) => new THREE.Color(color));
  const recentCompletedRank = new Map(recentCompletedIndices.map((eventIndex, rank) => [eventIndex, rank]));
  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  const smoothStep = (value) => {
    const progress = clamp01(value);
    return progress * progress * (3 - 2 * progress);
  };
  const queuePosition = (rank) => {
    const safeRank = Math.min(rank, 29);
    const row = Math.floor(safeRank / 6);
    const column = safeRank % 6;
    return { x: -6.25 + (row % 2 === 0 ? column : 5 - column) * 2.5, z: 5.0 - row * 0.92 };
  };
  const entrancePosition = { x: 10.35, z: 4.5 };
  const walkInDuration = 8;
  const walkToDeskDuration = 11;
  const elapsedSeconds = animationElapsedMs / 1000;
  const phaseOffset = (citizenId) => elapsedSeconds * 7.2 + citizenId * 1.91;
  const positionInstance = (mesh, index, x, y, z, rotateX, rotateY, rotateZ, scale) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rotateX, rotateY, rotateZ);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
  };
  let occupied = 0;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const slot = queuePosition(waitingRank.get(index) ?? index);
    let position = entrancePosition;
    let citizenState = "waiting";
    let visible = true;
    let walking = false;
    let facing = Math.PI / 2;
    let atServiceWindow = false;
    if (simulationMinute < event.arrival_min) {
      visible = false;
    } else if (event.service_end_min <= simulationMinute) {
      const timeSinceCompletion = simulationMinute - event.service_end_min;
      if (!recentCompleted.has(index)) visible = false;
      const completionRank = recentCompletedRank.get(index) ?? 0;
      const exitProgress = smoothStep(timeSinceCompletion / completedDuration);
      const deskIndex = Math.max(0, Math.min(sceneState.officers - 1, event.desk - 1));
      const deskX = sceneState.deskStart + deskIndex * sceneState.deskSpacing;
      const corridor = { x: 8.35, z: -0.75 };
      const exit = { x: 10.35 - completionRank * 0.32, z: 4.5 };
      const firstLegProgress = smoothStep(exitProgress / 0.52);
      if (exitProgress < 0.52) {
        position = {
          x: deskX + (corridor.x - deskX) * firstLegProgress,
          z: -1.0 + (corridor.z + 1.0) * firstLegProgress
        };
      } else {
        const secondLegProgress = smoothStep((exitProgress - 0.52) / 0.48);
        position = {
          x: corridor.x + (exit.x - corridor.x) * secondLegProgress,
          z: corridor.z + (exit.z - corridor.z) * secondLegProgress
        };
      }
      walking = timeSinceCompletion < completedDuration;
      facing = Math.PI / 2;
      citizenState = "completed";
    } else if (event.service_start_min <= simulationMinute) {
      const deskIndex = Math.max(0, Math.min(sceneState.officers - 1, event.desk - 1));
      const deskX = sceneState.deskStart + deskIndex * sceneState.deskSpacing;
      const serviceDuration = Math.max(0.1, event.service_end_min - event.service_start_min);
      const deskApproachDuration = Math.min(walkToDeskDuration, serviceDuration * 0.18);
      const walkProgress = smoothStep((simulationMinute - event.service_start_min) / deskApproachDuration);
      position = {
        x: slot.x + (deskX - slot.x) * walkProgress,
        z: slot.z + (-1.0 - slot.z) * walkProgress
      };
      walking = simulationMinute - event.service_start_min < deskApproachDuration;
      atServiceWindow = !walking;
      facing = 0;
      citizenState = "service";
      occupied += 1;
    } else {
      const waitingDuration = Math.max(0, event.service_start_min - event.arrival_min);
      const approachDuration = Math.min(walkInDuration, Math.max(0.25, waitingDuration * 0.34));
      const walkProgress = smoothStep((simulationMinute - event.arrival_min) / approachDuration);
      const approach = { x: 8.15, z: 4.65 };
      if (walkProgress < 0.55) {
        const entryProgress = smoothStep(walkProgress / 0.55);
        position = {
          x: entrancePosition.x + (approach.x - entrancePosition.x) * entryProgress,
          z: entrancePosition.z + (approach.z - entrancePosition.z) * entryProgress
        };
      } else {
        const queueProgress = smoothStep((walkProgress - 0.55) / 0.45);
        position = {
          x: approach.x + (slot.x - approach.x) * queueProgress,
          z: approach.z + (slot.z - approach.z) * queueProgress
        };
      }
      walking = simulationMinute - event.arrival_min < approachDuration;
      facing = Math.atan2(slot.x - entrancePosition.x, slot.z - entrancePosition.z);
    }

    const scale = visible ? 1 : 0;
    const phase = phaseOffset(event.citizen_id);
    const stride = walking ? Math.sin(phase) * 0.52 : 0;
    const bounce = walking ? Math.abs(Math.sin(phase * 2)) * 0.055 : Math.sin(phase * 0.55) * 0.012;
    const armSwing = walking ? Math.cos(phase) * 0.42 : atServiceWindow ? Math.sin(phase * 1.6) * 0.18 : Math.sin(phase * 0.55) * 0.035;
    const centerY = bounce;
    const leftArmAngle = atServiceWindow ? -0.72 + armSwing : armSwing;
    const rightArmAngle = atServiceWindow ? -0.72 - armSwing : -armSwing;
    const bodyColor = outfitColors[(event.citizen_id - 1) % outfitColors.length];
    positionInstance(citizenBodies, index, position.x, 0.96 + centerY, position.z, 0, facing, 0, scale);
    citizenBodies.setColorAt(index, bodyColor);
    positionInstance(citizenHeads, index, position.x, 1.56 + centerY, position.z, 0, facing, 0, scale);
    positionInstance(citizenArmsLeft, index, position.x - 0.235, 1.04 + centerY, position.z, leftArmAngle, facing, 0, scale);
    positionInstance(citizenArmsRight, index, position.x + 0.235, 1.04 + centerY, position.z, rightArmAngle, facing, 0, scale);
    citizenArmsLeft.setColorAt(index, bodyColor);
    citizenArmsRight.setColorAt(index, bodyColor);
    positionInstance(citizenLegsLeft, index, position.x - 0.105, 0.39 + centerY, position.z, stride, facing, 0, scale);
    positionInstance(citizenLegsRight, index, position.x + 0.105, 0.39 + centerY, position.z, -stride, facing, 0, scale);
    positionInstance(citizenShoesLeft, index, position.x - 0.105 + Math.sin(stride) * 0.11, 0.1 + centerY, position.z + Math.cos(stride) * 0.1, 0, facing, stride * 0.35, scale);
    positionInstance(citizenShoesRight, index, position.x + 0.105 - Math.sin(stride) * 0.11, 0.1 + centerY, position.z - Math.cos(stride) * 0.1, 0, facing, -stride * 0.35, scale);
    positionInstance(citizenMarkers, index, position.x, 1.91 + centerY, position.z, 0, 0, 0, scale);
    citizenMarkers.setColorAt(index, markerColors[citizenState]);
  }
  for (const mesh of sceneState.citizenMeshes) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
  return occupied;
}

function currentSimulationMinute() {
  return floorMaxTime ? (animationElapsedMs / 1000 * floorMaxTime / 60) % floorMaxTime : 0;
}

function animateEntryDoors(simulationMinute) {
  if (!threeSceneState) return;
  let openAmount = 0;
  for (const eventTime of threeSceneState.doorEventTimes) {
    const relativeTime = simulationMinute - eventTime;
    if (relativeTime > 1.5) break;
    if (relativeTime < -0.4) continue;
    const progress = relativeTime < 0 ? (relativeTime + 0.4) / 0.4 : 1 - relativeTime / 1.5;
    const eased = Math.max(0, Math.min(1, progress));
    openAmount = Math.max(openAmount, eased * eased * (3 - 2 * eased));
  }
  for (const door of threeSceneState.entryDoorPanels) {
    door.panel.position.z = door.baseZ + door.side * openAmount * 1.5;
  }
}

function animateQueueDisplay(simulationMinute) {
  if (!threeSceneState) return;
  let activeEvent = null;
  let waitingCount = 0;
  for (const event of threeSceneState.events) {
    if (event.service_start_min <= simulationMinute && event.service_end_min > simulationMinute && !activeEvent) {
      activeEvent = event;
    }
    if (event.arrival_min <= simulationMinute && event.service_start_min > simulationMinute) waitingCount += 1;
  }
  threeSceneState.queueDisplay.update(activeEvent, waitingCount);
}

function animateStationOfficers() {
  if (!threeSceneState) return;
  const elapsedSeconds = animationElapsedMs / 1000;
  for (const officer of threeSceneState.officerAnimations) {
    const typing = Math.sin(elapsedSeconds * 5 + officer.phase);
    const glance = Math.sin(elapsedSeconds * 0.72 + officer.phase) * 0.12;
    officer.head.rotation.y = glance;
    officer.head.rotation.x = Math.cos(elapsedSeconds * 0.58 + officer.phase) * 0.025;
    officer.cap.rotation.y = glance;
    officer.sleeves[0].rotation.x = 0.16 + typing * 0.11;
    officer.sleeves[1].rotation.x = 0.16 - typing * 0.11;
    officer.hands[0].position.z = -3.38 + Math.max(0, typing) * 0.06;
    officer.hands[1].position.z = -3.38 + Math.max(0, -typing) * 0.06;
    officer.hands[0].position.x = officer.deskX - 0.32 + Math.max(0, typing) * 0.035;
    officer.hands[1].position.x = officer.deskX + 0.32 - Math.max(0, -typing) * 0.035;
  }
}

function updateFloorReadout(simulationMinute, occupied) {
  const events = results?.events ?? [];
  const arrived = events.filter((event) => event.arrival_min <= simulationMinute).length;
  const minute = Math.floor(simulationMinute);
  document.querySelector("#floor-minute").textContent = `${formatNumber(simulationMinute, 1)} min`;
  document.querySelector("#floor-arrivals").textContent = String(arrived);
  document.querySelector("#floor-occupied").textContent = `${occupied} / ${state.officers}`;
  document.querySelector("#floor-time").textContent = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function drawFloor2D(simulationMinute) {
  const canvas = document.querySelector("#floor-canvas");
  if (!canvas || !results) return;
  const context = canvas.getContext("2d");
  const { width, height } = fitCanvas(canvas, context);
  const events = results.events;
  const officers = Number(state.officers);
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#e8eee8";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#cfdbd2";
  context.fillRect(0, height * .38, width, height * .24);
  context.strokeStyle = "#becdc2";
  context.setLineDash([6, 6]);
  context.beginPath(); context.moveTo(0, height * .5); context.lineTo(width, height * .5); context.stroke(); context.setLineDash([]);
  const deskWidth = Math.min(90, width / Math.max(2, officers + 1));
  const gap = (width - deskWidth * officers) / (officers + 1);
  const deskY = height * .15;
  const serviceY = height * .29;
  for (let index = 0; index < officers; index += 1) {
    const deskX = gap + index * (deskWidth + gap);
    context.fillStyle = "#1d3733";
    context.fillRect(deskX, deskY, deskWidth, 34);
    context.fillStyle = "#f4f5ef";
    context.font = "10px Bahnschrift, Aptos, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(`DESK ${index + 1}`, deskX + deskWidth / 2, deskY + 17);
    context.fillStyle = "#54859a";
    context.fillRect(deskX + deskWidth * .4, deskY + 43, deskWidth * .2, 13);
  }
  const active = events.filter((event) => event.arrival_min <= simulationMinute && event.service_end_min > simulationMinute);
  let waitingIndex = 0;
  let occupied = 0;
  active.forEach((event) => {
    const inService = event.service_start_min <= simulationMinute;
    let x;
    let y;
    let color;
    if (inService) {
      const desk = Math.max(0, Math.min(officers - 1, event.desk - 1));
      const deskX = gap + desk * (deskWidth + gap);
      const progress = (simulationMinute - event.service_start_min) / Math.max(.001, event.service_end_min - event.service_start_min);
      x = deskX + deskWidth * (.25 + .5 * progress);
      y = serviceY;
      color = "#54859a";
      occupied += 1;
    } else {
      x = Math.max(24, width * .09 + (waitingIndex % 8) * 23);
      y = height * .68 + Math.floor(waitingIndex / 8) * 23;
      color = "#d87554";
      waitingIndex += 1;
    }
    context.beginPath(); context.arc(x, y, 6, 0, Math.PI * 2); context.fillStyle = color; context.fill();
    context.fillStyle = "#31413b"; context.font = "8px Bahnschrift, Aptos, sans-serif"; context.textAlign = "center";
    context.fillText(String(event.citizen_id), x, y + 15);
  });
  const completed = events.filter((event) => event.service_end_min <= simulationMinute).slice(-8);
  completed.forEach((event, index) => {
    const x = width - 18 - index * 21;
    const y = height * .78;
    context.beginPath(); context.arc(x, y, 5, 0, Math.PI * 2); context.fillStyle = "#28715c"; context.fill();
    context.fillStyle = "#31413b"; context.font = "8px Bahnschrift, Aptos, sans-serif"; context.textAlign = "center";
    context.fillText(String(event.citizen_id), x, y + 14);
  });
  context.fillStyle = "#52645a";
  context.textAlign = "left";
  context.font = "9px Bahnschrift, Aptos, sans-serif";
  context.fillText("PUBLIC WAITING AREA", 14, height * .88);
  context.textAlign = "right";
  context.fillText("COMPLETED RECORDS", width - 14, height * .88);
  return occupied;
}

function paintFloor(time, scheduleNext = true) {
  if (!animationPaused) {
    if (animationLastFrameAt) animationElapsedMs += Math.max(0, time - animationLastFrameAt) * simulationSpeed;
    animationLastFrameAt = time;
  }
  const simulationMinute = currentSimulationMinute();
  let occupied = 0;
  if (floorView === "2d") {
    occupied = drawFloor2D(simulationMinute) ?? 0;
  } else if (threeSceneState) {
    occupied = updateThreeCitizens(simulationMinute);
    animateEntryDoors(simulationMinute);
    animateQueueDisplay(simulationMinute);
    animateStationOfficers();
    threeSceneState.controls.update();
    threeSceneState.renderer.render(threeSceneState.scene, threeSceneState.camera);
  }
  updateFloorReadout(simulationMinute, occupied);
  if (scheduleNext && activePage === "floor") animationFrame = requestAnimationFrame(paintFloor);
}

function setFloorView(view) {
  floorView = view;
  const stage = document.querySelector("#station-stage");
  const twoDimensionalCanvas = document.querySelector("#floor-canvas");
  const threeDimensionalCanvas = document.querySelector("#floor-three");
  if (!stage || !twoDimensionalCanvas || !threeDimensionalCanvas) return;
  stage.dataset.view = view;
  twoDimensionalCanvas.hidden = view !== "2d";
  threeDimensionalCanvas.hidden = view !== "3d";
  document.querySelectorAll("[data-floor-view]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.floorView === view));
  });
  const status = document.querySelector("#scene-status");
  if (view === "3d") {
    status.hidden = Boolean(threeSceneState);
    initializeThreeScene();
  } else {
    status.hidden = true;
    drawFloor2D(currentSimulationMinute());
  }
  paintFloor(performance.now(), false);
}

function startFloorAnimation() {
  stopFloorAnimation();
  animationElapsedMs = 0;
  animationLastFrameAt = 0;
  animationPaused = false;
  floorMaxTime = Math.max(1, ...(results?.events ?? []).map((event) => event.service_end_min));
  const playButton = document.querySelector("#play-floor");
  const resetCameraButton = document.querySelector("#reset-floor-view");
  const speedButton = document.querySelector("#speed-trigger");
  const speedPopover = document.querySelector("#speed-popover");
  const speedInput = document.querySelector("#sim-speed");
  playButton?.addEventListener("click", () => {
    animationPaused = !animationPaused;
    playButton.textContent = animationPaused ? "Resume playback" : "Pause playback";
    animationLastFrameAt = animationPaused ? 0 : performance.now();
    if (animationPaused) {
      paintFloor(performance.now(), false);
    }
  });
  resetCameraButton?.addEventListener("click", () => {
    if (!threeSceneState) return;
    threeSceneState.camera.position.copy(threeSceneState.cameraHome);
    threeSceneState.controls.target.copy(threeSceneState.targetHome);
    threeSceneState.controls.update();
    paintFloor(performance.now(), false);
  });
  speedButton?.addEventListener("click", () => {
    speedPopover.hidden = !speedPopover.hidden;
    speedButton.setAttribute("aria-expanded", String(!speedPopover.hidden));
  });
  speedInput?.addEventListener("input", () => {
    simulationSpeed = Number(speedInput.value);
    const label = `${simulationSpeed.toFixed(1)}×`;
    document.querySelector("#speed-readout").textContent = label;
    document.querySelector("#speed-button-value").textContent = label;
    if (animationPaused) paintFloor(performance.now(), false);
  });
  document.querySelectorAll("[data-floor-view]").forEach((button) => {
    button.addEventListener("click", () => setFloorView(button.dataset.floorView));
  });
  setFloorView(floorView);
  animationFrame = requestAnimationFrame(paintFloor);
}

function stopFloorAnimation() {
  if (animationFrame !== null) cancelAnimationFrame(animationFrame);
  animationFrame = null;
  animationPaused = true;
  animationLastFrameAt = 0;
  disposeThreeScene();
}

function disposeThreeScene() {
  if (!threeSceneState) return;
  threeSceneState.controls.dispose();
  threeSceneState.scene.traverse((object) => {
    object.geometry?.dispose();
    if (Array.isArray(object.material)) object.material.forEach((material) => {
      material.map?.dispose();
      material.dispose();
    });
    else {
      object.material?.map?.dispose();
      object.material?.dispose();
    }
  });
  threeSceneState.renderer.dispose();
  threeSceneState = null;
}

document.querySelector("#main-nav").addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");
  if (!button) return;
  activePage = button.dataset.page;
  renderPage();
});

document.querySelector("#download-json").addEventListener("click", () => {
  if (results) downloadFromServer("results.json");
});
document.querySelector("#download-csv").addEventListener("click", () => {
  if (results) downloadFromServer("events.csv");
});
window.addEventListener("resize", () => {
  if (activePage === "queue") drawQueueCharts();
  if (activePage === "floor") {
    resizeThreeScene();
    paintFloor(performance.now(), false);
  }
});

renderPage();
loadResults();