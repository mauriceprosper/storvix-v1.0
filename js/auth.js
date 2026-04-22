// ============================================================
//  STORVIX — Auth Page Logic  (js/auth.js)
//  Handles: email signup/login, Google OAuth, password reset
// ============================================================

import {
  auth, db, onAuthStateChanged, logIn, signUp, googleSignIn,
  resetPassword, logOut, getSeller, doc, setDoc, serverTimestamp,
} from "./firebase-config.js";
import { toast, btnLoading, getParam } from "./utils.js";

import { updateProfile } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
// then in signup:
await updateProfile(cred.user, { displayName: name });

// ── Tab switching ─────────────────────────────────────────────
const tabs       = document.querySelectorAll(".auth-tab");
const loginPanel = document.getElementById("loginPanel");
const signupPanel= document.getElementById("signupPanel");

function showTab(tab) {
  tabs.forEach(t => t.classList.toggle("active", t.dataset.tab === tab));
  loginPanel .classList.toggle("active", tab === "login");
  signupPanel.classList.toggle("active", tab === "signup");
}

tabs.forEach(t => t.addEventListener("click", () => showTab(t.dataset.tab)));

// Honour ?tab= param from URL (from landing page plan CTAs)
const urlTab = getParam("tab");
if (urlTab === "signup") showTab("signup");

// ── Auth state redirect ───────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) return;
  // User is already logged in — redirect appropriately
  try {
    const seller = await getSeller(user.uid);
    if (!seller) {
      // Signed up but not onboarded yet
      const plan = sessionStorage.getItem("selectedPlan") || getParam("plan") || "lite";
      window.location.href = `onboarding.html?plan=${plan}`;
    } else {
      window.location.href = "dashboard.html";
    }
  } catch {
    window.location.href = "dashboard.html";
  }
});

// ── Google sign-in ────────────────────────────────────────────
document.querySelectorAll(".btn-google").forEach(btn => {
  btn.addEventListener("click", async () => {
    btnLoading(btn, true);
    try {
      await googleSignIn();
      // onAuthStateChanged handles redirect
    } catch (err) {
      toast(friendlyError(err.code), "error");
      btnLoading(btn, false);
    }
  });
});

// ── Login form ────────────────────────────────────────────────
const loginForm = document.getElementById("loginForm");
loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email    = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const btn      = loginForm.querySelector(".btn-primary");

  if (!email || !password) { toast("Enter your email and password", "error"); return; }
  btnLoading(btn, true, "Log In");

  try {
    await logIn(email, password);
    // onAuthStateChanged handles redirect
  } catch (err) {
    toast(friendlyError(err.code), "error");
    btnLoading(btn, false, "Log In");
  }
});

// ── Signup form ───────────────────────────────────────────────
const signupForm = document.getElementById("signupForm");
signupForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name     = document.getElementById("signupName").value.trim();
  const email    = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;
  const btn      = signupForm.querySelector(".btn-primary");

  if (!name)     { toast("Enter your name", "error"); return; }
  if (!email)    { toast("Enter your email", "error"); return; }
  if (password.length < 6) { toast("Password must be at least 6 characters", "error"); return; }

  btnLoading(btn, true, "Create Account");
  try {
    const cred = await signUp(email, password);

    // Store the owner's name in Auth profile display name
    // (Firestore seller doc created in onboarding)
    await cred.user.updateProfile?.({ displayName: name });

    // Store plan preference for onboarding to pick up
    const plan = getParam("plan") || "lite";
    sessionStorage.setItem("selectedPlan",   plan);
    sessionStorage.setItem("ownerFirstName", name.split(" ")[0]);
    sessionStorage.setItem("ownerLastName",  name.split(" ").slice(1).join(" "));

    // onAuthStateChanged handles redirect → onboarding
  } catch (err) {
    toast(friendlyError(err.code), "error");
    btnLoading(btn, false, "Create Account");
  }
});

// ── Forgot password ───────────────────────────────────────────
document.getElementById("forgotBtn")?.addEventListener("click", async () => {
  const email = document.getElementById("loginEmail").value.trim();
  if (!email) { toast("Enter your email above first", "error"); return; }
  try {
    await resetPassword(email);
    toast("Reset link sent! Check your email.", "success");
  } catch (err) {
    toast(friendlyError(err.code), "error");
  }
});

// ── Friendly Firebase error messages ─────────────────────────
function friendlyError(code) {
  const map = {
    "auth/user-not-found":         "No account found with this email.",
    "auth/wrong-password":         "Incorrect password. Try again.",
    "auth/email-already-in-use":   "An account already exists with this email.",
    "auth/invalid-email":          "Please enter a valid email address.",
    "auth/weak-password":          "Password is too weak. Use at least 6 characters.",
    "auth/too-many-requests":      "Too many attempts. Please try again later.",
    "auth/network-request-failed": "Network error. Check your connection.",
    "auth/popup-closed-by-user":   "Google sign-in was cancelled.",
    "auth/invalid-credential":     "Incorrect email or password.",
  };
  return map[code] || "Something went wrong. Please try again.";
}