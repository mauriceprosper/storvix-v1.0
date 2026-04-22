// ============================================================
//  STORVIX — Firebase Config & Shared Helpers (js/firebase-config.js)
//  Import from this file everywhere Firebase is needed.
// ============================================================

import { initializeApp }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signInWithPopup, GoogleAuthProvider,
  sendPasswordResetEmail, signOut,
}
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getFirestore, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  collection, collectionGroup, query, where, orderBy, limit, onSnapshot,
  serverTimestamp, increment, Timestamp, startAfter, endBefore, limitToLast,
}
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import {
  getStorage, ref as storageRef, uploadBytes, getDownloadURL, deleteObject,
}
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js";
import {
  getFunctions, httpsCallable,
}
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js";

// ── Config ───────────────────────────────────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyBFAI1Ga5SMJ9_fFPaWW-9HNFvwyhE8JSg",
  authDomain:        "storvix-95bc8.firebaseapp.com",
  projectId:         "storvix-95bc8",
  storageBucket:     "storvix-95bc8.firebasestorage.app",
  messagingSenderId: "217953091611",
  appId:             "1:217953091611:web:4fbc78c16227600e9bb8be",
};

const app      = initializeApp(firebaseConfig);
const auth     = getAuth(app);
const db       = getFirestore(app);
const storage  = getStorage(app);
const gProvider = new GoogleAuthProvider();

// Cloud Functions (europe-west1 region)
const functions = getFunctions(app, "europe-west1");

// Export core Firebase primitives
export {
  app, auth, db, storage, functions,
  onAuthStateChanged, serverTimestamp, Timestamp,
  doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  collection, collectionGroup, query, where, orderBy, limit,
  onSnapshot, increment, startAfter, endBefore, limitToLast,
  storageRef, uploadBytes, getDownloadURL, deleteObject,
};

// ── Auth helpers ──────────────────────────────────────────────
export async function logIn(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}
export async function signUp(email, password) {
  return createUserWithEmailAndPassword(auth, email, password);
}
export async function googleSignIn() {
  return signInWithPopup(auth, gProvider);
}
export async function resetPassword(email) {
  return sendPasswordResetEmail(auth, email);
}
export async function logOut() {
  return signOut(auth);
}

// ── Seller CRUD ───────────────────────────────────────────────
export async function getSeller(uid) {
  const snap = await getDoc(doc(db, "sellers", uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

export async function createSeller(uid, data) {
  await setDoc(doc(db, "sellers", uid), {
    ownerId:     uid,
    plan:        data.plan || "lite",
    planStatus:  "trial",
    trialStart:  serverTimestamp(),
    wallet: { balance: 0, totalEarned: 0, totalWithdrawn: 0 },
    createdAt:   serverTimestamp(),
    updatedAt:   serverTimestamp(),
    ...data,
  });
}

export async function updateSeller(uid, data) {
  await updateDoc(doc(db, "sellers", uid), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

// ── Slug availability ─────────────────────────────────────────
export async function checkSlugAvailable(slug, currentUid = null) {
  const q    = query(collection(db, "sellers"), where("slug", "==", slug), limit(1));
  const snap = await getDocs(q);
  if (snap.empty) return true;
  if (currentUid && snap.docs[0].id === currentUid) return true; // own slug
  return false;
}

// ── Products ──────────────────────────────────────────────────
export async function getProducts(sellerId, includeInactive = false) {
  const constraints = [];
  if (!includeInactive) constraints.push(where("active", "!=", false));
  constraints.push(orderBy("createdAt", "desc"));
  const q    = query(collection(db, "sellers", sellerId, "products"), ...constraints);
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function addProduct(sellerId, data) {
  return addDoc(collection(db, "sellers", sellerId, "products"), {
    active:    true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...data,
  });
}

export async function updateProduct(sellerId, productId, data) {
  return updateDoc(doc(db, "sellers", sellerId, "products", productId), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteProduct(sellerId, productId) {
  return updateDoc(doc(db, "sellers", sellerId, "products", productId), { active: false });
}

// ── Orders ────────────────────────────────────────────────────
export function listenOrders(sellerId, callback, statusFilter = null) {
  const constraints = [orderBy("createdAt", "desc"), limit(200)];
  if (statusFilter) constraints.unshift(where("status", "==", statusFilter));
  const q = query(collection(db, "sellers", sellerId, "orders"), ...constraints);
  return onSnapshot(q, snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  });
}

export async function updateOrderStatus(sellerId, orderId, status, extra = {}) {
  return updateDoc(doc(db, "sellers", sellerId, "orders", orderId), {
    status,
    updatedAt: serverTimestamp(),
    ...extra,
  });
}

// ── Customers ─────────────────────────────────────────────────
export async function getCustomers(sellerId) {
  const q    = query(collection(db, "sellers", sellerId, "customers"), orderBy("lastOrderAt", "desc"));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ── Withdrawals ───────────────────────────────────────────────
export async function requestWithdrawal(sellerId, amount, bank) {
  const seller = await getSeller(sellerId);
  if (!seller) throw new Error("Seller not found");
  const balance = seller.wallet?.balance || 0;
  if (amount > balance) throw new Error(`Insufficient balance. Available: ₦${balance.toLocaleString()}`);
  if (amount < 5000)    throw new Error("Minimum withdrawal is ₦5,000");

  // Debit wallet immediately (provisional)
  await updateDoc(doc(db, "sellers", sellerId), {
    "wallet.balance":       increment(-amount),
    "wallet.totalWithdrawn": increment(amount),
  });

  // Write withdrawal request
  await addDoc(collection(db, "withdrawals"), {
    sellerId,
    amount,
    bank,
    status:      "pending",
    requestedAt: serverTimestamp(),
  });

  // Log transaction
  await addDoc(collection(db, "sellers", sellerId, "transactions"), {
    type:        "debit",
    amount,
    description: `Withdrawal request — ${bank.bankName || "Bank"}`,
    createdAt:   serverTimestamp(),
  });
}

// ── Discounts ─────────────────────────────────────────────────
export async function getDiscounts(sellerId) {
  const q    = query(collection(db, "sellers", sellerId, "discounts"), orderBy("createdAt", "desc"));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ── Payment Links ─────────────────────────────────────────────
export async function getPaymentLinks(sellerId) {
  const q    = query(collection(db, "sellers", sellerId, "paymentLinks"), orderBy("createdAt", "desc"));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ── Transactions ──────────────────────────────────────────────
export async function getTransactions(sellerId, lim = 50) {
  const q    = query(collection(db, "sellers", sellerId, "transactions"), orderBy("createdAt", "desc"), limit(lim));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ── Upload image to Firebase Storage ─────────────────────────
export async function uploadImage(sellerId, file, path) {
  const ref  = storageRef(storage, `sellers/${sellerId}/${path}`);
  const snap = await uploadBytes(ref, file);
  return getDownloadURL(snap.ref);
}

// ── Cloud Function callers ────────────────────────────────────
export const callGetDeliveryRates   = (data) => httpsCallable(functions, "getDeliveryRates")(data);
export const callVerifyBankAccount  = (data) => httpsCallable(functions, "verifyBankAccount")(data);
export const callProcessPayout      = (data) => httpsCallable(functions, "processPayout")(data);
export const callCreatePaymentLink  = (data) => httpsCallable(functions, "createPaymentLink")(data);
export const callGenerateInvoice    = (data) => httpsCallable(functions, "generateInvoice")(data);
export const callSendNotification   = (data) => httpsCallable(functions, "sendNotification")(data);