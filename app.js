// ==========================================
// PWH EOD BANKING ENGINE — MAIN APPLICATION
// Multi-user | Firebase-backed | Role-aware
// ==========================================

import { db }                              from "./firebase-config.js";
import { signIn, signOutUser, sendPasswordReset, initAuthObserver, isAdmin, isManager, resetInactivityTimer, clearInactivityTimer, getCurrentUser } from "./auth.js";
import { ALL_OUTLETS, ALL_CHANNELS, TILL_TENDERS, getActiveOutlets, getConfig, loadHotelConfig, setHotelId, setOutletVisible } from "./hotel-config.js";
import { getBlankDayData, loadOrCreateDay, saveDay, subscribeToDayUpdates, writeAuditLog, fetchAuditLog, fetchDateRange, migrateFromLocalStorage } from "./db.js";
import { processDailyFinancials, calculateVoucherDeductions, calculateTillDifferences, calculateBankingChannels, getServiceChargeTotals, runDiagnostics } from "./engine.js";
import { complianceDocs }                  from "./compliance.js";

const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || "0";
const APP_VERSION_LABEL = `v${APP_VERSION}`;

function applyVersionLabels() {
  const badge = document.getElementById("app-version-badge");
  const loginFooter = document.getElementById("app-version-footer-login");
  const mainFooter = document.getElementById("app-version-footer-main");

  if (badge) badge.innerText = APP_VERSION_LABEL;
  if (loginFooter) loginFooter.innerText = `Version ${APP_VERSION_LABEL}`;
  if (mainFooter) mainFooter.innerText = `Version ${APP_VERSION_LABEL}`;
}

// ==========================================
// RUNTIME STATE
// ==========================================
let state = {
  activeDay:      null,
  selectedDate:   "",
  activeTab:      "dashboard",
  dayUnsubscribe: null,   // Firestore real-time listener cleanup fn
  isSaving:       false,
  saveQueue:      null    // Debounce handle for batch saves
};

// ==========================================
// DEBOUNCED SAVE — avoids hammering Firestore on every keystroke
// ==========================================
function scheduleSave() {
  state.isSaving = false;
  clearTimeout(state.saveQueue);
  setSyncStatus("pending");
  state.saveQueue = setTimeout(async () => {
    if (!state.activeDay) return;
    state.isSaving = true;
    try {
      await saveDay(state.selectedDate, state.activeDay);
      setSyncStatus("synced");
    } catch (err) {
      console.error("Save error:", err);
      setSyncStatus("error");
    }
    state.isSaving = false;
  }, 800);
}

// ==========================================
// SYNC INDICATOR
// ==========================================
function setSyncStatus(status) {
  const dot   = document.getElementById("sync-dot");
  const label = document.getElementById("sync-label");
  if (!dot || !label) return;
  dot.className = "sync-dot";
  if (status === "synced")  { dot.classList.add("synced");  label.innerText = "Synced";  }
  if (status === "pending") { dot.classList.add("pending"); label.innerText = "Saving…"; }
  if (status === "error")   { dot.classList.add("error");   label.innerText = "Offline"; }
}

// ==========================================
// DATE UTILITIES
// ==========================================
function todayString() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm   = String(d.getMonth() + 1).padStart(2, "0");
  const dd   = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function shiftDate(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function getPdqTipsTotal(day) {
  if (!day?.pdqEodTotals) return 0;
  return Object.values(day.pdqEodTotals).reduce((sum, row) => sum + (row?.tips || 0), 0);
}

function getTillPaymentTotals(day) {
  const totals = { cash: 0, card: 0, amex: 0, total: 0 };
  if (!day?.tillReadings) return totals;

  Object.values(day.tillReadings).forEach(tenders => {
    totals.cash += tenders?.cash?.physicalCount || 0;
    totals.card += tenders?.card?.physicalCount || 0;
    totals.amex += tenders?.amex?.physicalCount || 0;
  });

  totals.total = totals.cash + totals.card + totals.amex;
  return totals;
}

function getVoucherDeductionsByCategory(day, activeOuts) {
  const vouchers = day?.vouchers || [];
  const totals = { food:0, drink:0, funcFood:0, funcDrink:0, tempDrink:0, gardenFood:0, gardenDrink:0 };

  activeOuts.forEach(out => {
    const data = day.departmentalTakings?.[out.id] || {};
    vouchers.filter(v => v.bar === out.name).forEach(v => {
      v.totalFood = data.food || 0;
      v.totalDrink = data.drink || 0;
      v.totalFuncFood = data.funcFood || 0;
      v.totalFuncDrink = data.funcDrink || 0;
      v.totalTempDrink = data.tempDrink || 0;
      v.totalGardenFood = data.gardenFood || 0;
      v.totalGardenDrink = data.gardenDrink || 0;
      const ded = calculateVoucherDeductions(v);
      totals.food += ded.foodDed;
      totals.drink += ded.drinkDed;
      totals.funcFood += ded.funcFoodDed;
      totals.funcDrink += ded.funcDrinkDed;
      totals.tempDrink += ded.tempDrinksDed;
      totals.gardenFood += ded.gardenFoodDed;
      totals.gardenDrink += ded.gardenDrinkDed;
    });
  });

  return totals;
}

function ensureSalonMirrorState() {
  if (!state.activeDay) return null;
  if (!state.activeDay.salonMirror) state.activeDay.salonMirror = {};
  const m = state.activeDay.salonMirror;

  const terminals =
    (state.activeDay.receptionCardTerminals?.s41 || 0) +
    (state.activeDay.receptionCardTerminals?.t41 || 0) +
    (state.activeDay.receptionCardTerminals?.u41 || 0) +
    (state.activeDay.receptionCardTerminals?.v41 || 0);

  const defaults = {
    c5: state.activeDay.salonRevenue?.treatments || 0,
    d5: state.activeDay.salonRevenue?.products || 0,
    f5: state.activeDay.salonTakedown?.cashActive ? (state.activeDay.salonTakedown?.cashVal || 0) : 0,
    g5: state.activeDay.salonTakedown?.cardActive ? (state.activeDay.salonTakedown?.cardVal || 0) : 0,
    h5: state.activeDay.salonTakedown?.amexActive ? (state.activeDay.salonTakedown?.amexVal || 0) : 0,
    i5: terminals,
    j5: state.activeDay.serviceChargeSplit?.card || 0,
    k5: 0,
    sumifsG: 0,
    sumifsH: 0,
    p19: 0,
    q19: 0,
    r19: 0,
    d29: 0,
    i29: 0
  };

  Object.keys(defaults).forEach(key => {
    if (m[key] === undefined || m[key] === null || Number.isNaN(m[key])) m[key] = defaults[key];
  });

  return m;
}

function calculateSalonMirror(m) {
  const e5 = (m.c5 || 0) + (m.d5 || 0);
  const l5 = (m.f5 || 0) + (m.g5 || 0) + (m.h5 || 0) + (m.i5 || 0) + (m.j5 || 0) - (m.k5 || 0);
  const d7 = e5;
  const d8 = l5;
  const d9 = d8 - d7;
  const g9 = (m.c5 || 0) + d9 - (m.sumifsG || 0);
  const h9 = (m.d5 || 0) - (m.sumifsH || 0);
  const i9 = g9 + h9;
  const p24 = (m.f5 || 0) + (m.p19 || 0);
  const q24 = (m.g5 || 0) + (m.q19 || 0);
  const r24 = (m.h5 || 0) + (m.r19 || 0);

  return {
    e5, l5, d7, d8, d9, g9, h9, i9,
    p19: m.p19 || 0,
    q19: m.q19 || 0,
    r19: m.r19 || 0,
    p24,
    q24,
    r24,
    d29: m.d29 || 0,
    i29: m.i29 || 0
  };
}

function renderSalonFormulaMirror() {
  const card = document.getElementById("salon-formula-mirror-card");
  if (!card || !state.activeDay) return;

  const m = ensureSalonMirrorState();
  if (!m) return;

  const inputMap = {
    "sm-c5": "c5",
    "sm-d5": "d5",
    "sm-k5": "k5",
    "sm-f5": "f5",
    "sm-g5": "g5",
    "sm-h5": "h5",
    "sm-i5": "i5",
    "sm-j5": "j5",
    "sm-sumifs-g": "sumifsG",
    "sm-sumifs-h": "sumifsH",
    "sm-p19": "p19",
    "sm-q19": "q19",
    "sm-r19": "r19",
    "sm-d29": "d29",
    "sm-i29": "i29"
  };

  Object.entries(inputMap).forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el !== document.activeElement) el.value = m[key] || "";
    setupNumFieldValidation(el);
    el.oninput = ev => {
      m[key] = parseFloat(ev.target.value) || 0;
      scheduleSave();
      renderSalonFormulaMirror();
      renderDashboard();
    };
  });

  const out = calculateSalonMirror(m);
  const body = document.getElementById("salon-mirror-output-body");
  if (!body) return;

  const rows = [
    ["E5", "SUM(C5:D5)", out.e5],
    ["L5", "SUM(F5:J5)-K5", out.l5],
    ["D7", "=E5", out.d7],
    ["D8", "=L5", out.d8],
    ["D9", "=D8-D7", out.d9],
    ["G9", "=C5+D9-SUMIFS(...)", out.g9],
    ["H9", "=D5-SUMIFS(...)", out.h9],
    ["I9", "=SUM(G9:H9)", out.i9],
    ["P19", "=SUM(P4:P13)", out.p19],
    ["Q19", "=SUM(Q4:Q13)", out.q19],
    ["R19", "=SUM(R4:R13)", out.r19],
    ["P24", "=F5+P19", out.p24],
    ["Q24", "=G5+Q19", out.q24],
    ["R24", "=H5+R19", out.r24],
    ["D29", "=SUM(D14:D28)", out.d29],
    ["I29", "=SUM(I14:I28)", out.i29]
  ];

  body.innerHTML = rows.map(r => {
    const val = Number(r[2] || 0);
    const cls = Math.abs(val) > 0.009 ? (val > 0 ? "variance-pos" : "variance-neg") : "variance-zero";
    return `<tr><td>${r[0]}</td><td>${r[1]}</td><td class="${cls}" style="text-align:right;">${val.toFixed(2)}</td></tr>`;
  }).join("");
}

function renderSpreadsheetVsApp(metrics, targets, financials, voucherTotals, tipsContext, scContext) {
  const chBody = document.getElementById("svs-channels-body");
  const catBody = document.getElementById("svs-categories-body");
  if (!chBody || !catBody) return;

  const channels = [
    ["Cash", targets.cash || 0, metrics.cash || 0],
    ["Card", targets.card || 0, metrics.card || 0],
    ["Amex", targets.amex || 0, metrics.amex || 0],
    ["BACS", targets.bacs || 0, metrics.bacs || 0],
    ["Cheque", targets.cheque || 0, metrics.cheque || 0],
    ["Secure Trading", targets.secureTrading || 0, metrics.secureTrading || 0],
    ["ByTable", targets.byTable || 0, metrics.byTable || 0],
    ["Tips", tipsContext.rez || 0, tipsContext.app || 0],
    ["Service Charge", scContext.rez || 0, scContext.app || 0]
  ];

  let chSpreadsheetTotal = 0;
  let chAppTotal = 0;
  chBody.innerHTML = channels.map(([name, s, a]) => {
    chSpreadsheetTotal += s;
    chAppTotal += a;
    const d = s - a;
    const cls = Math.abs(d) > 0.009 ? (d > 0 ? "variance-pos" : "variance-neg") : "variance-zero";
    return `<tr><td>${name}</td><td style="text-align:right;">${s.toFixed(2)}</td><td style="text-align:right;">${a.toFixed(2)}</td><td class="${cls}" style="text-align:right;">${d.toFixed(2)}</td></tr>`;
  }).join("") + `<tr class="total-row"><td>Total</td><td style="text-align:right;">${chSpreadsheetTotal.toFixed(2)}</td><td style="text-align:right;">${chAppTotal.toFixed(2)}</td><td style="text-align:right;">${(chSpreadsheetTotal - chAppTotal).toFixed(2)}</td></tr>`;

  const activeOuts = getActiveOutlets();
  const gross = { food:0, drink:0, funcFood:0, funcDrink:0, tempDrink:0, gardenFood:0, gardenDrink:0 };
  activeOuts.forEach(out => {
    const d = state.activeDay.departmentalTakings?.[out.id] || {};
    gross.food += d.food || 0;
    gross.drink += d.drink || 0;
    gross.funcFood += d.funcFood || 0;
    gross.funcDrink += d.funcDrink || 0;
    gross.tempDrink += d.tempDrink || 0;
    gross.gardenFood += d.gardenFood || 0;
    gross.gardenDrink += d.gardenDrink || 0;
  });

  const cats = [
    ["Food", gross.food, voucherTotals.food || 0, financials.food || 0],
    ["Drink", gross.drink, voucherTotals.drink || 0, financials.drink || 0],
    ["Function Food", gross.funcFood, voucherTotals.funcFood || 0, financials.funcFood || 0],
    ["Function Drink", gross.funcDrink, voucherTotals.funcDrink || 0, financials.funcDrink || 0],
    ["Temp Drink", gross.tempDrink, voucherTotals.tempDrink || 0, financials.tempDrink || 0],
    ["Garden Food", gross.gardenFood, voucherTotals.gardenFood || 0, financials.gardenFood || 0],
    ["Garden Drink", gross.gardenDrink, voucherTotals.gardenDrink || 0, financials.gardenDrink || 0]
  ];

  let gTot = 0;
  let vTot = 0;
  let nTot = 0;
  catBody.innerHTML = cats.map(([name, g, v, n]) => {
    gTot += g;
    vTot += v;
    nTot += n;
    const spreadsheetNet = g - v;
    const d = spreadsheetNet - n;
    const cls = Math.abs(d) > 0.009 ? (d > 0 ? "variance-pos" : "variance-neg") : "variance-zero";
    return `<tr><td>${name}</td><td style="text-align:right;">${g.toFixed(2)}</td><td style="text-align:right;">${v.toFixed(2)}</td><td style="text-align:right;">${n.toFixed(2)}</td><td class="${cls}" style="text-align:right;">${d.toFixed(2)}</td></tr>`;
  }).join("") + `<tr class="total-row"><td>Total</td><td style="text-align:right;">${gTot.toFixed(2)}</td><td style="text-align:right;">${vTot.toFixed(2)}</td><td style="text-align:right;">${nTot.toFixed(2)}</td><td style="text-align:right;">${((gTot - vTot) - nTot).toFixed(2)}</td></tr>`;
}

