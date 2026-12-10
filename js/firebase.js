import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import { getAuth, GoogleAuthProvider } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

// Configuración web del proyecto constancias-2990a.
export const firebaseConfig = {
  apiKey: "AIzaSyAlyUpanc__kQWLVkCIZE6bJGXgjTMPFLGA",
  authDomain: "constancias-2990a.firebaseapp.com",
  projectId: "constancias-2990a",
  storageBucket: "constancias-2990a.firebasestorage.app",
  messagingSenderId: "565929964122",
  appId: "1:565929964122:web:121333803acc170c58c9e63"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });
