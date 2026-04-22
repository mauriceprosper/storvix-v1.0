// ============================================================
//  STORVIX — Shared Utilities  (js/utils.js)
//  Imported by every page script.
//  No Firebase imports here — pure JS helpers only.
// ============================================================

// ── Currency formatter ────────────────────────────────────────
export function fmt(amount) {
  const n = Number(amount) || 0;
  return "₦" + n.toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

// ── Paystack fee calculator ───────────────────────────────────
// Storvix absorbs Paystack's 1.5% + ₦100 from seller payout.
// Storvix adds ₦100 flat to buyer total (labelled "VAT + Paystack").
export function calculateFee(subtotal) {
  if (subtotal < 2500) return 0;
  return 100; // Storvix flat fee added to buyer total
}

export function calculateTotal(subtotal, deliveryFee = 0) {
  const fee   = calculateFee(subtotal + deliveryFee);
  const total = subtotal + deliveryFee + fee;
  return { subtotal, deliveryFee, fee, total };
}

// ── Toast notification ────────────────────────────────────────
let _toastTimer = null;
export function toast(message, type = "default", duration = 3000) {
  let el = document.getElementById("storvix-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "storvix-toast";
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.className   = type === "default" ? "show" : `show ${type}`;

  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.className = el.className.replace("show", "").trim(); }, duration);
}

// ── Slug generator ────────────────────────────────────────────
export function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// ── Store URL ─────────────────────────────────────────────────
export function storeUrl(slug) {
  return `https://${slug}.storvix.ng`;
}

// ── Time ago ──────────────────────────────────────────────────
export function timeAgo(date) {
  if (!date) return "";
  const d    = date instanceof Date ? date : date.toDate?.() || new Date(date);
  const diff = Math.floor((Date.now() - d) / 1000);
  if (diff < 60)    return "just now";
  if (diff < 3600)  return Math.floor(diff / 60) + "m ago";
  if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
  return Math.floor(diff / 86400) + "d ago";
}

// ── Format date ───────────────────────────────────────────────
export function fmtDate(date, opts = {}) {
  if (!date) return "—";
  const d = date instanceof Date ? date : date.toDate?.() || new Date(date);
  return d.toLocaleDateString("en-NG", {
    day: "numeric", month: "short", year: "numeric", ...opts
  });
}

// ── Order number generator (client-side) ──────────────────────
export function generateOrderNumber() {
  return "STX-" + Date.now().toString(36).toUpperCase().slice(-6);
}

// ── Short random ref ──────────────────────────────────────────
export function shortRef(len = 6) {
  return Math.random().toString(36).substring(2, 2 + len).toUpperCase();
}

// ── Debounce ──────────────────────────────────────────────────
export function debounce(fn, delay = 400) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

// ── URL param reader ──────────────────────────────────────────
export function getParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

// ── Set loading state on a button ─────────────────────────────
export function btnLoading(btn, isLoading, defaultText = null) {
  if (isLoading) {
    btn.dataset.original = btn.textContent;
    btn.textContent      = "Please wait…";
    btn.disabled         = true;
    btn.classList.add("btn-loading");
  } else {
    btn.textContent = defaultText || btn.dataset.original || "Submit";
    btn.disabled    = false;
    btn.classList.remove("btn-loading");
  }
}

// ── Copy to clipboard ─────────────────────────────────────────
export async function copyToClipboard(text, successMsg = "Copied!") {
  try {
    await navigator.clipboard.writeText(text);
    toast(successMsg, "success");
  } catch {
    // Fallback for older browsers
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast(successMsg, "success");
  }
}

// ── Phone normaliser (Nigerian) ───────────────────────────────
export function normalisePhone(phone) {
  let p = phone.replace(/\s+/g, "").replace(/[^\d+]/g, "");
  if (p.startsWith("0"))   p = "+234" + p.slice(1);
  if (p.startsWith("234")) p = "+" + p;
  return p;
}

// ── Nigerian banks list ───────────────────────────────────────
export const NIGERIAN_BANKS = [
  { name: "Access Bank",                code: "044" },
  { name: "Access Bank (Diamond)",       code: "063" },
  { name: "Citibank Nigeria",            code: "023" },
  { name: "EcoBank Nigeria",             code: "050" },
  { name: "Fidelity Bank",               code: "070" },
  { name: "First Bank of Nigeria",       code: "011" },
  { name: "First City Monument Bank",    code: "214" },
  { name: "Guaranty Trust Bank",         code: "058" },
  { name: "Heritage Bank",               code: "030" },
  { name: "Keystone Bank",               code: "082" },
  { name: "Kuda Bank",                   code: "90267" },
  { name: "Moniepoint Microfinance Bank",code: "50515" },
  { name: "OPay Digital Services",       code: "100004" },
  { name: "Palmpay",                     code: "100033" },
  { name: "Polaris Bank",                code: "076" },
  { name: "Providus Bank",               code: "101" },
  { name: "Stanbic IBTC Bank",           code: "221" },
  { name: "Standard Chartered Bank",     code: "068" },
  { name: "Sterling Bank",               code: "232" },
  { name: "Suntrust Bank",               code: "100" },
  { name: "Union Bank of Nigeria",       code: "032" },
  { name: "United Bank for Africa",      code: "033" },
  { name: "Unity Bank",                  code: "215" },
  { name: "VFD Microfinance Bank",       code: "566" },
  { name: "Wema Bank",                   code: "035" },
  { name: "Zenith Bank",                 code: "057" },
];

