// ==========================================
// FIRESTORE DATA LAYER
// Replaces all localStorage operations.
// Real-time sync via onSnapshot listeners.
// ==========================================

import { db } from "./firebase-config.js";
import { getCurrentUser, getCurrentHotelId } from "./auth.js";
import { ALL_OUTLETS, ALL_CHANNELS, TILL_TENDERS } from "./hotel-config.js";
import {
  doc, getDoc, setDoc, updateDoc,
  collection, addDoc,
  onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.8.1/firebase-firestore.js";

// ==========================================
// BLANK DAY DATA TEMPLATE
// Full schema — all outlets, all fields.
// Active outlets are filtered at render time by hotel config.
// ==========================================
export function getBlankDayData(dateString) {
  // Departmental takings — one entry per outlet
  const departmentalTakings = {};
  ALL_OUTLETS.forEach(outlet => {
    departmentalTakings[outlet.id] = {
      food:        0,
      drink:       0,
      funcFood:    0,
      funcDrink:   0,
      tempDrink:   0,
      gardenFood:  0,   // Used by "garden" outlet
      gardenDrink: 0,   // Used by "garden" outlet
      eposTotal:   0    // Rezlynx / EPOS Z Read total
    };
  });

  // X & Z Read matrix — one entry per outlet per tender
  const tillReadings = {};
  ALL_OUTLETS.filter(o => o.hasTillRead).forEach(outlet => {
    tillReadings[outlet.id] = {};
    TILL_TENDERS.forEach(tender => {
      tillReadings[outlet.id][tender.id] = {
        xRead:         0,
        zRead:         0,
        physicalCount: 0
        // difference = physicalCount - zRead (calculated, not stored)
      };
    });
  });

  // Rezlynx targets for balancing matrix
  const rezlynxTargets = {};
  ALL_CHANNELS.forEach(ch => { rezlynxTargets[ch.id] = 0; });

  // Manual banking counts for non-calculated channels
  const bankingCounts = {
    cashDrop:      0,  // Physical cash counted at EOD
    tillFloats:    0,  // Float deducted from cash count
    eposAmex:      0,  // Amex terminal reading
    bacs:          0,
    cheque:        0,
    secureTrading: 0,
    byTable:       0,
    pdqTips:       0   // Credit card gratuities — isolated from card totals
  };

  return {
    date:                dateString,
    departmentalTakings,
    tillReadings,
    vouchers:            [],
    serviceChargeSplit:  { cash: 0, card: 0 },
    receptionCardTerminals: { s41: 0, t41: 0, u41: 0, v41: 0 },
    salonTakedown: {
      cashActive:  false, cashVal:  0,
      cardActive:  false, cardVal:  0,
      amexActive:  false, amexVal:  0
    },
    salonRevenue: {
      treatments: 0,   // P&L: treatment services
      products:   0    // P&L: retail product sales
    },
    salonMirror: {
      c5: null,
      d5: null,
      f5: null,
      g5: null,
      h5: null,
      i5: null,
      j5: null,
      k5: null,
      sumifsG: 0,
      sumifsH: 0,
      p19: 0,
      q19: 0,
      r19: 0,
      d29: 0,
      i29: 0
    },
    receptionBanking: {
      depositRows: [],
      roomPayments: Array.from({ length: 18 }, (_, i) => ({
        room: i + 1, cash: 0, cheque: 0, bacs: 0, card: 0, amex: 0
      }))
    },
    pdqEodTotals: {},
    tipsTarget: { rezlynx: 0, reception: 0 },
    serviceChargeTarget: { rezlynx: 0 },
    rezlynxTargets,
    bankingCounts,
    // Metadata
    lastModifiedBy: null,
    lastModifiedAt: null,
    createdAt:      null
  };
}

// ==========================================
// MERGE — ensures existing saved days get new fields
// Call this after loading a day to back-fill missing schema fields
// ==========================================
export function mergeDaySchema(existingData, dateString) {
  const blank = getBlankDayData(dateString);

  // Deep merge: add missing top-level keys
  const merged = { ...blank, ...existingData };

  // Back-fill new outlet fields in departmentalTakings
  ALL_OUTLETS.forEach(outlet => {
    if (!merged.departmentalTakings[outlet.id]) {
      merged.departmentalTakings[outlet.id] = blank.departmentalTakings[outlet.id];
    } else {
      // Add any missing fields within existing outlet
      merged.departmentalTakings[outlet.id] = {
        ...blank.departmentalTakings[outlet.id],
        ...merged.departmentalTakings[outlet.id]
      };
    }
  });

  // Back-fill tillReadings for any missing outlets/tenders
  if (!merged.tillReadings) merged.tillReadings = {};
  ALL_OUTLETS.filter(o => o.hasTillRead).forEach(outlet => {
    if (!merged.tillReadings[outlet.id]) {
      merged.tillReadings[outlet.id] = blank.tillReadings[outlet.id];
    }
  });

  // Back-fill salonRevenue
  if (!merged.salonRevenue) merged.salonRevenue = { treatments: 0, products: 0 };
  if (!merged.salonMirror) merged.salonMirror = blank.salonMirror;
  merged.salonMirror = { ...blank.salonMirror, ...merged.salonMirror };
  
  // Back-fill pdqTips
  if (!merged.bankingCounts) merged.bankingCounts = blank.bankingCounts;
  if (merged.bankingCounts.pdqTips === undefined) merged.bankingCounts.pdqTips = 0;

  // Back-fill balancing helper tables
  if (!merged.pdqEodTotals) merged.pdqEodTotals = {};
  if (!merged.tipsTarget) merged.tipsTarget = { rezlynx: 0, reception: 0 };
  if (!merged.serviceChargeTarget) merged.serviceChargeTarget = { rezlynx: 0 };
  if (merged.serviceChargeTarget.rezlynx === undefined) merged.serviceChargeTarget.rezlynx = 0;

  // Back-fill rezlynxTargets roomCharges channel
  if (!merged.rezlynxTargets) merged.rezlynxTargets = blank.rezlynxTargets;
  if (merged.rezlynxTargets.roomCharges === undefined) merged.rezlynxTargets.roomCharges = 0;

  return merged;
}

// ==========================================
// LOAD OR CREATE A DAY
// ==========================================
export async function loadOrCreateDay(dateString) {
  const hotelId = getCurrentHotelId();
  const dayRef = doc(db, "hotels", hotelId, "eod", dateString);
  const snap = await getDoc(dayRef);

  if (snap.exists()) {
    // Merge existing data with current schema (handles migration)
    return mergeDaySchema(snap.data(), dateString);
  } else {
    // Brand new day — create blank document
    const blankDay = getBlankDayData(dateString);
    blankDay.createdAt = serverTimestamp();
    blankDay.lastModifiedBy = getCurrentUser()?.email || "system";
    blankDay.lastModifiedAt = serverTimestamp();
    await setDoc(dayRef, blankDay);
    return blankDay;
  }
}

// ==========================================
// SAVE ACTIVE DAY
// ==========================================
export async function saveDay(dateString, dayData) {
  const hotelId = getCurrentHotelId();
  const dayRef = doc(db, "hotels", hotelId, "eod", dateString);
  
  const dataToSave = {
    ...dayData,
    lastModifiedBy: getCurrentUser()?.email || "unknown",
    lastModifiedAt: serverTimestamp()
  };

  await setDoc(dayRef, dataToSave, { merge: true });
}

// ==========================================
// REAL-TIME LISTENER for a specific day
// Returns unsubscribe function
// ==========================================
export function subscribeToDayUpdates(dateString, onUpdate) {
  const hotelId = getCurrentHotelId();
  const dayRef = doc(db, "hotels", hotelId, "eod", dateString);
  
  return onSnapshot(dayRef, (snap) => {
    if (snap.exists()) {
      const merged = mergeDaySchema(snap.data(), dateString);
      onUpdate(merged);
    }
  });
}

// ==========================================
// WRITE AUDIT LOG ENTRY (Admin edits)
// ==========================================
export async function writeAuditLog(dateString, field, oldValue, newValue, meta = {}) {
  const hotelId = getCurrentHotelId();
  const logRef = collection(db, "hotels", hotelId, "auditLog");
  
  await addDoc(logRef, {
    editedBy:   getCurrentUser()?.email || "unknown",
    editedByUid: getCurrentUser()?.uid || "unknown",
    editedAt:   serverTimestamp(),
    date:       dateString,
    field:      field,
    oldValue:   oldValue,
    newValue:   newValue,
    changeType: meta.changeType || "field-edit",
    changeNote: meta.changeNote || "",
    oldState: meta.oldState || null,
    newState: meta.newState || null,
    pathCount: meta.pathCount || null
  });
}

// ==========================================
// FETCH AUDIT LOG (Admin only)
// ==========================================
import { query, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-firestore.js";

export async function fetchAuditLog(maxEntries = 200) {
  const hotelId = getCurrentHotelId();
  const logRef = collection(db, "hotels", hotelId, "auditLog");
  const q = query(logRef, orderBy("editedAt", "desc"), limit(maxEntries));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ==========================================
// FETCH DATE RANGE FOR REPORTS (Admin)
// ==========================================
import { where } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-firestore.js";

export async function fetchDateRange(startDate, endDate) {
  const hotelId = getCurrentHotelId();
  const eodRef = collection(db, "hotels", hotelId, "eod");
  const q = query(
    eodRef,
    where("__name__", ">=", startDate),
    where("__name__", "<=", endDate),
    orderBy("__name__", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ date: d.id, ...d.data() }));
}

// ==========================================
// EXPORT LEGACY LOCALSTORAGE DATA
// One-time migration helper
// ==========================================
export async function migrateFromLocalStorage() {
  const rawData = localStorage.getItem("antigravity_db");
  if (!rawData) return 0;

  const localDb = JSON.parse(rawData);
  const dates = Object.keys(localDb);
  if (dates.length === 0) return 0;

  const hotelId = getCurrentHotelId();
  let migrated = 0;

  for (const date of dates) {
    const dayRef = doc(db, "hotels", hotelId, "eod", date);
    const existingSnap = await getDoc(dayRef);
    
    if (!existingSnap.exists()) {
      const merged = mergeDaySchema(localDb[date], date);
      merged.lastModifiedBy = "migration";
      merged.lastModifiedAt = serverTimestamp();
      await setDoc(dayRef, merged);
      migrated++;
    }
  }

  return migrated;
}
