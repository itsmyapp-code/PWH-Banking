// ==========================================
// HOTEL CONFIGURATION & OUTLET VISIBILITY
// Loads per-hotel config from Firestore.
// Outlet visibility is toggled per hotel by Admin.
// ==========================================

import { db } from "./firebase-config.js";
import { doc, getDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-firestore.js";

// ==========================================
// MASTER OUTLET DEFINITIONS
// ALL possible outlets across all hotels.
// Visibility is controlled by hotel config.
// ==========================================
export const ALL_OUTLETS = [
  { id: "receptionBar",  name: "Reception Bar",          group: "Bars & Outlets",  hasTillRead: true  },
  { id: "mainBar",       name: "Main Bar (ID One)",       group: "Bars & Outlets",  hasTillRead: true  },
  { id: "pizzaBar3",     name: "Pizza Bar (Register 3)",  group: "Bars & Outlets",  hasTillRead: true  },
  { id: "pizzaBar4",     name: "Pizza Bar (Register 4)",  group: "Bars & Outlets",  hasTillRead: true  },
  { id: "bar2am",        name: "Bar 2 (AM Session)",      group: "Bars & Outlets",  hasTillRead: true  },
  { id: "bar2pm",        name: "Bar 2 (PM Session)",      group: "Bars & Outlets",  hasTillRead: true  },
  { id: "saloon2Night",  name: "Saloon 2 Night",          group: "Bars & Outlets",  hasTillRead: true  },
  { id: "garden",        name: "Garden",                   group: "Gardens",         hasTillRead: false },
  { id: "restLunch",     name: "Restaurant Lunch",         group: "Restaurant",      hasTillRead: true  },
  { id: "restDinner",    name: "Restaurant Dinner",        group: "Restaurant",      hasTillRead: true  },
  { id: "salon",         name: "Salon",                    group: "Salon",           hasTillRead: false }
];

// ==========================================
// ALL PAYMENT CHANNELS (for balancing matrix)
// ==========================================
export const ALL_CHANNELS = [
  { id: "cash",          name: "Cash",                   isCalculated: true  },
  { id: "card",          name: "Card (PDQ)",             isCalculated: true  },
  { id: "amex",          name: "Amex",                   isCalculated: true  },
  { id: "bacs",          name: "BACS",                   isCalculated: false },
  { id: "cheque",        name: "Cheque",                 isCalculated: false },
  { id: "secureTrading", name: "Secure Trading",         isCalculated: true  },
  { id: "byTable",       name: "ByTable Sales",          isCalculated: true  },
  { id: "roomCharges",   name: "Room Charges",           isCalculated: true  }
];

// ==========================================
// X/Z READ TENDER TYPES (per till)
// ==========================================
export const TILL_TENDERS = [
  { id: "cash",       name: "Cash"            },
  { id: "card",       name: "Card"            },
  { id: "amex",       name: "Amex"            },
  { id: "cashback",   name: "Cashback"        },
  { id: "vouchers",   name: "Vouchers"        },
  { id: "byTable",    name: "ByTable Sales"   },
  { id: "roomCharge", name: "Room Charge"     }
];

// ==========================================
// DEFAULT CONFIG (used when hotel first set up)
// ==========================================
const DEFAULT_CONFIG = {
  hotelName: "Porlock Weir Hotel",
  hotelId: "pwh",
  rooms: 18,
  outlets: {
    receptionBar:  true,
    mainBar:       true,
    pizzaBar3:     true,
    pizzaBar4:     true,
    bar2am:        true,
    bar2pm:        true,
    saloon2Night:  true,
    garden:        true,
    restLunch:     true,
    restDinner:    true,
    salon:         false   // No salon at Porlock Weir
  },
  pdqTerminals: [
    { id: "S41", name: "Reception Card", tillPoint: "receptionBar" },
    { id: "T41", name: "Secondary Reception Card (unused)", tillPoint: "receptionBar" },
    { id: "U41", name: "Secure Trading Card", tillPoint: "receptionBar" },
    { id: "V41", name: "Additional Reception Card (unused)", tillPoint: "receptionBar" }
  ],
  createdAt: new Date().toISOString()
};

// ==========================================
// CONFIG STATE (loaded at runtime)
// ==========================================
let hotelConfig = null;
let hotelId = "pwh"; // Default — overridden by auth token hotelId
let configUnsubscribe = null;

/**
 * Set the active hotel ID (called after auth resolves)
 */
export function setHotelId(id) {
  hotelId = id;
}

export function getHotelId() {
  return hotelId;
}

/**
 * Load hotel config from Firestore. Sets up real-time listener.
 * Falls back to DEFAULT_CONFIG if no config exists yet.
 */
export async function loadHotelConfig(onUpdate) {
  // Unsubscribe previous listener
  if (configUnsubscribe) configUnsubscribe();

  const configRef = doc(db, "hotels", hotelId, "config", "main");

  // Check if config exists; if not, create default
  const snap = await getDoc(configRef);
  if (!snap.exists()) {
    await setDoc(configRef, DEFAULT_CONFIG);
    hotelConfig = { ...DEFAULT_CONFIG };
  } else {
    hotelConfig = snap.data();
  }

  // Set up real-time listener for admin config changes
  configUnsubscribe = onSnapshot(configRef, (docSnap) => {
    if (docSnap.exists()) {
      hotelConfig = docSnap.data();
      if (onUpdate) onUpdate(hotelConfig);
    }
  });

  return hotelConfig;
}

/**
 * Returns only the currently active/visible outlets for this hotel.
 */
export function getActiveOutlets() {
  if (!hotelConfig) return ALL_OUTLETS; // fallback before config loads
  return ALL_OUTLETS.filter(o => hotelConfig.outlets[o.id] === true);
}

/**
 * Returns full hotel config object
 */
export function getConfig() {
  return hotelConfig || DEFAULT_CONFIG;
}

/**
 * Admin: toggle outlet visibility
 */
export async function setOutletVisible(outletId, visible) {
  hotelConfig.outlets[outletId] = visible;
  const configRef = doc(db, "hotels", hotelId, "config", "main");
  await setDoc(configRef, hotelConfig, { merge: true });
}

/**
 * Admin: update PDQ terminals list
 */
export async function setPdqTerminals(terminals) {
  hotelConfig.pdqTerminals = terminals;
  const configRef = doc(db, "hotels", hotelId, "config", "main");
  await setDoc(configRef, hotelConfig, { merge: true });
}
