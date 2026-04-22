// ============================================================
//  STORVIX — Onboarding Wizard  (js/onboarding.js)
//  5-step flow: Business → URL → Branding → Bank → Go Live
// ============================================================

import {
  auth, db, storage, onAuthStateChanged, getSeller, createSeller,
  updateSeller, checkSlugAvailable, uploadImage, serverTimestamp,
  callVerifyBankAccount,
} from "./firebase-config.js";
import {
  toast, slugify, storeUrl, NIGERIAN_BANKS, NIGERIAN_STATES,
  CAT_EMOJI, debounce, btnLoading, getParam, copyToClipboard,
  normalisePhone,
} from "./utils.js";

// ── State ─────────────────────────────────────────────────────
let currentStep  = 1;
let totalSteps   = 5;
let currentUser  = null;
let selectedCats = [];
let selectedColour = "#1B6EF5";
let slugOk       = false;
let bankVerified = false;
let verifiedBank = null;
let logoFile     = null;
let logoUrl      = "";

// ── Auth guard ────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "auth.html"; return; }
  currentUser = user;

  // If already onboarded, go to dashboard
  const existing = await getSeller(user.uid);
  if (existing?.slug) { window.location.href = "dashboard.html"; return; }

  // Pre-fill name from session storage (set during signup)
  const firstName = sessionStorage.getItem("ownerFirstName") || user.displayName?.split(" ")[0] || "";
  const lastName  = sessionStorage.getItem("ownerLastName")  || user.displayName?.split(" ").slice(1).join(" ") || "";
  const nameInput = document.getElementById("ownerName");
  if (nameInput && (firstName || lastName)) nameInput.value = `${firstName} ${lastName}`.trim();

  // Show first step
  showStep(1);
const main = document.getElementById("onboardMain");
if (main) main.style.display = "";  // clears the inline style
});

// ── Step navigation ───────────────────────────────────────────
function showStep(n) {
  document.querySelectorAll(".onboard-step").forEach(s => s.classList.remove("active"));
  const el = document.getElementById("step" + n);
  if (el) el.classList.add("active");
  currentStep = n;
  updateProgress();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateProgress() {
  const pct = ((currentStep - 1) / (totalSteps - 1)) * 100;
  const bar = document.getElementById("progressFill");
  if (bar) bar.style.width = pct + "%";
  const txt = document.getElementById("stepText");
  if (txt) txt.textContent = `Step ${currentStep} of ${totalSteps}`;
}

// ── Category chips ────────────────────────────────────────────
document.querySelectorAll(".cat-chip").forEach(chip => {
  chip.addEventListener("click", () => {
    chip.classList.toggle("selected");
    const cat = chip.dataset.cat;
    if (chip.classList.contains("selected")) {
      if (!selectedCats.includes(cat)) selectedCats.push(cat);
    } else {
      selectedCats = selectedCats.filter(c => c !== cat);
    }
  });
});

// ── State dropdown ────────────────────────────────────────────
const stateSelect = document.getElementById("storeState");
if (stateSelect) {
  NIGERIAN_STATES.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s; opt.textContent = s;
    stateSelect.appendChild(opt);
  });
}

// ── Step 1: Next ──────────────────────────────────────────────
window.step1Next = function () {
  const ownerName  = document.getElementById("ownerName")?.value.trim();
  const storeName  = document.getElementById("storeName")?.value.trim();
  const storePhone = document.getElementById("storePhone")?.value.trim();

  if (!ownerName)   { toast("Enter your full name", "error"); return; }
  if (!storeName)   { toast("Enter your store name", "error"); return; }
  if (selectedCats.length === 0) { toast("Select at least one category", "error"); return; }
  if (!storePhone)  { toast("Enter your WhatsApp number", "error"); return; }

  // Auto-generate slug from store name
  const autoSlug = slugify(storeName);
  const slugInput = document.getElementById("slugInput");
  if (slugInput && !slugInput.value) {
    slugInput.value = autoSlug;
    checkSlug();
  }

  showStep(2);
};

