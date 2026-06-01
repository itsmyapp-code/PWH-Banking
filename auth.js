// ==========================================
// AUTHENTICATION MODULE
// Firebase Auth — email/password
// Roles: 'manager' | 'admin' (set via custom claims)
// ==========================================

import { auth } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/11.8.1/firebase-auth.js";

// ==========================================
// CURRENT SESSION STATE
// ==========================================
let currentUser    = null;
let currentRole    = null;
let currentHotelId = null;

export function getCurrentUser()    { return currentUser;    }
export function getCurrentRole()    { return currentRole;    }
export function getCurrentHotelId() { return currentHotelId; }
export function isAdmin()           { return currentRole === "admin" || currentRole === "developer"; }
export function isManager()         { return currentRole === "manager" || currentRole === "admin" || currentRole === "developer"; }

// ==========================================
// SIGN IN
// ==========================================
export async function signIn(email, password) {
  const credential = await signInWithEmailAndPassword(auth, email, password);
  return credential.user;
}

// ==========================================
// SIGN OUT
// ==========================================
export async function signOutUser() {
  currentUser    = null;
  currentRole    = null;
  currentHotelId = null;
  await signOut(auth);
}

// ==========================================
// PASSWORD RESET EMAIL
// ==========================================
export async function sendPasswordReset(email) {
  await sendPasswordResetEmail(auth, email);
}

// ==========================================
// AUTH STATE OBSERVER
// Call this once on app init.
// onSignedIn(user, role, hotelId) — fired when user logs in
// onSignedOut() — fired when user logs out or token expires
// ==========================================
export function initAuthObserver(onSignedIn, onSignedOut) {
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      // Get custom claims (role + hotelId set via Firebase Admin SDK)
      const idTokenResult = await user.getIdTokenResult(true);
      
      currentUser = user;
      
      // Hardcoded fallback for the owner account to bypass token caching lag
      if (user.email === "martin@cozens.me.uk") {
        currentRole    = "developer";
        currentHotelId = "pwh";
      } else {
        currentRole    = idTokenResult.claims.role    || "manager"; // default to manager
        currentHotelId = idTokenResult.claims.hotelId || "pwh";     // default hotel
      }
      
      onSignedIn(user, currentRole, currentHotelId);
    } else {
      currentUser    = null;
      currentRole    = null;
      currentHotelId = null;
      onSignedOut();
    }
  });
}

// ==========================================
// INACTIVITY AUTO-LOCK
// Locks out after 5 minutes of inactivity
// ==========================================
let inactivityTimer = null;

export function resetInactivityTimer(lockCallback) {
  clearTimeout(inactivityTimer);
  inactivityTimer = setTimeout(() => {
    signOutUser().then(() => lockCallback());
  }, 5 * 60 * 1000);
}

export function clearInactivityTimer() {
  clearTimeout(inactivityTimer);
}