async function setDate(newDate) {
  state.selectedDate = newDate;
  document.getElementById("selected-date").value = newDate;

  // Tear down old real-time listener
  if (state.dayUnsubscribe) {
    state.dayUnsubscribe();
    state.dayUnsubscribe = null;
  }

  // Load or create the day in Firestore
  setSyncStatus("pending");
  state.activeDay = await loadOrCreateDay(newDate);
  setSyncStatus("synced");

  // Subscribe to real-time updates (multi-user sync)
  state.dayUnsubscribe = subscribeToDayUpdates(newDate, (updatedDay) => {
    // Avoid unnecessary re-renders if data is exactly the same
    if (JSON.stringify(state.activeDay) === JSON.stringify(updatedDay)) return;
    
    state.activeDay = updatedDay;
    
    // Prevent ripping focus away from the user while they are actively typing.
    // The UI is already reflecting their local changes.
    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "SELECT" || activeEl.tagName === "TEXTAREA")) {
      return; 
    }
    
    refreshTabUI(state.activeTab);
    renderDashboard();
  });

  refreshTabUI(state.activeTab);
}

// ==========================================
// UI ROUTING — Sliding Panels
// ==========================================
function switchTab(tabId) {
  const current = document.querySelector(".module-panel.active");
  const target  = document.getElementById(`panel-${tabId}`);
  if (!target || current === target) return;

  document.querySelectorAll(".nav-item").forEach(item => {
    item.classList.toggle("active", item.getAttribute("data-target") === tabId);
  });

  if (current) {
    current.classList.remove("active");
    current.classList.add("slide-out");
    setTimeout(() => current.classList.remove("slide-out"), 400);
  }
  target.classList.add("active");

  const navItem = document.querySelector(`.nav-item[data-target="${tabId}"]`);
  document.getElementById("active-panel-title").innerText =
    navItem ? navItem.innerText.trim() : "Dashboard";

  state.activeTab = tabId;
  refreshTabUI(tabId);
}

function refreshTabUI(tabId) {
  if (!state.activeDay) return;
  switch (tabId) {
    case "dashboard":        renderDashboard();        break;
    case "takings":          renderTillTakings();      break;
    case "vouchers":         renderVoucherLogger();    break;
    case "reception-banking":renderReceptionBanking(); break;
    case "balancing":        renderBalancingMatrix();  break;
    case "admin":            renderAdminPanel();       break;
  }
}

// ==========================================
// NUMERICAL INPUT GUARDRAILS
// ==========================================
function setupNumFieldValidation(input) {
  if (!input || input._guardInstalled) return;
  input._guardInstalled = true;
  input.addEventListener("keydown", e => {
    if (["e", "E", "+", "-"].includes(e.key)) e.preventDefault();
  });
  input.addEventListener("paste", e => {
    const txt = (e.clipboardData || window.clipboardData).getData("text");
    if (isNaN(parseFloat(txt))) e.preventDefault();
  });
}