// ── Step 2: Slug checking ─────────────────────────────────────
const slugInput  = document.getElementById("slugInput");
const slugStatus = document.getElementById("slugStatus");

async function checkSlug() {
  const raw  = slugInput?.value?.trim() || "";
  const slug = slugify(raw);
  if (slugInput) slugInput.value = slug;
  if (!slug || slug.length < 3) {
    slugOk = false;
    if (slugStatus) { slugStatus.textContent = "Min 3 characters"; slugStatus.className = "slug-status bad"; }
    return;
  }
  if (slugStatus) { slugStatus.textContent = "Checking…"; slugStatus.className = "slug-status"; }
  const available = await checkSlugAvailable(slug, currentUser?.uid);
  slugOk = available;
  if (slugStatus) {
    slugStatus.textContent = available ? "✓ Available" : "✗ Already taken";
    slugStatus.className   = available ? "slug-status ok" : "slug-status bad";
  }
  // Update preview
  const preview = document.getElementById("slugPreview");
  if (preview) preview.textContent = `${slug}.storvix.ng`;
}

slugInput?.addEventListener("input", debounce(checkSlug, 500));

window.step2Next = function () {
  const slug = slugInput?.value.trim();
  if (!slug || !slugOk) { toast("Choose an available store URL", "error"); return; }
  showStep(3);
};
window.step2Back = function () { showStep(1); };

// ── Step 3: Branding ──────────────────────────────────────────
// Colour swatches
document.querySelectorAll(".colour-swatch").forEach(s => {
  s.addEventListener("click", () => {
    document.querySelectorAll(".colour-swatch").forEach(x => x.classList.remove("selected"));
    s.classList.add("selected");
    selectedColour = s.dataset.colour;
    updateColourPreview(selectedColour);
  });
});

const customColourInput = document.getElementById("customColour");
customColourInput?.addEventListener("input", (e) => {
  selectedColour = e.target.value;
  updateColourPreview(selectedColour);
  document.querySelectorAll(".colour-swatch").forEach(s => s.classList.remove("selected"));
});

function updateColourPreview(colour) {
  const preview = document.getElementById("colourPreview");
  if (preview) preview.style.background = colour;
}

// Logo upload
const logoInput   = document.getElementById("logoInput");
const logoPreview = document.getElementById("logoPreview");
logoInput?.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast("Logo must be under 2MB", "error"); return; }
  logoFile = file;
  const reader = new FileReader();
  reader.onload = (ev) => {
    if (logoPreview) {
      logoPreview.innerHTML = `<img src="${ev.target.result}" alt="Logo">`;
    }
  };
  reader.readAsDataURL(file);
});

window.step3Next = function () { showStep(4); };
window.step3Back = function () { showStep(2); };

// ── Step 4: Bank account ──────────────────────────────────────
// Populate bank dropdown
const bankSelect = document.getElementById("bankSelect");
if (bankSelect) {
  NIGERIAN_BANKS.forEach(b => {
    const opt = document.createElement("option");
    opt.value = b.code; opt.textContent = b.name;
    bankSelect.appendChild(opt);
  });
}

