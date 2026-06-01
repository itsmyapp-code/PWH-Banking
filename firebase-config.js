// ==========================================
// FIREBASE CONFIGURATION
// PWH EOD Banking Engine — eod-banking project
// ==========================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-app.js";
import { getFirestore, enableIndexedDbPersistence } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.8.1/firebase-auth.js";

const firebaseConfig = window.__PWH_FIREBASE_CONFIG__;
if (!firebaseConfig || !firebaseConfig.apiKey || !firebaseConfig.projectId) {
  throw new Error("Missing Firebase runtime config. Create firebase-runtime-config.js from firebase-runtime-config.example.js.");
}

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firestore
const db = getFirestore(app);

// Enable offline persistence so the app queues writes when network is down
// and syncs automatically when it comes back
enableIndexedDbPersistence(db).catch(err => {
  if (err.code === "failed-precondition") {
    console.warn("Firestore offline persistence: multiple tabs open, persistence only enabled in first tab.");
  } else if (err.code === "unimplemented") {
    console.warn("Firestore offline persistence: browser doesn't support it.");
  }
});

// Initialize Auth
const auth = getAuth(app);

export { db, auth };