// ==========================================
// RENDER: TILL TAKINGS (with X/Z Read matrix)
// ==========================================
function renderTillTakings() {
  const container  = document.getElementById("takings-venues-container");
  const activeOuts = getActiveOutlets();
  const visibleTillTenders = TILL_TENDERS.filter(t => !["cashback", "byTable"].includes(t.id));
  container.innerHTML = "";

  activeOuts.forEach(outlet => {
    const data = state.activeDay.departmentalTakings?.[outlet.id] ||
      { food:0, drink:0, funcFood:0, funcDrink:0, tempDrink:0, gardenFood:0, gardenDrink:0, eposTotal:0 };

    // Decide which category inputs to show
    const isGarden  = outlet.id === "garden";
    const isSalon   = outlet.id === "salon";

    const card = document.createElement("div");
    card.className = "glass-card venue-card";
    card.dataset.outletId = outlet.id;

    card.innerHTML = `
      <div class="venue-card-header">
        <h3>${outlet.name}</h3>
        <div style="display:flex; gap:0.5rem; align-items:center;">
          <span class="epos-badge">${outlet.group}</span>
        </div>
      </div>

      ${!isSalon ? `
      <div class="venue-grid">
        ${isGarden ? `
        <div class="venue-input-col">
          <label>Garden Food (£)</label>
          <input type="number" data-loc="${outlet.id}" data-field="gardenFood" class="form-input num-field" placeholder="0.00" value="${data.gardenFood || ''}" step="0.01" min="0">
        </div>
        <div class="venue-input-col">
          <label>Garden Drink (£)</label>
          <input type="number" data-loc="${outlet.id}" data-field="gardenDrink" class="form-input num-field" placeholder="0.00" value="${data.gardenDrink || ''}" step="0.01" min="0">
        </div>
        ` : `
        <div class="venue-input-col">
          <label>Food (£)</label>
          <input type="number" data-loc="${outlet.id}" data-field="food" class="form-input num-field" placeholder="0.00" value="${data.food || ''}" step="0.01" min="0">
        </div>
        <div class="venue-input-col">
          <label>Drink (£)</label>
          <input type="number" data-loc="${outlet.id}" data-field="drink" class="form-input num-field" placeholder="0.00" value="${data.drink || ''}" step="0.01" min="0">
        </div>
        `}
      </div>
      <div class="form-group" style="margin-top: 1.25rem; margin-bottom: 0;">
        <label style="color: var(--text-secondary);">Rezlynx / EPOS Total Reading (£)</label>
        <div class="input-wrapper" style="max-width: 250px;">
          <span class="input-prefix">£</span>
          <input type="number" data-loc="${outlet.id}" data-field="eposTotal" class="form-input has-prefix num-field" placeholder="0.00" value="${data.eposTotal || ''}" step="0.01" min="0">
        </div>
      </div>
      ` : ""}

      ${outlet.hasTillRead ? `
      <!-- X/Z Read Matrix (Always visible) -->
      <div class="xz-read-section" id="xz-section-${outlet.id}">
        <div class="xz-read-header" style="margin-top: 1.5rem;">
          <span>X &amp; Z Read Audit — ${outlet.name}</span>
          <span style="font-size:0.75rem; color:var(--text-muted);">Difference = Physical Count − Z Read</span>
        </div>
        <div class="table-responsive">
          <table class="custom-table xz-table" style="font-size:0.8rem;">
            <thead>
              <tr>
                <th>Tender</th>
                <th style="text-align:right;">X Read (£)</th>
                <th style="text-align:right;">Z Read (£)</th>
                <th style="text-align:right;">Physical Count (£)</th>
                <th style="text-align:right;">Difference</th>
              </tr>
            </thead>
            <tbody>
              ${visibleTillTenders.map(tender => {
                const tr = state.activeDay.tillReadings?.[outlet.id]?.[tender.id] || { xRead:0, zRead:0, physicalCount:0 };
                
                let xReadHtml = `<td><input type="number" class="tbl-input num-field xz-input" data-outlet="${outlet.id}" data-tender="${tender.id}" data-xz="xRead" value="${tr.xRead||''}" placeholder="" step="0.01" min="0"></td>`;
                let zReadHtml = `<td><input type="number" class="tbl-input num-field xz-input" data-outlet="${outlet.id}" data-tender="${tender.id}" data-xz="zRead" value="${tr.zRead||''}" placeholder="" step="0.01" min="0"></td>`;
                let diffHtml = ``;

                if (tender.id === "amex") {
                  xReadHtml = `<td style="color:var(--text-muted); font-style:italic; text-align:center; font-size:0.75rem;">Inc. in Card</td>`;
                  zReadHtml = `<td style="color:var(--text-muted); font-style:italic; text-align:center; font-size:0.75rem;">Inc. in Card</td>`;
                  diffHtml  = `<td style="color:var(--text-muted); text-align:right;">-</td>`;
                } else if (tender.id === "card") {
                  const amexTr = state.activeDay.tillReadings?.[outlet.id]?.["amex"] || { physicalCount:0 };
                  const diff = (tr.physicalCount||0) + (amexTr.physicalCount||0) - (tr.zRead||0);
                  const diffClass = Math.abs(diff) > 0.009 ? (diff > 0 ? "variance-pos" : "variance-neg") : "variance-zero";
                  diffHtml = `<td class="${diffClass} xz-diff-cell" id="xz-diff-${outlet.id}-card" style="text-align:right; font-weight:600;">£${diff.toFixed(2)}</td>`;
                } else {
                  const diff = (tr.physicalCount||0) - (tr.zRead||0);
                  const diffClass = Math.abs(diff) > 0.009 ? (diff > 0 ? "variance-pos" : "variance-neg") : "variance-zero";
                  diffHtml = `<td class="${diffClass} xz-diff-cell" id="xz-diff-${outlet.id}-${tender.id}" style="text-align:right; font-weight:600;">£${diff.toFixed(2)}</td>`;
                }

                return `
                  <tr>
                    <td style="font-weight:500;">${tender.name}</td>
                    ${xReadHtml}
                    ${zReadHtml}
                    <td><input type="number" class="tbl-input num-field xz-input" data-outlet="${outlet.id}" data-tender="${tender.id}" data-xz="physicalCount" value="${tr.physicalCount||''}" placeholder="" step="0.01" min="0"></td>
                    ${diffHtml}
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
      ` : ""}
    `;
    container.appendChild(card);
  });

  // Bind category input events
  container.querySelectorAll(".num-field").forEach(input => {
    setupNumFieldValidation(input);
    if (!input.classList.contains("xz-input")) {
      input.addEventListener("input", e => {
        const loc   = e.target.getAttribute("data-loc");
        const field = e.target.getAttribute("data-field");
        if (!state.activeDay.departmentalTakings[loc]) return;
        state.activeDay.departmentalTakings[loc][field] = parseFloat(e.target.value) || 0;
        scheduleSave();
        renderDashboard();
      });
    }
  });

  // Bind X/Z Read inputs
  container.querySelectorAll(".xz-input").forEach(input => {
    setupNumFieldValidation(input);
    input.addEventListener("input", e => {
      const { outlet, tender, xz } = e.target.dataset;
      if (!state.activeDay.tillReadings) state.activeDay.tillReadings = {};
      if (!state.activeDay.tillReadings[outlet]) state.activeDay.tillReadings[outlet] = {};
      if (!state.activeDay.tillReadings[outlet][tender]) state.activeDay.tillReadings[outlet][tender] = { xRead:0, zRead:0, physicalCount:0 };
      state.activeDay.tillReadings[outlet][tender][xz] = parseFloat(e.target.value) || 0;

      // Recalculate difference inline
      const tr   = state.activeDay.tillReadings[outlet][tender];
      let diff = 0;
      let targetTender = tender;

      if (tender === "amex" || tender === "card") {
        const cardTr = state.activeDay.tillReadings[outlet]["card"] || { xRead:0, zRead:0, physicalCount:0 };
        const amexTr = state.activeDay.tillReadings[outlet]["amex"] || { physicalCount:0 };
        diff = (cardTr.physicalCount||0) + (amexTr.physicalCount||0) - (cardTr.zRead||0);
        targetTender = "card";
      } else {
        diff = (tr.physicalCount||0) - (tr.zRead||0);
      }

      const diffCell = document.getElementById(`xz-diff-${outlet}-${targetTender}`);
      if (diffCell) {
        diffCell.className = Math.abs(diff) > 0.009 ? (diff > 0 ? "variance-pos xz-diff-cell" : "variance-neg xz-diff-cell") : "variance-zero xz-diff-cell";
        diffCell.innerText = `£${diff.toFixed(2)}`;
        diffCell.style.textAlign = "right";
        diffCell.style.fontWeight = "600";
      }

      scheduleSave();
      updateRoomChargesDisplay();
    });
  });



  // SC Splitter
  const scCash = document.getElementById("sc-cash-input");
  const scCard = document.getElementById("sc-card-input");
  scCash.value = state.activeDay.serviceChargeSplit?.cash || "";
  scCard.value = state.activeDay.serviceChargeSplit?.card || "";
  [scCash, scCard].forEach(el => setupNumFieldValidation(el));
  scCash.addEventListener("input", e => { state.activeDay.serviceChargeSplit.cash = parseFloat(e.target.value)||0; scheduleSave(); renderDashboard(); });
  scCard.addEventListener("input", e => { state.activeDay.serviceChargeSplit.card = parseFloat(e.target.value)||0; scheduleSave(); renderDashboard(); });
}

// ==========================================
// RENDER: VOUCHERS
// ==========================================
function renderVoucherLogger() {
  const tbody   = document.getElementById("vouchers-table-body");
  const vouchers = state.activeDay.vouchers || [];
  tbody.innerHTML = "";

  const activeOuts = getActiveOutlets();

  if (vouchers.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-muted); padding:2rem;">No vouchers logged today.</td></tr>`;
    updateVoucherChart();
    return;
  }

  vouchers.forEach((v, idx) => {
    const barOptions  = activeOuts.map(o => `<option value="${o.name}" ${v.bar === o.name ? "selected" : ""}>${o.name}</option>`).join("");
    const types       = ["Gift", "Comp", "Staff Benefit", "Promotion", "Web Booking", "Group Deposit"];
    const typeOptions = types.map(t => `<option value="${t}" ${v.type === t ? "selected" : ""}>${t}</option>`).join("");

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><select class="form-input voucher-select-bar" data-idx="${idx}" style="background:var(--bg-darker); border-color:var(--border-color);">${barOptions}</select></td>
      <td><select class="form-input voucher-select-type" data-idx="${idx}" style="background:var(--bg-darker); border-color:var(--border-color);">${typeOptions}</select></td>
      <td><div class="input-wrapper"><span class="input-prefix">£</span><input type="number" class="form-input has-prefix num-field voucher-input-val" data-idx="${idx}" placeholder="0.00" value="${v.value||''}" step="0.01" min="0"></div></td>
      <td style="text-align:center;"><button class="btn-icon voucher-del-btn" data-idx="${idx}" title="Delete">
        <svg viewBox="0 0 24 24" style="width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:2;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
      </button></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll(".voucher-select-bar").forEach(sel => sel.addEventListener("change", e => {
    vouchers[e.target.dataset.idx].bar = e.target.value;
    scheduleSave(); updateVoucherChart(); renderDashboard();
  }));
  tbody.querySelectorAll(".voucher-select-type").forEach(sel => sel.addEventListener("change", e => {
    vouchers[e.target.dataset.idx].type = e.target.value;
    scheduleSave();
  }));
  tbody.querySelectorAll(".voucher-input-val").forEach(input => {
    setupNumFieldValidation(input);
    input.addEventListener("input", e => {
      vouchers[e.target.dataset.idx].value = parseFloat(e.target.value)||0;
      scheduleSave(); updateVoucherChart(); renderDashboard();
    });
  });
  tbody.querySelectorAll(".voucher-del-btn").forEach(btn => btn.addEventListener("click", e => {
    vouchers.splice(parseInt(e.currentTarget.dataset.idx), 1);
    scheduleSave(); renderVoucherLogger(); renderDashboard();
  }));

  updateVoucherChart();
}

function updateVoucherChart() {
  const vouchers  = state.activeDay.vouchers || [];
  const activeOuts = getActiveOutlets();
  let summaryDeds = { food:0, drink:0, funcFood:0, funcDrink:0, tempDrink:0, gardenFood:0, gardenDrink:0, total:0 };

  activeOuts.forEach(out => {
    const data = state.activeDay.departmentalTakings?.[out.id] || {};
    vouchers.filter(v => v.bar === out.name).forEach(v => {
      v.totalFood        = data.food        || 0;
      v.totalDrink       = data.drink       || 0;
      v.totalFuncFood    = data.funcFood    || 0;
      v.totalFuncDrink   = data.funcDrink   || 0;
      v.totalTempDrink   = data.tempDrink   || 0;
      v.totalGardenFood  = data.gardenFood  || 0;
      v.totalGardenDrink = data.gardenDrink || 0;
      const ded = calculateVoucherDeductions(v);
      summaryDeds.food        += ded.foodDed;
      summaryDeds.drink       += ded.drinkDed;
      summaryDeds.funcFood    += ded.funcFoodDed;
      summaryDeds.funcDrink   += ded.funcDrinkDed;
      summaryDeds.tempDrink   += ded.tempDrinksDed;
      summaryDeds.gardenFood  += ded.gardenFoodDed;
      summaryDeds.gardenDrink += ded.gardenDrinkDed;
      summaryDeds.total       += v.value || 0;
    });
  });

  document.getElementById("chart-total-preview").innerText = `£${summaryDeds.total.toFixed(2)}`;
  document.getElementById("chart-summary-ded").innerText   = `£${summaryDeds.total.toFixed(2)}`;

  const chartContainer = document.getElementById("voucher-preview-bars");
  chartContainer.innerHTML = "";
  const categories = [
    { label:"Food",         val: summaryDeds.food        },
    { label:"Drink",        val: summaryDeds.drink       },
    { label:"Func Food",    val: summaryDeds.funcFood    },
    { label:"Func Drink",   val: summaryDeds.funcDrink   },
    { label:"Temp Drinks",  val: summaryDeds.tempDrink   },
    { label:"Garden Food",  val: summaryDeds.gardenFood  },
    { label:"Garden Drink", val: summaryDeds.gardenDrink }
  ].filter(c => c.val > 0 || summaryDeds.total === 0);

  categories.forEach(cat => {
    const pct = summaryDeds.total > 0 ? (cat.val / summaryDeds.total) * 100 : 0;
    const row = document.createElement("div");
    row.className = "chart-bar-row";
    row.innerHTML = `
      <div class="chart-bar-label">
        <span>${cat.label}</span>
        <span style="font-weight:600;">£${cat.val.toFixed(2)} (${pct.toFixed(0)}%)</span>
      </div>
      <div class="chart-bar-outer"><div class="chart-bar-inner" style="width:${pct}%"></div></div>
    `;
    chartContainer.appendChild(row);
  });
}

// ==========================================
// RENDER: RECEPTION BANKING
// ==========================================
const DEPOSIT_COLS = ["cash","cheque","bacs","card","amex","stCard","stAmex","byTable"];
const ROOM_COLS    = ["cash","cheque","bacs","card","amex"];

function blankDepositRow() {
  return { id: Date.now() + Math.random(), name:"", cash:0, cheque:0, bacs:0, card:0, amex:0, stCard:0, stAmex:0, byTable:0, reference:"", notes:"" };
}

function renderReceptionBanking() {
  if (!state.activeDay.receptionBanking) {
    state.activeDay.receptionBanking = {
      depositRows:  [],
      roomPayments: Array.from({ length: getConfig().rooms || 18 }, (_, i) => ({ room:i+1, cash:0, cheque:0, bacs:0, card:0, amex:0 }))
    };
  }
  renderDepositRows();
  renderRoomRows();
  updateReceptionMasterTotals();
  document.getElementById("add-deposit-row-btn").onclick = () => {
    state.activeDay.receptionBanking.depositRows.push(blankDepositRow());
    scheduleSave(); renderDepositRows();
  };
}

function updateReceptionTerminalTotalsFromBanking(tCard, tStCard) {
  if (!state.activeDay.receptionCardTerminals) {
    state.activeDay.receptionCardTerminals = { s41:0, t41:0, u41:0, v41:0 };
  }

  // Auto-derived mapping from Reception Banking totals
  state.activeDay.receptionCardTerminals.s41 = tCard || 0;
  state.activeDay.receptionCardTerminals.t41 = 0;
  state.activeDay.receptionCardTerminals.u41 = tStCard || 0;
  state.activeDay.receptionCardTerminals.v41 = 0;

  const fmt = v => `£${(v || 0).toFixed(2)}`;
  const s41El = document.getElementById("rb-s41-total");
  const t41El = document.getElementById("rb-t41-total");
  const u41El = document.getElementById("rb-u41-total");
  const v41El = document.getElementById("rb-v41-total");
  if (s41El) s41El.innerText = fmt(state.activeDay.receptionCardTerminals.s41);
  if (t41El) t41El.innerText = fmt(state.activeDay.receptionCardTerminals.t41);
  if (u41El) u41El.innerText = fmt(state.activeDay.receptionCardTerminals.u41);
  if (v41El) v41El.innerText = fmt(state.activeDay.receptionCardTerminals.v41);
}

function renderDepositRows() {
  const rows  = state.activeDay.receptionBanking.depositRows;
  const tbody = document.getElementById("deposits-table-body");
  const tfoot = document.getElementById("deposits-table-foot");
  tbody.innerHTML = "";
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" style="text-align:center;color:var(--text-muted);padding:1.5rem;">No entries — click Add Row to begin.</td></tr>`;
  } else {
    rows.forEach((row, idx) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><input class="tbl-input tbl-text dep-name" data-idx="${idx}" value="${row.name||''}" placeholder="Guest name"></td>
        ${DEPOSIT_COLS.map(c => `<td><input type="number" class="tbl-input num-field dep-num" data-idx="${idx}" data-col="${c}" value="${row[c]||''}" placeholder="" step="0.01" min="0"></td>`).join("")}
        <td><input class="tbl-input tbl-text dep-ref" data-idx="${idx}" value="${row.reference||''}" placeholder="Ref"></td>
        <td><input class="tbl-input tbl-text dep-notes" data-idx="${idx}" value="${row.notes||''}" placeholder="Notes"></td>
        <td style="text-align:center;"><button class="btn-icon dep-del-btn" data-idx="${idx}" title="Delete">
          <svg viewBox="0 0 24 24" style="width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button></td>
      `;
      tbody.appendChild(tr);
    });
  }

  tbody.querySelectorAll(".dep-name").forEach(el  => el.addEventListener("input", e => { rows[e.target.dataset.idx].name = e.target.value; scheduleSave(); }));
  tbody.querySelectorAll(".dep-ref").forEach(el   => el.addEventListener("input", e => { rows[e.target.dataset.idx].reference = e.target.value; scheduleSave(); }));
  tbody.querySelectorAll(".dep-notes").forEach(el => el.addEventListener("input", e => { rows[e.target.dataset.idx].notes = e.target.value; scheduleSave(); }));
  tbody.querySelectorAll(".dep-num").forEach(el => {
    setupNumFieldValidation(el);
    el.addEventListener("input", e => { const {idx,col}=e.target.dataset; rows[idx][col]=parseFloat(e.target.value)||0; scheduleSave(); updateDepositTotals(); renderDashboard(); });
  });
  tbody.querySelectorAll(".dep-del-btn").forEach(el => el.addEventListener("click", e => {
    rows.splice(parseInt(e.currentTarget.dataset.idx), 1);
    scheduleSave(); renderDepositRows(); renderDashboard();
  }));
  updateDepositTotals();
}

function updateDepositTotals() {
  const rows  = state.activeDay.receptionBanking.depositRows;
  const tfoot = document.getElementById("deposits-table-foot");
  if (!tfoot) return;
  const totals = {};
  DEPOSIT_COLS.forEach(c => { totals[c] = rows.reduce((s,r) => s + (parseFloat(r[c])||0), 0); });
  const grand = DEPOSIT_COLS.reduce((s,c) => s + totals[c], 0);
  tfoot.innerHTML = `
    <tr class="total-row">
      <td>Totals</td>
      ${DEPOSIT_COLS.map(c => `<td style="text-align:right;">£${totals[c].toFixed(2)}</td>`).join("")}
      <td colspan="3" style="text-align:right; color:var(--text-secondary);">Grand: £${grand.toFixed(2)}</td>
    </tr>
  `;
  updateReceptionMasterTotals();
}

function renderRoomRows() {
  const rooms  = state.activeDay.receptionBanking.roomPayments;
  const tbody  = document.getElementById("rooms-table-body");
  const tfoot  = document.getElementById("rooms-table-foot");
  tbody.innerHTML = "";
  rooms.forEach((room, idx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="font-weight:600; color:var(--text-secondary); text-align:center;">${room.room}</td>
      ${ROOM_COLS.map(c => `<td><input type="number" class="tbl-input num-field room-num" data-idx="${idx}" data-col="${c}" value="${room[c]||''}" placeholder="" step="0.01" min="0"></td>`).join("")}
    `;
    tbody.appendChild(tr);
  });
  tbody.querySelectorAll(".room-num").forEach(el => {
    setupNumFieldValidation(el);
    el.addEventListener("input", e => { const {idx,col}=e.target.dataset; rooms[idx][col]=parseFloat(e.target.value)||0; scheduleSave(); updateRoomTotals(); });
  });
  updateRoomTotals();
}

function updateRoomTotals() {
  const rooms = state.activeDay.receptionBanking.roomPayments;
  const tfoot = document.getElementById("rooms-table-foot");
  if (!tfoot) return;
  const totals = {};
  ROOM_COLS.forEach(c => { totals[c] = rooms.reduce((s,r) => s + (parseFloat(r[c])||0), 0); });
  tfoot.innerHTML = `<tr class="total-row"><td>Totals</td>${ROOM_COLS.map(c => `<td style="text-align:right;">£${totals[c].toFixed(2)}</td>`).join("")}</tr>`;
  updateReceptionMasterTotals();
}

function updateReceptionMasterTotals() {
  const depRows = state.activeDay.receptionBanking.depositRows;
  const roomRows = state.activeDay.receptionBanking.roomPayments;
  const tbody = document.getElementById("reception-master-totals-body");
  if (!tbody) return;

  const getSum = (rows, col) => rows.reduce((sum, r) => sum + (parseFloat(r[col]) || 0), 0);

  const tCash = getSum(depRows, "cash") + getSum(roomRows, "cash");
  const tBacs = getSum(depRows, "bacs") + getSum(roomRows, "bacs");
  const tCard = getSum(depRows, "card") + getSum(roomRows, "card");
  const tAmex = getSum(depRows, "amex") + getSum(roomRows, "amex");
  const tStCard = getSum(depRows, "stCard");
  const tStAmex = getSum(depRows, "stAmex");
  const tByTable = getSum(depRows, "byTable");

  const fmt = val => val === 0 ? "-" : "£" + val.toFixed(2);

  tbody.innerHTML = `
    <tr>
      <td style="font-weight: 600; color: var(--success);">${fmt(tCash)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tBacs)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tCard)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tAmex)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tStCard)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tStAmex)}</td>
      <td style="font-weight: 600; color: var(--success);">${fmt(tByTable)}</td>
    </tr>
  `;

  updateReceptionTerminalTotalsFromBanking(tCard, tStCard);
}

// ==========================================
// RENDER: RECEPTION & SALON
// ==========================================
function renderReceptionSalon() {
  const cfg = getConfig();
  
  // Hide salon if not active for this hotel
  const salonCard = document.getElementById("salon-module-card");
  if (salonCard) salonCard.style.display = cfg.outlets?.salon ? "" : "none";
  const salonMirrorCard = document.getElementById("salon-formula-mirror-card");
  if (salonMirrorCard) salonMirrorCard.style.display = cfg.outlets?.salon ? "" : "none";

  // Reception terminals
  ["s41","t41","u41","v41"].forEach(tid => {
    const el = document.getElementById(`rc-${tid}-input`);
    if (!el) return;
    el.value = state.activeDay.receptionCardTerminals?.[tid] || "";
    setupNumFieldValidation(el);
    el.addEventListener("input", e => {
      if (!state.activeDay.receptionCardTerminals) state.activeDay.receptionCardTerminals = {};
      state.activeDay.receptionCardTerminals[tid] = parseFloat(e.target.value)||0;
      scheduleSave(); renderDashboard();
    });
  });

  // Salon treatments / products
  const treatmentsEl = document.getElementById("salon-treatments-input");
  const productsEl   = document.getElementById("salon-products-input");
  if (treatmentsEl) {
    treatmentsEl.value = state.activeDay.salonRevenue?.treatments || "";
    setupNumFieldValidation(treatmentsEl);
    treatmentsEl.addEventListener("input", e => {
      if (!state.activeDay.salonRevenue) state.activeDay.salonRevenue = { treatments:0, products:0 };
      state.activeDay.salonRevenue.treatments = parseFloat(e.target.value)||0;
      scheduleSave();
    });
  }
  if (productsEl) {
    productsEl.value = state.activeDay.salonRevenue?.products || "";
    setupNumFieldValidation(productsEl);
    productsEl.addEventListener("input", e => {
      if (!state.activeDay.salonRevenue) state.activeDay.salonRevenue = { treatments:0, products:0 };
      state.activeDay.salonRevenue.products = parseFloat(e.target.value)||0;
      scheduleSave();
    });
  }

  // Salon toggles
  const salonFields = [
    { toggle: "salon-cash-toggle",   group: "salon-cash-val-group",   input: "salon-cash-input",   key: "cashActive", valKey: "cashVal"  },
    { toggle: "salon-card-toggle",   group: "salon-card-val-group",   input: "salon-card-input",   key: "cardActive", valKey: "cardVal"  },
    { toggle: "salon-amex-toggle",   group: "salon-amex-val-group",   input: "salon-amex-input",   key: "amexActive", valKey: "amexVal"  }
  ];
  salonFields.forEach(sf => {
    const toggleEl = document.getElementById(sf.toggle);
    const groupEl  = document.getElementById(sf.group);
    const inputEl  = document.getElementById(sf.input);
    if (!toggleEl) return;
    toggleEl.checked = state.activeDay.salonTakedown?.[sf.key] || false;
    if (groupEl) groupEl.style.display = toggleEl.checked ? "block" : "none";
    if (inputEl) { inputEl.value = state.activeDay.salonTakedown?.[sf.valKey] || ""; setupNumFieldValidation(inputEl); }

    toggleEl.addEventListener("change", e => {
      if (!state.activeDay.salonTakedown) state.activeDay.salonTakedown = {};
      state.activeDay.salonTakedown[sf.key] = e.target.checked;
      if (groupEl) groupEl.style.display = e.target.checked ? "block" : "none";
      if (!e.target.checked && inputEl) { state.activeDay.salonTakedown[sf.valKey] = 0; inputEl.value = ""; }
      scheduleSave(); renderDashboard();
    });
    if (inputEl) inputEl.addEventListener("input", e => {
      if (!state.activeDay.salonTakedown) state.activeDay.salonTakedown = {};
      state.activeDay.salonTakedown[sf.valKey] = parseFloat(e.target.value)||0;
      scheduleSave(); renderDashboard();
    });
  });

  renderSalonFormulaMirror();
}

// ==========================================
// RENDER: BALANCING MATRIX (Exact Spreadsheet Layout)
// ==========================================
function renderBalancingMatrix() {
  if (!state.activeDay) return;
  const metrics = calculateBankingChannels(state.activeDay);
  const targets = state.activeDay.rezlynxTargets || {};
  const activeOuts = getActiveOutlets();
  const financials = processDailyFinancials(state.activeDay, activeOuts);
  const voucherTotals = getVoucherDeductionsByCategory(state.activeDay, activeOuts);

  // 1. REZLYNX FIGURES TABLE
  const rezKeys = ["amex", "bacs", "card", "cash", "cheque", "secureTrading", "byTable"];
  let targetTotal = 0;
  let bankingTotal = 0;
  let diffTotal = 0;

  rezKeys.forEach(k => {
    // Map secureTrading/byTable to html IDs (st, bytable)
    const idKey = k === "secureTrading" ? "st" : (k === "byTable" ? "bytable" : k);
    
    // Bind input values
    const inp = document.getElementById(`rez-${idKey}`);
    if (inp && inp !== document.activeElement) {
      inp.value = targets[k] || "";
    }
    
    // Setup target and banking
    const targVal = parseFloat(targets[k] || 0);
    const bankVal = parseFloat(metrics[k] || 0);
    const diff    = targVal - bankVal; // Difference = Rezlynx - Banking (Wait, in Excel it's usually target - actual. Let's do targ - bank)

    targetTotal += targVal;
    bankingTotal += bankVal;
    diffTotal += diff;

    // Update table text
    const bsEl = document.getElementById(`bs-${idKey}`);
    const diffEl = document.getElementById(`diff-${idKey}`);
    if (bsEl) bsEl.innerText = bankVal.toFixed(2);
    if (diffEl) {
      diffEl.innerText = diff.toFixed(2);
      diffEl.style.color = Math.abs(diff) > 0.009 ? "var(--danger)" : "var(--success)";
    }
  });

  document.getElementById("rez-total-payments").innerText = targetTotal.toFixed(2);
  document.getElementById("bs-total").innerText = bankingTotal.toFixed(2);
  const dtEl = document.getElementById("diff-total");
  if (dtEl) {
    dtEl.innerText = diffTotal.toFixed(2);
    dtEl.style.color = Math.abs(diffTotal) > 0.009 ? "var(--danger)" : "var(--success)";
  }

  // Bind manual cash / float inputs
  const mcEl = document.getElementById("manual-cash-counted");
  if (mcEl && mcEl !== document.activeElement) mcEl.value = state.activeDay.bankingCounts?.cashDrop || "";
  const mfEl = document.getElementById("manual-till-floats");
  if (mfEl && mfEl !== document.activeElement) mfEl.value = state.activeDay.bankingCounts?.tillFloats || "";

  // 2. PDQ EOD TOTALS TABLE
  const pdqTbody = document.getElementById("pdq-totals-body");
  if (pdqTbody) {
    const pdqRows = pdqTbody.querySelectorAll("tr");
    let totCard = 0, totAmex = 0, totTips = 0, totAll = 0;
    const pData = state.activeDay.pdqEodTotals || {};

    pdqRows.forEach(row => {
      const pName = row.getAttribute("data-pdq");
      const cInp = row.querySelector(".pdq-card-input");
      const aInp = row.querySelector(".pdq-amex-input");
      const tInp = row.querySelector(".pdq-tips-input");
      const totalEl = row.querySelector(".pdq-row-total");

      const rowData = pData[pName] || { card:0, amex:0, tips:0 };
      
      if (cInp && cInp !== document.activeElement && !cInp.disabled) cInp.value = rowData.card || "";
      if (aInp && aInp !== document.activeElement && !aInp.disabled) aInp.value = rowData.amex || "";
      if (tInp && tInp !== document.activeElement && !tInp.disabled) tInp.value = rowData.tips || "";

      const c = parseFloat(rowData.card || 0);
      const a = parseFloat(rowData.amex || 0);
      const t = parseFloat(rowData.tips || 0);
      const rTotal = c + a + t;

      if (totalEl) totalEl.innerText = rTotal.toFixed(2);

      totCard += c;
      totAmex += a;
      totTips += t;
      totAll += rTotal;
    });

    document.getElementById("pdq-tot-card").innerText = totCard.toFixed(2);
    document.getElementById("pdq-tot-amex").innerText = totAmex.toFixed(2);
    document.getElementById("pdq-tot-tips").innerText = totTips.toFixed(2);
    document.getElementById("pdq-tot-all").innerText = totAll.toFixed(2);
  }

  // 3. TIPS & SERVICE CHARGE
  const tipsRez = document.getElementById("tips-rezlynx-input");
  const tipsRec = document.getElementById("tips-reception-input");
  if (tipsRez && tipsRez !== document.activeElement) tipsRez.value = state.activeDay.tipsTarget?.rezlynx || "";
  if (tipsRec && tipsRec !== document.activeElement) tipsRec.value = state.activeDay.tipsTarget?.reception || "";

  const scRez = document.getElementById("sc-rezlynx-input");
  const scTillsInp = document.getElementById("sc-tills-input");
  if (scRez && scRez !== document.activeElement) scRez.value = state.activeDay.serviceChargeTarget?.rezlynx || "";
  const scAutoTills = (state.activeDay.serviceChargeSplit?.cash || 0) + (state.activeDay.serviceChargeSplit?.card || 0);
  if (scTillsInp && scTillsInp !== document.activeElement) scTillsInp.value = scAutoTills || "";

  // Tips Math
  const trz = parseFloat(state.activeDay.tipsTarget?.rezlynx || 0);
  const trec = parseFloat(state.activeDay.tipsTarget?.reception || 0);
  // In spreadsheet, Tills is just the pdq tips from the PDQ table!
  const ttills = parseFloat(document.getElementById("pdq-tot-tips")?.innerText || 0);
  document.getElementById("tips-tills-total").innerText = ttills.toFixed(2);
  const ttotal = trec + ttills;
  document.getElementById("tips-overall-total").innerText = ttotal.toFixed(2);
  const tdiff = trz - ttotal;
  const tdiffEl = document.getElementById("tips-difference");
  if (tdiffEl) {
    tdiffEl.innerText = tdiff.toFixed(2);
    tdiffEl.style.color = Math.abs(tdiff) > 0.009 ? "var(--danger)" : "var(--success)";
  }

  // SC Math
  const scrz = parseFloat(state.activeDay.serviceChargeTarget?.rezlynx || 0);
  const sctills = scAutoTills;
  const scdiff = scrz - sctills;
  const scdiffEl = document.getElementById("sc-difference");
  if (scdiffEl) {
    scdiffEl.innerText = scdiff.toFixed(2);
    scdiffEl.style.color = Math.abs(scdiff) > 0.009 ? "var(--danger)" : "var(--success)";
  }

  renderSpreadsheetVsApp(
    metrics,
    targets,
    financials,
    voucherTotals,
    { rez: trz, app: ttotal },
    { rez: scrz, app: sctills }
  );

  updateBalancingBeacon(diffTotal + tdiff + scdiff);
}

// Global Event Delegation for the new Matrix
document.getElementById("panel-balancing").addEventListener("input", e => {
  if (!state.activeDay) return;

  // Rezlynx figures
  if (e.target.id.startsWith("rez-")) {
    const keyMap = { "rez-amex":"amex", "rez-bacs":"bacs", "rez-card":"card", "rez-cash":"cash", "rez-cheque":"cheque", "rez-st":"secureTrading", "rez-bytable":"byTable" };
    const k = keyMap[e.target.id];
    if (k) {
      if (!state.activeDay.rezlynxTargets) state.activeDay.rezlynxTargets = {};
      state.activeDay.rezlynxTargets[k] = parseFloat(e.target.value) || 0;
      scheduleSave(); renderBalancingMatrix();
    }
  }

  // Cash counts
  if (e.target.id === "manual-cash-counted") {
    if (!state.activeDay.bankingCounts) state.activeDay.bankingCounts = {};
    state.activeDay.bankingCounts.cashDrop = parseFloat(e.target.value) || 0;
    scheduleSave(); renderBalancingMatrix();
  }
  if (e.target.id === "manual-till-floats") {
    if (!state.activeDay.bankingCounts) state.activeDay.bankingCounts = {};
    state.activeDay.bankingCounts.tillFloats = parseFloat(e.target.value) || 0;
    scheduleSave(); renderBalancingMatrix();
  }

  // PDQ EOD Totals
  if (e.target.classList.contains("pdq-card-input") || e.target.classList.contains("pdq-amex-input") || e.target.classList.contains("pdq-tips-input")) {
    const row = e.target.closest("tr");
    const pName = row.getAttribute("data-pdq");
    if (!state.activeDay.pdqEodTotals) state.activeDay.pdqEodTotals = {};
    if (!state.activeDay.pdqEodTotals[pName]) state.activeDay.pdqEodTotals[pName] = { card:0, amex:0, tips:0 };
    
    if (e.target.classList.contains("pdq-card-input")) state.activeDay.pdqEodTotals[pName].card = parseFloat(e.target.value) || 0;
    if (e.target.classList.contains("pdq-amex-input")) state.activeDay.pdqEodTotals[pName].amex = parseFloat(e.target.value) || 0;
    if (e.target.classList.contains("pdq-tips-input")) state.activeDay.pdqEodTotals[pName].tips = parseFloat(e.target.value) || 0;
    
    scheduleSave(); renderBalancingMatrix();
  }

  // Tips
  if (e.target.id === "tips-rezlynx-input") {
    if (!state.activeDay.tipsTarget) state.activeDay.tipsTarget = {};
    state.activeDay.tipsTarget.rezlynx = parseFloat(e.target.value) || 0;
    scheduleSave(); renderBalancingMatrix();
  }
  if (e.target.id === "tips-reception-input") {
    if (!state.activeDay.tipsTarget) state.activeDay.tipsTarget = {};
    state.activeDay.tipsTarget.reception = parseFloat(e.target.value) || 0;
    scheduleSave(); renderBalancingMatrix();
  }

  // Service Charge
  if (e.target.id === "sc-rezlynx-input") {
    if (!state.activeDay.serviceChargeTarget) state.activeDay.serviceChargeTarget = {};
    state.activeDay.serviceChargeTarget.rezlynx = parseFloat(e.target.value) || 0;
    scheduleSave(); renderBalancingMatrix();
  }
});

function updateRoomChargesDisplay() {
  const el = document.getElementById("room-charges-calc-display");
  if (!el) return;
  let total = 0;
  if (state.activeDay?.tillReadings) {
    for (const tenders of Object.values(state.activeDay.tillReadings)) {
      if (tenders?.roomCharge) total += tenders.roomCharge.physicalCount || 0;
    }
  }
  el.value = total.toFixed(2);
}

// ==========================================
// RENDER: DASHBOARD
// ==========================================
function renderDashboard() {
  if (!state.activeDay) return;
  const activeOuts = getActiveOutlets();
  const financials = processDailyFinancials(state.activeDay, activeOuts);
  const cfg        = getConfig();
  const targets    = state.activeDay.rezlynxTargets || {};

  const sc = getServiceChargeTotals(state.activeDay);
  const tips = getPdqTipsTotal(state.activeDay);
  const totalPostings = financials.totalIncomeAdjusted + sc.total + tips;
  const payoffCash = targets.cash || 0;
  const payoffAmex = targets.amex || 0;
  const payoffCard = totalPostings - payoffCash - payoffAmex;
  const payoffRows = [
    ["Cash", payoffCash],
    ["Card", payoffCard],
    ["Amex", payoffAmex]
  ];
  const totalPaidOff = payoffRows.reduce((sum, row) => sum + row[1], 0);
  const postingsVsPayments = totalPostings - totalPaidOff;

  document.getElementById("kpi-net-revenue").innerText    = `£${totalPostings.toFixed(2)}`;
  const grossRaw = activeOuts.reduce((sum, out) => {
    const d = state.activeDay.departmentalTakings?.[out.id] || {};
    return sum + (d.food||0)+(d.drink||0)+(d.funcFood||0)+(d.funcDrink||0)+(d.tempDrink||0)+(d.gardenFood||0)+(d.gardenDrink||0);
  }, 0);
  document.getElementById("kpi-gross-breakdown").innerText = `Dept Net £${financials.totalIncomeAdjusted.toFixed(2)} + SC £${sc.total.toFixed(2)} + Tips £${tips.toFixed(2)} | Paid Off £${totalPaidOff.toFixed(2)} | Diff £${postingsVsPayments.toFixed(2)}`;

  const vouchers = state.activeDay.vouchers || [];
  const vTotal   = vouchers.reduce((s,v) => s+(v.value||0), 0);
  document.getElementById("kpi-vouchers").innerText    = `£${vTotal.toFixed(2)}`;
  document.getElementById("kpi-voucher-count").innerText = `${vouchers.length} voucher${vouchers.length !== 1 ? "s" : ""} logged today`;

  // Category totals
  const ids = ["food","drink","funcFood","funcDrink","tempDrink","gardenFood","gardenDrink"];
  const domIds = {
    food:       ["dash-food-val",        "dash-food-ded"],
    drink:      ["dash-drink-val",       "dash-drink-ded"],
    funcFood:   ["dash-funcfood-val",    "dash-funcfood-ded"],
    funcDrink:  ["dash-funcdrink-val",   "dash-funcdrink-ded"],
    tempDrink:  ["dash-tempdrink-val",   "dash-tempdrink-ded"],
    gardenFood: ["dash-gardenfood-val",  "dash-gardenfood-ded"],
    gardenDrink:["dash-gardendrink-val", "dash-gardendrink-ded"]
  };

  // Calculate voucher deduction totals per category
  const voucherTotals = { food:0, drink:0, funcFood:0, funcDrink:0, tempDrink:0, gardenFood:0, gardenDrink:0 };
  activeOuts.forEach(out => {
    const data = state.activeDay.departmentalTakings?.[out.id] || {};
    vouchers.filter(v => v.bar === out.name).forEach(v => {
      v.totalFood=data.food||0; v.totalDrink=data.drink||0; v.totalFuncFood=data.funcFood||0;
      v.totalFuncDrink=data.funcDrink||0; v.totalTempDrink=data.tempDrink||0;
      v.totalGardenFood=data.gardenFood||0; v.totalGardenDrink=data.gardenDrink||0;
      const ded = calculateVoucherDeductions(v);
      voucherTotals.food        += ded.foodDed;
      voucherTotals.drink       += ded.drinkDed;
      voucherTotals.funcFood    += ded.funcFoodDed;
      voucherTotals.funcDrink   += ded.funcDrinkDed;
      voucherTotals.tempDrink   += ded.tempDrinksDed;
      voucherTotals.gardenFood  += ded.gardenFoodDed;
      voucherTotals.gardenDrink += ded.gardenDrinkDed;
    });
  });

  Object.keys(domIds).forEach(key => {
    const [valId, dedId] = domIds[key];
    const valEl = document.getElementById(valId);
    const dedEl = document.getElementById(dedId);
    if (valEl) valEl.innerText = `£${(financials[key]||0).toFixed(2)}`;
    if (dedEl) dedEl.innerText = `£${(voucherTotals[key]||0).toFixed(2)}`;
  });

  // Show/hide garden rows based on config
  const gardenActive = cfg.outlets?.garden;
  ["dash-row-garden","dash-row-gardenfood","dash-row-gardendrink"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", !gardenActive);
  });

  document.getElementById("dash-total-val").innerText = `£${financials.totalIncomeAdjusted.toFixed(2)}`;
  const sumVouchers = Object.values(voucherTotals).reduce((s,v) => s+v, 0);
  document.getElementById("dash-total-ded").innerText = `£${sumVouchers.toFixed(2)}`;

  // SC & Tips summary
  document.getElementById("dash-sc-cash").innerText  = `£${sc.cash.toFixed(2)}`;
  document.getElementById("dash-sc-card").innerText  = `£${sc.card.toFixed(2)}`;
  document.getElementById("dash-sc-total").innerText = `£${sc.total.toFixed(2)}`;
  document.getElementById("dash-pdq-tips").innerText = `£${tips.toFixed(2)}`;

  // Final close-out (Income Control final page)
  const postedBody = document.getElementById("final-posted-body");
  const payoffBody = document.getElementById("final-payoff-body");
  const postedTotalEl = document.getElementById("final-posted-total");
  const payoffTotalEl = document.getElementById("final-payoff-total");
  const diffEl = document.getElementById("final-closeout-diff");
  const statusEl = document.getElementById("final-closeout-status");

  const postedRows = [
    ["Department Net Income", financials.totalIncomeAdjusted],
    ["Service Charge", sc.total],
    ["Tips (PDQ)", tips]
  ];

  if (postedBody) {
    postedBody.innerHTML = postedRows.map(([label, value]) => (
      `<tr><td>${label}</td><td style="text-align:right;">${value.toFixed(2)}</td></tr>`
    )).join("");
  }

  if (payoffBody) {
    payoffBody.innerHTML = payoffRows.map(([label, value]) => (
      `<tr><td>${label}</td><td style="text-align:right;">${value.toFixed(2)}</td></tr>`
    )).join("");
  }

  if (postedTotalEl) postedTotalEl.innerText = totalPostings.toFixed(2);
  if (payoffTotalEl) payoffTotalEl.innerText = totalPaidOff.toFixed(2);
  if (diffEl) {
    diffEl.innerText = postingsVsPayments.toFixed(2);
    diffEl.style.color = Math.abs(postingsVsPayments) > 0.009 ? "var(--danger)" : "var(--success)";
  }
  if (statusEl) {
    statusEl.innerText = Math.abs(postingsVsPayments) > 0.009
      ? `Outstanding difference £${Math.abs(postingsVsPayments).toFixed(2)}. Review EOD Reconciliation streams.`
      : "Posted income is fully paid off. Final page is balanced.";
  }

  updateVarianceBeacons();
}

function updateVarianceBeacons() {
  const metrics = calculateBankingChannels(state.activeDay);
  const beaconChannels = ["cash", "card", "amex", "bacs", "cheque", "secureTrading", "byTable"];
  const varianceLines = [];
  let outCount = 0, totalVar = 0;
  beaconChannels.forEach(chId => {
    const ch = ALL_CHANNELS.find(c => c.id === chId) || { id: chId, name: chId };
    const v = (state.activeDay.rezlynxTargets?.[ch.id]||0) - (metrics[ch.id]||0);
    if (Math.abs(v) > 0.009) {
      outCount++;
      totalVar += Math.abs(v);
      varianceLines.push({ name: ch.name, diff: v });
    }
  });

  const elements = [
    { beacon:"dashboard-beacon", ok:"beacon-svg-ok",      warn:"beacon-svg-warn",     title:"beacon-text",      sub:"beacon-sub"      },
    { beacon:"balancing-beacon", ok:"bal-beacon-svg-ok",  warn:"bal-beacon-svg-warn", title:"bal-beacon-text",  sub:"bal-beacon-sub"  }
  ];

  const varText    = document.getElementById("kpi-active-variances");
  const varStatus  = document.getElementById("kpi-variance-status");
  const detailsEmpty = document.getElementById("variance-details-empty");
  const detailsList = document.getElementById("variance-details-list");

  if (detailsList) {
    detailsList.innerHTML = varianceLines.map(line => {
      const cls = line.diff > 0 ? "variance-pos" : "variance-neg";
      const sign = line.diff > 0 ? "+" : "";
      return `<li style="display:flex; justify-content:space-between; padding:0.45rem 0; border-bottom:1px solid var(--border-color);"><span style="color:var(--text-secondary);">${line.name}</span><span class="${cls}" style="font-weight:700;">${sign}${line.diff.toFixed(2)}</span></li>`;
    }).join("");
  }

  if (outCount > 0) {
    if (detailsEmpty) detailsEmpty.innerText = "Tap the warning card to jump to EOD Reconciliation. Positive means Rezlynx is higher than banking sheet.";
    if (varText)   { varText.innerText = `${outCount} Channel${outCount>1?"s":""}`; varText.style.color = "var(--danger)"; }
    if (varStatus) varStatus.innerText = `Total discrepancy: £${totalVar.toFixed(2)}`;
    elements.forEach(el => {
      const beacon = document.getElementById(el.beacon);
      if (!beacon) return;
      beacon.classList.add("has-variance");
      document.getElementById(el.ok).style.display   = "none";
      document.getElementById(el.warn).style.display = "block";
      document.getElementById(el.title).innerText    = "Out of Balance";
      const names = varianceLines.map(v => v.name).slice(0, 3).join(", ");
      const more = varianceLines.length > 3 ? ` +${varianceLines.length - 3} more` : "";
      document.getElementById(el.sub).innerText      = `${outCount} stream variance${outCount>1?"s":""}: ${names}${more}`;
    });
  } else {
    if (detailsEmpty) detailsEmpty.innerText = "No variances detected.";
    if (varText)   { varText.innerText = "0 Channels"; varText.style.color = "var(--success)"; }
    if (varStatus) varStatus.innerText = "Reconciliation perfect";
    elements.forEach(el => {
      const beacon = document.getElementById(el.beacon);
      if (!beacon) return;
      beacon.classList.remove("has-variance");
      document.getElementById(el.ok).style.display   = "block";
      document.getElementById(el.warn).style.display = "none";
      document.getElementById(el.title).innerText    = "Balanced";
      document.getElementById(el.sub).innerText      = "All payment streams matched";
    });
  }
}

function updateBalancingBeacon(totalVariance) {
  const beacon = document.getElementById("balancing-beacon");
  const okIcon = document.getElementById("bal-beacon-svg-ok");
  const warnIcon = document.getElementById("bal-beacon-svg-warn");
  const title = document.getElementById("bal-beacon-text");
  const sub = document.getElementById("bal-beacon-sub");
  if (!beacon || !okIcon || !warnIcon || !title || !sub) return;

  if (Math.abs(totalVariance) > 0.009) {
    beacon.classList.add("has-variance");
    okIcon.style.display = "none";
    warnIcon.style.display = "block";
    title.innerText = "Out of Balance";
    sub.innerText = `Total variance £${Math.abs(totalVariance).toFixed(2)}`;
  } else {
    beacon.classList.remove("has-variance");
    okIcon.style.display = "block";
    warnIcon.style.display = "none";
    title.innerText = "Balanced";
    sub.innerText = "All streams matched";
  }
}

// ==========================================
// RENDER: ADMIN PANEL
// ==========================================
function renderAdminPanel() {
  const formatAuditValue = (value, field) => {
    if (field === "__FULL_DAY__") return "Full-day snapshot";
    if (typeof value === "number") return `£${value.toFixed(2)}`;
    if (value === null || value === undefined || value === "") return "—";
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > 80 ? `${text.slice(0, 77)}...` : text;
  };

  const renderAuditTable = async () => {
    const tbody = document.getElementById("audit-log-table-body");
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-muted); padding:1.5rem;">Loading...</td></tr>`;
    const logs = await fetchAuditLog(400);
    if (logs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-muted); padding:1.5rem;">No audit entries found.</td></tr>`;
      return;
    }

    tbody.innerHTML = logs.map(log => {
      const ts = log.editedAt?.toDate ? log.editedAt.toDate().toLocaleString("en-GB") : "—";
      const typeLabel = log.changeType || "field-edit";
      return `
        <tr>
          <td>${log.date || "—"}</td>
          <td style="font-size:0.75rem; color:var(--text-secondary);">${typeLabel}</td>
          <td style="font-family:monospace; font-size:0.75rem; color:var(--text-muted);">${log.field || "—"}</td>
          <td style="font-size:0.75rem; color:var(--danger);">${formatAuditValue(log.oldValue, log.field)}</td>
          <td style="font-size:0.75rem; color:var(--success);">${formatAuditValue(log.newValue, log.field)}</td>
          <td style="font-size:0.75rem; color:var(--text-secondary);">${log.changeNote || "—"}</td>
          <td style="font-size:0.8rem;">${log.editedBy || "—"}</td>
          <td style="font-size:0.75rem; color:var(--text-muted);">${ts}</td>
        </tr>
      `;
    }).join("");
  };

  const renderAdminDateStatusList = async () => {
    const listEl = document.getElementById("admin-date-status-list");
    if (!listEl) return;

    const dayHasMeaningfulData = (day) => {
      if (!day) return false;

      const hasNonZero = (value) => typeof value === "number" && Math.abs(value) > 0.0001;
      const objectHasNonZero = (obj) => Object.values(obj || {}).some(v => typeof v === "number" && hasNonZero(v));

      // Voucher rows
      if ((day.vouchers || []).length > 0) return true;

      // Departmental takings
      if (Object.values(day.departmentalTakings || {}).some(objectHasNonZero)) return true;

      // Till readings (x/z/physical)
      if (Object.values(day.tillReadings || {}).some(tenders =>
        Object.values(tenders || {}).some(reading => objectHasNonZero(reading || {}))
      )) return true;

      // Reception banking entries
      if ((day.receptionBanking?.depositRows || []).length > 0) return true;
      if ((day.receptionBanking?.roomPayments || []).some(room =>
        ["cash", "cheque", "bacs", "card", "amex"].some(k => hasNonZero(room?.[k]))
      )) return true;

      // Core controls/targets/counts
      if (objectHasNonZero(day.serviceChargeSplit || {})) return true;
      if (objectHasNonZero(day.receptionCardTerminals || {})) return true;
      if (objectHasNonZero(day.rezlynxTargets || {})) return true;
      if (objectHasNonZero(day.bankingCounts || {})) return true;
      if (objectHasNonZero(day.tipsTarget || {})) return true;
      if (objectHasNonZero(day.serviceChargeTarget || {})) return true;
      if (objectHasNonZero(day.salonRevenue || {})) return true;

      if (day.salonTakedown?.cashActive || day.salonTakedown?.cardActive || day.salonTakedown?.amexActive) return true;
      if (hasNonZero(day.salonTakedown?.cashVal || 0) || hasNonZero(day.salonTakedown?.cardVal || 0) || hasNonZero(day.salonTakedown?.amexVal || 0)) return true;

      // PDQ totals rows
      if (Object.values(day.pdqEodTotals || {}).some(row => objectHasNonZero(row || {}))) return true;

      return false;
    };

    const endDate = todayString();
    const startDate = shiftDate(endDate, -120);
    const [days, logs] = await Promise.all([
      fetchDateRange(startDate, endDate),
      fetchAuditLog(1000)
    ]);

    const meaningfulDays = days.filter(dayHasMeaningfulData);

    if (!meaningfulDays.length) {
      listEl.innerHTML = `<p style="font-size:0.8rem; color:var(--text-muted); margin-top:0.6rem;">No days with entered data found in selected range.</p>`;
      return;
    }

    const alteredDates = new Set(logs.map(log => log.date).filter(Boolean));
    const toUkDate = (isoDate) => {
      if (!isoDate || typeof isoDate !== "string") return isoDate || "";
      const parts = isoDate.split("-");
      if (parts.length !== 3) return isoDate;
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    };
    const statuses = meaningfulDays.map(day => {
      const metrics = calculateBankingChannels(day);
      const channels = ["cash", "card", "amex", "bacs", "cheque", "secureTrading", "byTable"];
      const hasVariance = channels.some(ch => Math.abs((day.rezlynxTargets?.[ch] || 0) - (metrics[ch] || 0)) > 0.009);
      const isAltered = alteredDates.has(day.date);
      const statusClass = isAltered ? "status-altered" : (hasVariance ? "status-warning" : "status-balanced");
      return { date: day.date, statusClass };
    }).sort((a, b) => a.date < b.date ? 1 : -1);

    listEl.innerHTML = statuses.map(item => (
      `<button type="button" class="admin-date-chip ${item.statusClass}" data-admin-date="${item.date}">${toUkDate(item.date)}</button>`
    )).join("");

    listEl.querySelectorAll(".admin-date-chip").forEach(btn => {
      btn.onclick = () => {
        const picker = document.getElementById("admin-date-picker");
        if (picker) picker.value = btn.getAttribute("data-admin-date");
        const loadBtn = document.getElementById("admin-load-date-btn");
        if (loadBtn) loadBtn.click();
      };
    });
  };

  // Admin sub-nav tabs
  document.querySelectorAll(".admin-tab-btn").forEach(btn => {
    btn.addEventListener("click", e => {
      document.querySelectorAll(".admin-tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".admin-tab-content").forEach(c => c.style.display = "none");
      btn.classList.add("active");
      const tabId = btn.getAttribute("data-admin-tab");
      const content = document.getElementById(`admin-tab-${tabId}`);
      if (content) content.style.display = "";
    });
  });

  renderOutletConfigToggles();
  renderAdminDateStatusList();

  const adminDatePickerEl = document.getElementById("admin-date-picker");
  if (adminDatePickerEl && !adminDatePickerEl.value) {
    adminDatePickerEl.value = state.selectedDate || todayString();
  }

  // Load historical date for editing
  document.getElementById("admin-load-date-btn").onclick = async () => {
    const datePicker = document.getElementById("admin-date-picker");
    const dateStr = datePicker.value;
    if (!dateStr) return;

    const dayData = await loadOrCreateDay(dateStr);
    const originalData = JSON.parse(JSON.stringify(dayData));
    const editPanel = document.getElementById("admin-edit-panel");
    const editInfo  = document.getElementById("admin-edit-info");
    editPanel.style.display = "";
    editInfo.style.color = "var(--warning)";
    editInfo.innerText = `Editing historical record: ${dateStr}. Full-state changes require a mandatory note and are fully logged.`;

    // Full-day editor to allow all fields to be reviewed/changed
    const container = document.getElementById("admin-edit-form-container");
    container.innerHTML = `
      <div class="glass-card" style="border-left: 3px solid var(--warning);">
        <p style="font-size:0.85rem; color:var(--text-secondary); margin-bottom:1rem;">Edit any field for ${dateStr}. A full before/after state is recorded in the Audit Trail.</p>
        <div class="form-group" style="margin-bottom:1rem;">
          <label for="admin-change-note">General Change Note (required)</label>
          <textarea id="admin-change-note" class="form-input" rows="2" placeholder="Explain why this historical change is being made..."></textarea>
        </div>
        <details style="margin-bottom:1rem; border:1px solid var(--border-color); border-radius:8px; padding:0.65rem 0.75rem; background:rgba(255,255,255,0.02);">
          <summary style="cursor:pointer; font-weight:600; color:var(--text-secondary);">Advanced: Full Day Data (JSON)</summary>
          <p style="font-size:0.78rem; color:var(--text-muted); margin:0.55rem 0 0.65rem;">Edit only if needed. This controls all fields for the selected date.</p>
          <div class="form-group" style="margin-bottom:0;">
            <textarea id="admin-full-json-editor" class="form-input" rows="18" style="font-family:Consolas, Monaco, monospace; font-size:0.78rem; line-height:1.4;">${JSON.stringify(dayData, null, 2)}</textarea>
          </div>
        </details>
        <button class="btn btn-primary" id="admin-save-edits-btn">
          <svg viewBox="0 0 24 24" style="width:15px;height:15px;stroke:currentColor;fill:none;stroke-width:2.5;"><polyline points="20 6 9 17 4 12"/></svg>
          Save Historical Edits (Full Snapshot)
        </button>
      </div>
    `;

    document.getElementById("admin-save-edits-btn").onclick = async () => {
      const noteEl = document.getElementById("admin-change-note");
      const jsonEl = document.getElementById("admin-full-json-editor");
      const note = (noteEl?.value || "").trim();

      if (!note) {
        editInfo.innerText = "Change note is required before saving historical edits.";
        editInfo.style.color = "var(--danger)";
        return;
      }

      let parsedData;
      try {
        parsedData = JSON.parse(jsonEl.value);
      } catch (err) {
        editInfo.innerText = `Invalid JSON: ${err.message}`;
        editInfo.style.color = "var(--danger)";
        return;
      }

      parsedData.date = dateStr;
      const beforeJson = JSON.stringify(originalData);
      const afterJson = JSON.stringify(parsedData);
      if (beforeJson === afterJson) {
        editInfo.innerText = "No changes detected.";
        editInfo.style.color = "var(--text-secondary)";
        return;
      }

      await saveDay(dateStr, parsedData);
      await writeAuditLog(dateStr, "__FULL_DAY__", "snapshot-before", "snapshot-after", {
        changeType: "historical-full-state",
        changeNote: note,
        oldState: originalData,
        newState: parsedData
      });

      editInfo.innerText = `✅ Saved and logged full-state change for ${dateStr}.`;
      editInfo.style.color = "var(--success)";
      await renderAdminDateStatusList();
      await renderAuditTable();
    };
  };

  // Audit log refresh
  document.getElementById("refresh-audit-log-btn").onclick = renderAuditTable;

  // Reports
  document.querySelectorAll(".report-gen-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const reportType = btn.getAttribute("data-report");
      const startDate  = document.getElementById("report-start-date").value;
      const endDate    = document.getElementById("report-end-date").value;
      if (!startDate || !endDate) {
        alert("Please select both a start and end date.");
        return;
      }
      btn.disabled = true;
      btn.innerText = "Generating...";
      await generateReport(reportType, startDate, endDate);
      btn.disabled = false;
      btn.innerHTML = btn.innerHTML; // reset text
    });
  });

  renderAuditTable();
}