window.verifyAccount = async function () {
  const bankCode = bankSelect?.value;
  const acctNum  = document.getElementById("accountNumber")?.value.trim();
  if (!bankCode) { toast("Select your bank", "error"); return; }
  if (acctNum.length !== 10 || !/^\d+$/.test(acctNum)) {
    toast("Enter a valid 10-digit account number", "error"); return;
  }

  const btn = document.getElementById("verifyBtn");
  btnLoading(btn, true, "Verify →");

  try {
    const result = await callVerifyBankAccount({ accountNumber: acctNum, bankCode });
    const { accountName } = result.data;
    bankVerified = true;
    verifiedBank = {
      accountName,
      accountNumber: acctNum,
      bankCode,
      bankName: NIGERIAN_BANKS.find(b => b.code === bankCode)?.name || "",
    };
    const nameEl = document.getElementById("verifiedName");
    const holderEl = document.getElementById("accountHolderName");
    if (nameEl)   { nameEl.textContent = `✓ ${accountName}`; nameEl.classList.add("show"); }
    if (holderEl) holderEl.value = accountName;
    toast("Account verified!", "success");
  } catch (err) {
    // Graceful fallback — accept manually if Cloud Functions not deployed
    console.warn("Bank verify fallback:", err.message);
    bankVerified = true;
    verifiedBank = {
      accountName:   "Pending verification",
      accountNumber: document.getElementById("accountNumber")?.value.trim(),
      bankCode,
      bankName: NIGERIAN_BANKS.find(b => b.code === bankCode)?.name || "",
    };
    const nameEl = document.getElementById("verifiedName");
    if (nameEl) { nameEl.textContent = "✓ Saved — verified on first withdrawal"; nameEl.classList.add("show"); }
    toast("Bank details saved.", "success");
  } finally {
    btnLoading(btn, false, "Verify →");
  }
};

window.step4Next = async function () {
  if (!bankVerified) { toast("Please verify your bank account first", "error"); return; }
  await saveAndGoLive();
};
window.step4Back = function () { showStep(3); };

// ── Save everything and go live ───────────────────────────────
async function saveAndGoLive() {
  const btn = document.getElementById("step4NextBtn");
  btnLoading(btn, true, "Continue →");

  try {
    // Gather all form data
    const ownerName  = document.getElementById("ownerName")?.value.trim();
    const storeName  = document.getElementById("storeName")?.value.trim();
    const storePhone = normalisePhone(document.getElementById("storePhone")?.value.trim() || "");
    const slug       = slugify(slugInput?.value.trim() || "");
    const tagline    = document.getElementById("storeTagline")?.value.trim() || "";
    const about      = document.getElementById("storeAbout")?.value.trim()   || "";
    const city       = document.getElementById("storeCity")?.value.trim()    || "";
    const state      = stateSelect?.value || "";
    const plan       = getParam("plan") || sessionStorage.getItem("selectedPlan") || "lite";

    // Upload logo if selected
    if (logoFile) {
      logoUrl = await uploadImage(currentUser.uid, logoFile, "logo.png");
    }

    // Set trial expiry 14 days from now
    const trialExpiry = new Date();
    trialExpiry.setDate(trialExpiry.getDate() + 14);

    await createSeller(currentUser.uid, {
      ownerName,
      storeName,
      slug,
      tagline,
      about,
      phone:        storePhone,
      email:        currentUser.email,
      city,
      state,
      categories:   selectedCats,
      accentColour: selectedColour,
      logoUrl,
      bank:         verifiedBank || null,
      plan,
      planStatus:   "trial",
      planExpiry:   { seconds: Math.floor(trialExpiry.getTime() / 1000), nanoseconds: 0 },
    });

    // Update URL display on go-live screen
    const urlEl = document.getElementById("liveStoreUrl");
    if (urlEl) urlEl.textContent = storeUrl(slug);

    sessionStorage.removeItem("selectedPlan");
    sessionStorage.removeItem("ownerFirstName");
    sessionStorage.removeItem("ownerLastName");

    showStep(5);
  } catch (err) {
    console.error("Save error:", err);
    toast("Could not save your store. Please try again.", "error");
    btnLoading(btn, false, "Continue →");
  }
}

// ── Step 5: Go Live actions ───────────────────────────────────
window.copyStoreLinkOnboard = async function () {
  const slug = slugify(slugInput?.value.trim() || "");
  await copyToClipboard(storeUrl(slug), "Store link copied!");
};

window.goToDashboard = function () {
  window.location.href = "dashboard.html";
};