// ── Nigerian states list ──────────────────────────────────────
export const NIGERIAN_STATES = [
  "Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue",
  "Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","FCT",
  "Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi",
  "Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo",
  "Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara"
];

// ── Category emoji map ────────────────────────────────────────
export const CAT_EMOJI = {
  "Fashion":             "👗",
  "Bags & Accessories":  "👜",
  "Beauty":              "💄",
  "Home & Decor":        "🏡",
  "Electronics":         "💻",
  "Books & Media":       "📚",
  "Health & Wellness":   "🌿",
  "Gifts & Crafts":      "🎁",
  "Kids & Baby":         "🧸",
  "Sports":              "⚽",
  "Other":               "📦",
};

// ── Accent colour → derive dark + light variants ──────────────
export function deriveAccentVariants(hex) {
  // Parse hex
  const r = parseInt(hex.slice(1,3), 16);
  const g = parseInt(hex.slice(3,5), 16);
  const b = parseInt(hex.slice(5,7), 16);
  const darken  = (c) => Math.max(0, Math.floor(c * 0.8));
  const lighten = (c) => Math.min(255, Math.floor(c + (255 - c) * 0.88));
  const toHex   = (c) => c.toString(16).padStart(2, "0");
  return {
    accent:       hex,
    accentDark:  `#${toHex(darken(r))}${toHex(darken(g))}${toHex(darken(b))}`,
    accentLight: `#${toHex(lighten(r))}${toHex(lighten(g))}${toHex(lighten(b))}`,
  };
}

// ── Apply seller accent to storefront CSS vars ────────────────
export function applyAccent(hex) {
  if (!hex) return;
  const { accent, accentDark, accentLight } = deriveAccentVariants(hex);
  const root = document.documentElement;
  root.style.setProperty("--accent",       accent);
  root.style.setProperty("--accent-dark",  accentDark);
  root.style.setProperty("--accent-light", accentLight);
}

// ── Modal open/close helpers ──────────────────────────────────
export function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add("open");
  document.body.style.overflow = "hidden";
}
export function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove("open");
  document.body.style.overflow = "";
}

// Close modal when clicking overlay background
export function bindModalClose(modalId) {
  const el = document.getElementById(modalId);
  if (!el) return;
  el.addEventListener("click", (e) => {
    if (e.target === el) closeModal(modalId);
  });
}

// ── Image file preview reader ─────────────────────────────────
export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

// ── Status badge HTML ─────────────────────────────────────────
export function statusBadge(status) {
  const map = {
    pending:   ["status-pending",   "Pending"],
    confirmed: ["status-confirmed", "Confirmed"],
    shipped:   ["status-shipped",   "Shipped"],
    delivered: ["status-delivered", "Delivered"],
    cancelled: ["status-cancelled", "Cancelled"],
  };
  const [cls, label] = map[status] || ["status-pending", status];
  return `<span class="status ${cls}">${label}</span>`;
}

// ── Plan badge HTML ───────────────────────────────────────────
export function planBadgeHTML(plan) {
  const map = {
    lite:  ["badge-lite",  "Lite"],
    basic: ["badge-basic", "Basic"],
    plus:  ["badge-plus",  "Plus"],
    pro:   ["badge-pro",   "Pro"],
  };
  const [cls, label] = map[plan] || ["badge-gray", plan];
  return `<span class="badge ${cls}">${label}</span>`;
}

// ── Validate Nigerian phone ───────────────────────────────────
export function isValidPhone(phone) {
  const cleaned = phone.replace(/\D/g, "");
  return cleaned.length === 11 || cleaned.length === 13;
}

// ── Validate email ────────────────────────────────────────────
export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ── Empty state HTML ──────────────────────────────────────────
export function emptyState(icon, title, text, btnLabel = "", btnAction = "") {
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon}</div>
      <h4>${title}</h4>
      <p>${text}</p>
      ${btnLabel ? `<button class="btn btn-primary" onclick="${btnAction}">${btnLabel}</button>` : ""}
    </div>`;
}