// ==========================================
// REPORT GENERATOR
// ==========================================
async function generateReport(type, startDate, endDate) {
  const days = await fetchDateRange(startDate, endDate);
  const activeOuts = getActiveOutlets();
  const outputContainer = document.getElementById("report-output-container");
  const titleEl = document.getElementById("report-output-title");
  const tableWrapper = document.getElementById("report-output-table-wrapper");
  const pdfBtn = document.getElementById("export-report-pdf-btn");

  outputContainer.style.display = "";

  let headers = [];
  let rows    = [];
  let csvData = [];
  let title   = "";

  if (type === "daily-eod" || type === "weekly-revenue") {
    title = type === "daily-eod" ? "Daily EOD Summary" : "Weekly Revenue Summary";
    headers = ["Date", ...activeOuts.map(o => o.name + " (£)"), "Total (£)", "Vouchers (£)", "Net (£)"];
    rows = days.map(day => {
      const fin = processDailyFinancials(day, activeOuts);
      const vTotal = (day.vouchers||[]).reduce((s,v) => s+(v.value||0), 0);
      const gross  = activeOuts.reduce((s,out) => {
        const d = day.departmentalTakings?.[out.id]||{};
        return s+(d.food||0)+(d.drink||0)+(d.funcFood||0)+(d.funcDrink||0)+(d.tempDrink||0)+(d.gardenFood||0)+(d.gardenDrink||0);
      }, 0);
      return [day.date, ...activeOuts.map(out => {
        const loc = fin.locations[out.id];
        return `£${(loc?.processed?.total||0).toFixed(2)}`;
      }), `£${gross.toFixed(2)}`, `£${vTotal.toFixed(2)}`, `£${fin.totalIncomeAdjusted.toFixed(2)}`];
    });
  } else if (type === "variance-report") {
    title = "Variance Report";
    headers = ["Date", ...ALL_CHANNELS.map(ch => ch.name+" Var (£)"), "Any Variance"];
    rows = days.map(day => {
      const metrics = calculateBankingChannels(day);
      const vars    = ALL_CHANNELS.map(ch => {
        const v = (day.rezlynxTargets?.[ch.id]||0) - (metrics[ch.id]||0);
        return v.toFixed(2);
      });
      const hasVar = vars.some(v => Math.abs(parseFloat(v)) > 0.009);
      return [day.date, ...vars.map(v => `£${v}`), hasVar ? "YES ⚠️" : "OK ✓"];
    });
  } else if (type === "vouchers-log") {
    title = "Voucher Redemption Log";
    headers = ["Date","Location","Voucher Type","Value (£)"];
    rows = days.flatMap(day =>
      (day.vouchers||[]).map(v => [day.date, v.bar||"—", v.type||"—", `£${(v.value||0).toFixed(2)}`])
    );
  } else if (type === "service-charge") {
    title = "Service Charge Summary";
    headers = ["Date","SC Cash (£)","SC Card (£)","Total SC (£)","PDQ Tips (£)"];
    rows = days.map(day => {
      const sc = getServiceChargeTotals(day);
      const tips = getPdqTipsTotal(day);
      return [day.date, `£${sc.cash.toFixed(2)}`, `£${sc.card.toFixed(2)}`, `£${sc.total.toFixed(2)}`, `£${tips.toFixed(2)}`];
    });
  } else if (type === "salon-revenue") {
    title = "Salon Revenue Report";
    headers = ["Date","Treatments (£)","Products (£)","Total Salon (£)"];
    rows = days.map(day => {
      const t = day.salonRevenue?.treatments||0;
      const p = day.salonRevenue?.products||0;
      return [day.date, `£${t.toFixed(2)}`, `£${p.toFixed(2)}`, `£${(t+p).toFixed(2)}`];
    });
  }

  titleEl.innerText = `${title} — ${startDate} to ${endDate} (${days.length} days)`;

  // Render table
  tableWrapper.innerHTML = `
    <table class="custom-table" style="font-size:0.8rem;">
      <thead><tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>
    <div class="report-legal-footer">
      <div class="global-legal-line">
        <span>EOD Reconciliation &amp; Banking Engine Powered by ItsMyApp.co.uk</span>
        <span>Supplied by Whole Hospitality</span>
        <span>All rights reserved</span>
        <span>&copy; 2026</span>
      </div>
      <a href="mailto:hello@itsmyapp.co.uk" class="global-legal-brand-link" title="Email hello@itsmyapp.co.uk">
        <img src="assets/itsmyapp_logo.png" alt="ItsMyApp logo">
        <span>hello@itsmyapp.co.uk</span>
      </a>
    </div>
  `;

  // Prepare CSV export
  csvData = [headers, ...rows];
  document.getElementById("export-report-csv-btn").onclick = () => {
    const csvWithFooter = [
      ...csvData,
      [""],
      ["EOD Reconciliation & Banking Engine Powered by ItsMyApp.co.uk | Supplied by Whole Hospitality | All rights reserved | © 2026 | hello@itsmyapp.co.uk"]
    ];
    const csvString = csvWithFooter.map(row => row.map(cell => `"${cell}"`).join(",")).join("\n");
    const blob = new Blob([csvString], { type: "text/csv" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href = url; a.download = `${type}_${startDate}_${endDate}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (pdfBtn) {
    const singleDay = startDate === endDate;
    pdfBtn.disabled = !singleDay;
    pdfBtn.title = singleDay ? "Export selected day as PDF" : "PDF output requires a single day (same from/to date)";

    pdfBtn.onclick = async () => {
      if (!singleDay) {
        alert("Select a single day (same From and To date) to export PDF.");
        return;
      }

      const dayData = days.find(d => d.date === startDate);
      if (!dayData) {
        alert("No data found for selected day.");
        return;
      }

      const escapeHtml = (text) => String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#039;");

      const toUkDate = (isoDate) => {
        const parts = String(isoDate || "").split("-");
        if (parts.length !== 3) return String(isoDate || "");
        return `${parts[2]}/${parts[1]}/${parts[0]}`;
      };

      const allLogs = await fetchAuditLog(2000);
      const dayLogs = allLogs
        .filter(log => log.date === startDate)
        .sort((a, b) => {
          const aMs = a.editedAt?.toDate ? a.editedAt.toDate().getTime() : 0;
          const bMs = b.editedAt?.toDate ? b.editedAt.toDate().getTime() : 0;
          return bMs - aMs;
        });

      const printedAt = new Date();
      const printedBy = getCurrentUser()?.email || "unknown";
      const printableRows = rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("");
      const auditRows = dayLogs.length
        ? dayLogs.map(log => {
            const ts = log.editedAt?.toDate ? log.editedAt.toDate().toLocaleString("en-GB") : "—";
            return `<tr>
              <td>${escapeHtml(log.changeType || "field-edit")}</td>
              <td>${escapeHtml(log.field || "—")}</td>
              <td>${escapeHtml(log.editedBy || "—")}</td>
              <td>${escapeHtml(ts)}</td>
              <td>${escapeHtml(log.changeNote || "—")}</td>
            </tr>`;
          }).join("")
        : `<tr><td colspan="5" style="text-align:center; color:#6b7280;">No audit log entries for this date.</td></tr>`;

      printHtmlViaHiddenFrame(`
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8">
          <title>${escapeHtml(title)} - ${escapeHtml(startDate)}</title>
          <style>
            body { font-family: Arial, sans-serif; color:#111827; margin: 24px; }
            h1 { margin: 0 0 6px; font-size: 20px; }
            h2 { margin: 20px 0 8px; font-size: 14px; }
            .meta { font-size: 12px; color:#374151; margin-bottom: 12px; }
            table { width:100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
            th, td { border:1px solid #d1d5db; padding: 6px 8px; text-align:left; vertical-align: top; }
            th { background:#f3f4f6; }
            .footer { margin-top: 18px; border-top:1px solid #d1d5db; padding-top: 10px; font-size: 11px; color:#374151; }
            .footer img { width:18px; height:18px; vertical-align: middle; margin-right: 6px; }
            .line { margin-bottom: 4px; }
          </style>
        </head>
        <body>
          <h1>EOD Reconciliation & Banking Engine</h1>
          <div class="meta">
            <div>Report: ${escapeHtml(title)}</div>
            <div>Day: ${escapeHtml(toUkDate(startDate))}</div>
            <div>Printed by: ${escapeHtml(printedBy)}</div>
            <div>Printed at: ${escapeHtml(printedAt.toLocaleString("en-GB"))}</div>
          </div>

          <h2>Report Data</h2>
          <table>
            <thead><tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
            <tbody>${printableRows}</tbody>
          </table>

          <h2>Audit Log (Who / What / When)</h2>
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Field</th>
                <th>Changed By</th>
                <th>Changed At</th>
                <th>Change Note</th>
              </tr>
            </thead>
            <tbody>${auditRows}</tbody>
          </table>

          <div class="footer">
            <div class="line">EOD Reconciliation & Banking Engine Powered by ItsMyApp.co.uk | Supplied by Whole Hospitality | All rights reserved | © 2026</div>
            <div class="line"><img src="${location.origin}/assets/itsmyapp_logo.png" alt="ItsMyApp logo">hello@itsmyapp.co.uk</div>
          </div>
        </body>
        </html>
      `);
    };
  }
}

function printHtmlViaHiddenFrame(html) {
  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.setAttribute("aria-hidden", "true");
  document.body.appendChild(frame);

  const doc = frame.contentWindow?.document;
  if (!doc || !frame.contentWindow) {
    frame.remove();
    alert("Could not open print preview. Please try again.");
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  setTimeout(() => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } finally {
      setTimeout(() => frame.remove(), 1500);
    }
  }, 300);
}

async function exportDailyFullAuditPdf(dateStr) {
  const days = await fetchDateRange(dateStr, dateStr);
  const day = days[0];
  if (!day) {
    alert("No data found for selected day.");
    return;
  }

  const escapeHtml = (text) => String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");

  const toUkDate = (isoDate) => {
    const parts = String(isoDate || "").split("-");
    if (parts.length !== 3) return String(isoDate || "");
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  };

  const activeOuts = getActiveOutlets();
  const financials = processDailyFinancials(day, activeOuts);
  const sc = getServiceChargeTotals(day);
  const tips = getPdqTipsTotal(day);
  const channels = calculateBankingChannels(day);
  const targets = day.rezlynxTargets || {};
  const vouchers = day.vouchers || [];
  const depositRows = day.receptionBanking?.depositRows || [];
  const roomRows = day.receptionBanking?.roomPayments || [];

  const getSum = (rows, col) => rows.reduce((sum, row) => sum + (parseFloat(row?.[col]) || 0), 0);
  const rbCash = getSum(depositRows, "cash") + getSum(roomRows, "cash");
  const rbCard = getSum(depositRows, "card") + getSum(roomRows, "card");
  const rbAmex = getSum(depositRows, "amex") + getSum(roomRows, "amex");
  const rbBacs = getSum(depositRows, "bacs") + getSum(roomRows, "bacs");
  const rbCheque = getSum(depositRows, "cheque") + getSum(roomRows, "cheque");

  const allLogs = await fetchAuditLog(5000);
  const dayLogs = allLogs
    .filter(log => log.date === dateStr)
    .sort((a, b) => {
      const aMs = a.editedAt?.toDate ? a.editedAt.toDate().getTime() : 0;
      const bMs = b.editedAt?.toDate ? b.editedAt.toDate().getTime() : 0;
      return bMs - aMs;
    });

  const printedAt = new Date();
  const printedBy = getCurrentUser()?.email || "unknown";

  const channelKeys = ["cash", "card", "amex", "bacs", "cheque", "secureTrading", "byTable"];
  const channelRows = channelKeys.map(key => {
    const target = parseFloat(targets[key] || 0);
    const actual = parseFloat(channels[key] || 0);
    const variance = target - actual;
    const label = ALL_CHANNELS.find(ch => ch.id === key)?.name || key;
    return `<tr>
      <td>${escapeHtml(label)}</td>
      <td>£${target.toFixed(2)}</td>
      <td>£${actual.toFixed(2)}</td>
      <td>£${variance.toFixed(2)}</td>
    </tr>`;
  }).join("");

  const voucherRows = vouchers.length
    ? vouchers.map(v => `<tr><td>${escapeHtml(v.bar || "—")}</td><td>${escapeHtml(v.type || "—")}</td><td>£${parseFloat(v.value || 0).toFixed(2)}</td></tr>`).join("")
    : `<tr><td colspan="3" style="text-align:center;color:#6b7280;">No vouchers logged.</td></tr>`;

  const auditRows = dayLogs.length
    ? dayLogs.map(log => {
        const ts = log.editedAt?.toDate ? log.editedAt.toDate().toLocaleString("en-GB") : "—";
        return `<tr>
          <td>${escapeHtml(log.changeType || "field-edit")}</td>
          <td>${escapeHtml(log.field || "—")}</td>
          <td>${escapeHtml(log.editedBy || "—")}</td>
          <td>${escapeHtml(ts)}</td>
          <td>${escapeHtml(log.changeNote || "—")}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="5" style="text-align:center;color:#6b7280;">No audit entries for this day.</td></tr>`;

  printHtmlViaHiddenFrame(`
    <!doctype html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Daily Full Audit - ${escapeHtml(dateStr)}</title>
      <style>
        body { font-family: Arial, sans-serif; color:#111827; margin: 22px; }
        h1 { margin:0 0 8px; font-size:20px; }
        h2 { margin:18px 0 8px; font-size:14px; }
        .meta { font-size:12px; color:#374151; margin-bottom:10px; }
        .summary-grid { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:8px; }
        .card { border:1px solid #d1d5db; padding:8px; border-radius:6px; font-size:12px; }
        table { width:100%; border-collapse:collapse; font-size:12px; }
        th, td { border:1px solid #d1d5db; padding:6px 8px; text-align:left; vertical-align:top; }
        th { background:#f3f4f6; }
        .footer { margin-top:16px; border-top:1px solid #d1d5db; padding-top:10px; font-size:11px; color:#374151; }
        .line { margin-bottom:4px; }
      </style>
    </head>
    <body>
      <h1>Daily Full Audit Report</h1>
      <div class="meta">
        <div>Day: ${escapeHtml(toUkDate(dateStr))}</div>
        <div>Printed by: ${escapeHtml(printedBy)}</div>
        <div>Printed at: ${escapeHtml(printedAt.toLocaleString("en-GB"))}</div>
      </div>

      <div class="summary-grid">
        <div class="card">
          <strong>Income Control</strong><br>
          Net Income: £${financials.totalIncomeAdjusted.toFixed(2)}<br>
          Service Charge: £${sc.total.toFixed(2)}<br>
          Tips: £${tips.toFixed(2)}<br>
          Total Posted: £${(financials.totalIncomeAdjusted + sc.total + tips).toFixed(2)}
        </div>
        <div class="card">
          <strong>Reception Banking Totals</strong><br>
          Cash: £${rbCash.toFixed(2)}<br>
          Card: £${rbCard.toFixed(2)}<br>
          Amex: £${rbAmex.toFixed(2)}<br>
          BACS: £${rbBacs.toFixed(2)}<br>
          Cheque: £${rbCheque.toFixed(2)}
        </div>
      </div>

      <h2>Channel Reconciliation</h2>
      <table>
        <thead><tr><th>Channel</th><th>Target</th><th>Banking</th><th>Variance</th></tr></thead>
        <tbody>${channelRows}</tbody>
      </table>

      <h2>Vouchers</h2>
      <table>
        <thead><tr><th>Location</th><th>Type</th><th>Value</th></tr></thead>
        <tbody>${voucherRows}</tbody>
      </table>

      <h2>Audit Log (Who / What / When)</h2>
      <table>
        <thead><tr><th>Type</th><th>Field</th><th>Changed By</th><th>Changed At</th><th>Change Note</th></tr></thead>
        <tbody>${auditRows}</tbody>
      </table>

      <div class="footer">
        <div class="line">EOD Reconciliation & Banking Engine Powered by ItsMyApp.co.uk | Supplied by Whole Hospitality | All rights reserved | © 2026</div>
        <div class="line">hello@itsmyapp.co.uk</div>
      </div>
    </body>
    </html>
  `);
}

// ==========================================
// OUTLET CONFIG TOGGLES (Admin)
// ==========================================
function renderOutletConfigToggles() {
  const container = document.getElementById("outlet-config-toggles");
  if (!container) return;
  const cfg = getConfig();
  container.innerHTML = ALL_OUTLETS.map(out => `
    <div style="display:flex; justify-content:space-between; align-items:center; padding:0.85rem 0; border-bottom:1px solid var(--border-color);">
      <div>
        <div style="font-weight:600;">${out.name}</div>
        <div style="font-size:0.75rem; color:var(--text-muted);">${out.group}</div>
      </div>
      <label class="switch">
        <input type="checkbox" class="outlet-visibility-toggle" data-outlet="${out.id}" ${cfg.outlets?.[out.id] ? "checked" : ""}>
        <span class="slider"></span>
      </label>
    </div>
  `).join("");

  container.querySelectorAll(".outlet-visibility-toggle").forEach(toggle => {
    toggle.addEventListener("change", async e => {
      const outletId = e.target.getAttribute("data-outlet");
      await setOutletVisible(outletId, e.target.checked);
      // Config update fires via real-time listener and rerenders
    });
  });

  const dailyAuditPdfBtn = document.getElementById("export-daily-audit-pdf-btn");
  if (dailyAuditPdfBtn) {
    dailyAuditPdfBtn.onclick = async () => {
      const startDate = document.getElementById("report-start-date").value;
      const endDate = document.getElementById("report-end-date").value;
      if (!startDate || !endDate) {
        alert("Please select both a start and end date.");
        return;
      }
      if (startDate !== endDate) {
        alert("Daily Full Audit PDF requires a single day. Set From and To to the same date.");
        return;
      }

      dailyAuditPdfBtn.disabled = true;
      const originalLabel = dailyAuditPdfBtn.innerText;
      dailyAuditPdfBtn.innerText = "Preparing PDF...";
      try {
        await exportDailyFullAuditPdf(startDate);
      } finally {
        dailyAuditPdfBtn.disabled = false;
        dailyAuditPdfBtn.innerText = originalLabel;
      }
    };
  }
}

// ==========================================
// COMPLIANCE MODAL
// ==========================================
function openComplianceModal(docId) {
  const modal = document.getElementById("compliance-modal-ui");
  const doc   = complianceDocs[docId];
  if (!doc) return;
  document.getElementById("modal-doc-title").innerText = doc.title;
  document.getElementById("modal-doc-body").innerHTML  = doc.content;
  modal.classList.add("active");
}

function closeComplianceModal() {
  document.getElementById("compliance-modal-ui").classList.remove("active");
}

// ==========================================
// SYSTEM INITIALIZATION
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  applyVersionLabels();

  // ---- Login Form ----
  const loginEmailEl    = document.getElementById("login-email");
  const loginPasswordEl = document.getElementById("login-password");
  const loginSubmitBtn  = document.getElementById("login-submit-btn");
  const loginErrorText  = document.getElementById("login-error-text");
  const forgotBtn       = document.getElementById("forgot-password-btn");
  const loginFormPanel  = document.getElementById("login-form-panel");
  const resetFormPanel  = document.getElementById("reset-form-panel");
  const resetEmailEl    = document.getElementById("reset-email");
  const resetSendBtn    = document.getElementById("reset-send-btn");
  const resetCancelBtn  = document.getElementById("reset-cancel-btn");
  const resetStatusEl   = document.getElementById("reset-status-text");
  const togglePwdBtn    = document.getElementById("toggle-password-btn");
  const eyeOpen         = document.getElementById("eye-open-icon");
  const eyeClosed       = document.getElementById("eye-closed-icon");

  // Password visibility toggle
  togglePwdBtn?.addEventListener("click", () => {
    const isPwd = loginPasswordEl.type === "password";
    loginPasswordEl.type = isPwd ? "text" : "password";
    eyeOpen.style.display   = isPwd ? "none" : "";
    eyeClosed.style.display = isPwd ? "" : "none";
  });

  async function doLogin() {
    const email    = loginEmailEl.value.trim();
    const password = loginPasswordEl.value;
    if (!email || !password) { loginErrorText.innerText = "Please enter email and password."; return; }
    loginSubmitBtn.disabled  = true;
    loginSubmitBtn.innerText = "Signing in…";
    loginErrorText.innerText = "";
    try {
      await signIn(email, password);
      // onAuthStateChanged will handle UI unlock
    } catch (err) {
      loginErrorText.innerText = err.code === "auth/invalid-credential"
        ? "Incorrect email or password."
        : "Sign-in failed. Please try again.";
      loginSubmitBtn.disabled  = false;
      loginSubmitBtn.innerHTML = `<svg viewBox="0 0 24 24" style="width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2.5;"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg> Sign In`;
    }
  }

  loginSubmitBtn?.addEventListener("click", doLogin);
  loginPasswordEl?.addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
  loginEmailEl?.addEventListener("keydown", e => { if (e.key === "Enter") loginPasswordEl.focus(); });

  // Forgot password
  forgotBtn?.addEventListener("click", () => {
    loginFormPanel.style.display  = "none";
    resetFormPanel.style.display  = "";
    resetEmailEl.value = loginEmailEl.value;
  });
  resetCancelBtn?.addEventListener("click", () => {
    resetFormPanel.style.display  = "none";
    loginFormPanel.style.display  = "";
    resetStatusEl.innerText       = "";
  });
  resetSendBtn?.addEventListener("click", async () => {
    const email = resetEmailEl.value.trim();
    if (!email) { resetStatusEl.style.color="var(--danger)"; resetStatusEl.innerText="Please enter your email."; return; }
    try {
      await sendPasswordReset(email);
      resetStatusEl.style.color = "var(--success)";
      resetStatusEl.innerText   = `Reset email sent to ${email}. Check your inbox.`;
    } catch (err) {
      resetStatusEl.style.color = "var(--danger)";
      resetStatusEl.innerText   = "Failed to send reset email. Check the address is correct.";
    }
  });

  // ---- Firebase Auth Observer ----
  initAuthObserver(
    async (user, role, hotelId) => {
      try {
        // Force Firestore to wait a tiny bit to ensure it gets the refreshed token
        await new Promise(r => setTimeout(r, 500));
        
        // Signed in — set up everything
        setHotelId(hotelId);
        await loadHotelConfig(() => {
          // Config changed (admin toggled outlet) — re-render active tab
          refreshTabUI(state.activeTab);
          renderOutletConfigToggles();
        });

        // Update sidebar user info
        const nameEl   = document.getElementById("sidebar-user-name");
        const roleEl   = document.getElementById("sidebar-role-badge");
        const avatarEl = document.getElementById("user-avatar-initials");
        if (nameEl)   nameEl.innerText   = user.displayName || user.email;
        if (avatarEl) avatarEl.innerText = (user.displayName || user.email || "?").charAt(0).toUpperCase();
        if (roleEl) {
          if (role === "developer") roleEl.innerText = "Developer";
          else if (role === "admin") roleEl.innerText = "Administrator";
          else roleEl.innerText = "Floor Manager";
          
          roleEl.className = "user-role-badge " + ((role === "admin" || role === "developer") ? "role-admin" : "role-manager");
        }

        // Show/hide Admin nav item
        const adminNav = document.getElementById("nav-admin");
        if (adminNav) adminNav.classList.toggle("hidden", !(role === "admin" || role === "developer"));

        // Show/hide salon report button based on config
        const salonReportBtn = document.getElementById("btn-report-salon");
        if (salonReportBtn) salonReportBtn.classList.toggle("hidden", !getConfig().outlets?.salon);

        // Show app, hide gatekeeper
        document.getElementById("gatekeeper").classList.add("hidden");
        document.getElementById("app-shell").classList.remove("hidden");

        // Set today and load
        const today = todayString();
        state.selectedDate = today;
        document.getElementById("selected-date").value = today;
        await setDate(today);

        // Inactivity timer
        const lockAction = () => {
          signOutUser();
          document.getElementById("gatekeeper").classList.remove("hidden");
          document.getElementById("app-shell").classList.add("hidden");
          if (state.dayUnsubscribe) state.dayUnsubscribe();
        };
        ["mousemove","keypress","click","touchstart"].forEach(ev =>
          window.addEventListener(ev, () => resetInactivityTimer(lockAction))
        );
        resetInactivityTimer(lockAction);
      } catch (err) {
        console.error("Initialization error:", err);
        loginErrorText.innerText = "Error loading database: " + err.message;
        loginSubmitBtn.disabled  = false;
        loginSubmitBtn.innerHTML = `<svg viewBox="0 0 24 24" style="width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2.5;"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg> Sign In`;
        // Force signout so they can try again with a fresh token
        await signOutUser();
      }
    },
    () => {
      // Signed out
      clearInactivityTimer();
      document.getElementById("gatekeeper").classList.remove("hidden");
      document.getElementById("app-shell").classList.add("hidden");
      loginSubmitBtn.disabled  = false;
      loginSubmitBtn.innerHTML = `<svg viewBox="0 0 24 24" style="width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2.5;"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg> Sign In`;
      loginPasswordEl.value = "";
    }
  );

  // ---- Sign Out Button ----
  document.getElementById("lock-app-btn")?.addEventListener("click", () => {
    if (state.dayUnsubscribe) state.dayUnsubscribe();
    signOutUser();
  });

  // ---- Tab Navigation ----
  document.querySelectorAll(".nav-list .nav-item").forEach(item => {
    item.addEventListener("click", () => switchTab(item.getAttribute("data-target")));
  });

  // ---- Date Navigation ----
  document.getElementById("selected-date").addEventListener("change", e => setDate(e.target.value));
  document.getElementById("prev-date-btn").addEventListener("click", () => setDate(shiftDate(state.selectedDate, -1)));
  document.getElementById("next-date-btn").addEventListener("click", () => setDate(shiftDate(state.selectedDate, +1)));

  // ---- Voucher Add Button ----
  document.getElementById("add-voucher-row-btn").addEventListener("click", () => {
    if (!state.activeDay.vouchers) state.activeDay.vouchers = [];
    const activeOuts = getActiveOutlets();
    state.activeDay.vouchers.push({
      id: "v_" + Date.now(),
      bar: activeOuts[0]?.name || "",
      type: "Gift",
      value: 0
    });
    scheduleSave(); renderVoucherLogger();
  });

  // ---- Beacon click to balancing ----
  document.getElementById("dashboard-beacon")?.addEventListener("click", () => switchTab("balancing"));

  // ---- Diagnostics ----
  document.getElementById("trigger-diag-btn").addEventListener("click", () => {
    const textEl = document.getElementById("diag-results-text");
    textEl.style.color  = "var(--text-secondary)";
    textEl.innerText    = "Running diagnostics…";
    setTimeout(() => {
      const result = runDiagnostics();
      if (result.passed) {
        textEl.style.color = "var(--success)";
        textEl.innerText   = `✅ All ${4} diagnostic tests passed. Mathematical engine verified.`;
      } else {
        textEl.style.color = "var(--danger)";
        textEl.innerText   = `❌ ${result.errors.length} test(s) failed. Check browser console for details.`;
      }
    }, 300);
  });

  // ---- LocalStorage Migration ----
  document.getElementById("migrate-localstorage-btn")?.addEventListener("click", async () => {
    const statusEl = document.getElementById("migration-status-text");
    statusEl.style.color  = "var(--text-secondary)";
    statusEl.innerText    = "Scanning localStorage for legacy data…";
    try {
      const count = await migrateFromLocalStorage();
      if (count > 0) {
        statusEl.style.color = "var(--success)";
        statusEl.innerText   = `✅ Migrated ${count} day(s) to Firestore successfully. You can now use the app from any device.`;
      } else {
        statusEl.style.color = "var(--text-muted)";
        statusEl.innerText   = "No legacy data found in localStorage, or all days already exist in Firestore.";
      }
    } catch (err) {
      statusEl.style.color = "var(--danger)";
      statusEl.innerText   = `Migration failed: ${err.message}`;
    }
  });

  // ---- Compliance Modals ----
  document.querySelectorAll(".compliance-link").forEach(link => {
    link.addEventListener("click", e => {
      e.preventDefault();
      openComplianceModal(link.getAttribute("data-doc"));
    });
  });
  document.getElementById("modal-close-btn").addEventListener("click", closeComplianceModal);
  document.getElementById("compliance-modal-ui").addEventListener("click", e => {
    if (e.target.id === "compliance-modal-ui") closeComplianceModal();
  });

  // ---- Cookie Banner ----
  const cookieBanner = document.getElementById("cookie-banner-ui");
  if (!localStorage.getItem("antigravity_cookie_consent")) {
    setTimeout(() => cookieBanner.classList.add("active"), 1000);
  }
  document.getElementById("cookie-accept-btn").addEventListener("click", () => {
    localStorage.setItem("antigravity_cookie_consent", "true");
    cookieBanner.classList.remove("active");
  });

  // ---- Service Worker ----
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register(`./sw.js?v=${APP_VERSION}`)
        .then(reg => console.log("SW registered:", reg.scope))
        .catch(err => console.warn("SW failed:", err));
    });
  }
});
