// ============================================================
//  STORVIX — Subscription Plans  (js/plans.js)
//  Single source of truth for all plan rules.
//  Import canAccess() wherever gating is needed.
// ============================================================

export const PLAN_ORDER = ["lite", "basic", "plus", "pro"];

export const PLANS = {
  lite: {
    name:       "Lite",
    price:      2100,
    annualPrice: 21000,
    colour:     "#6B7280",
    maxProducts: 25,
    staffAccounts: 0,
    features: {
      analytics:        false,
      analytics90d:     false,
      removeBranding:   false,
      seo:              false,
      coupons:          false,
      paymentLinks:     false,
      invoices:         false,
      testimonials:     false,
      cartTracking:     false,
      abandonedCart:    false,
      globalPayments:   false,
      csvExport:        false,
      salesReports:     false,
      dedicatedSupport: false,
      customDomain:     false,
    },
    payoutSpeed: "24hr",
    trialDays:   14,
  },
  basic: {
    name:       "Basic",
    price:      4850,
    annualPrice: 48500,
    colour:     "#1B6EF5",
    maxProducts: 100,
    staffAccounts: 0,
    features: {
      analytics:        true,
      analytics90d:     false,
      removeBranding:   true,
      seo:              true,
      coupons:          true,
      paymentLinks:     true,
      invoices:         true,
      testimonials:     true,
      cartTracking:     false,
      abandonedCart:    false,
      globalPayments:   false,
      csvExport:        false,
      salesReports:     false,
      dedicatedSupport: false,
      customDomain:     false,
    },
    payoutSpeed: "priority",
    trialDays:   14,
  },
  plus: {
    name:       "Storvix Plus",
    price:      9800,
    annualPrice: 98000,
    colour:     "#7C3AED",
    maxProducts: 1000,
    staffAccounts: 2,
    features: {
      analytics:        true,
      analytics90d:     true,
      removeBranding:   true,
      seo:              true,
      coupons:          true,
      paymentLinks:     true,
      invoices:         true,
      testimonials:     true,
      cartTracking:     true,
      abandonedCart:    true,
      globalPayments:   true,
      csvExport:        false,
      salesReports:     false,
      dedicatedSupport: false,
      customDomain:     true, // coming soon
    },
    payoutSpeed: "same-day",
    trialDays:   14,
  },
  pro: {
    name:       "Storvix Pro",
    price:      15600,
    annualPrice: 156000,
    colour:     "#C07800",
    maxProducts: Infinity,
    staffAccounts: 5,
    features: {
      analytics:        true,
      analytics90d:     true,
      removeBranding:   true,
      seo:              true,
      coupons:          true,
      paymentLinks:     true,
      invoices:         true,
      testimonials:     true,
      cartTracking:     true,
      abandonedCart:    true,
      globalPayments:   true,
      csvExport:        true,
      salesReports:     true,
      dedicatedSupport: true,
      customDomain:     true,
    },
    payoutSpeed: "instant",
    trialDays:   14,
  },
};

// ── canAccess(seller, feature) ────────────────────────────────
// Returns true if the seller's current plan includes the feature.
export function canAccess(seller, feature) {
  const plan = seller?.plan || "lite";
  return PLANS[plan]?.features[feature] ?? false;
}

// ── isAtProductLimit(seller, currentCount) ───────────────────
export function isAtProductLimit(seller, currentCount) {
  const plan  = seller?.plan || "lite";
  const limit = PLANS[plan]?.maxProducts ?? 25;
  return currentCount >= limit;
}

// ── getProductLimit(seller) ───────────────────────────────────
export function getProductLimit(seller) {
  const plan = seller?.plan || "lite";
  return PLANS[plan]?.maxProducts ?? 25;
}

// ── getPlanRank(plan) ─────────────────────────────────────────
export function getPlanRank(plan) {
  return PLAN_ORDER.indexOf(plan || "lite");
}

// ── isPlanAtLeast(seller, minPlan) ────────────────────────────
export function isPlanAtLeast(seller, minPlan) {
  return getPlanRank(seller?.plan || "lite") >= getPlanRank(minPlan);
}

// ── getUpgradePrompt(feature) ─────────────────────────────────
export function getUpgradePrompt(feature) {
  const prompts = {
    analytics:
      { msg: "Analytics are available on Basic and above.", upgrade: "basic" },
    analytics90d:
      { msg: "90-day analytics are available on Storvix Plus.", upgrade: "plus" },
    removeBranding:
      { msg: "Remove Storvix branding by upgrading to Basic.", upgrade: "basic" },
    seo:
      { msg: "SEO tools are available on Basic and above.", upgrade: "basic" },
    coupons:
      { msg: "Coupon codes are available on Basic and above.", upgrade: "basic" },
    paymentLinks:
      { msg: "Payment links & invoices are available on Basic and above.", upgrade: "basic" },
    invoices:
      { msg: "Invoices are available on Basic and above.", upgrade: "basic" },
    testimonials:
      { msg: "Customer testimonials are available on Basic and above.", upgrade: "basic" },
    cartTracking:
      { msg: "Cart tracking is a Storvix Plus feature.", upgrade: "plus" },
    abandonedCart:
      { msg: "Abandoned cart recovery is a Storvix Plus feature.", upgrade: "plus" },
    globalPayments:
      { msg: "Global payments (USD, GBP+) are available on Storvix Plus.", upgrade: "plus" },
    csvExport:
      { msg: "Customer CSV export is a Storvix Pro feature.", upgrade: "pro" },
    salesReports:
      { msg: "Sales report downloads are a Storvix Pro feature.", upgrade: "pro" },
    dedicatedSupport:
      { msg: "Dedicated WhatsApp support is a Storvix Pro feature.", upgrade: "pro" },
    customDomain:
      { msg: "Custom domains are coming soon. Available on Plus and Pro.", upgrade: "plus" },
    productLimit:
      { msg: "You've reached your product limit. Upgrade to add more.", upgrade: "basic" },
  };
  return prompts[feature] || { msg: "Upgrade to access this feature.", upgrade: "basic" };
}

// ── showUpgradeBanner(container, feature) ─────────────────────
// Renders an upgrade prompt inside a given container element.
export function showUpgradeBanner(containerEl, feature) {
  if (!containerEl) return;
  const { msg, upgrade } = getUpgradePrompt(feature);
  const plan = PLANS[upgrade];
  containerEl.innerHTML = `
    <div class="upgrade-banner">
      <div class="upgrade-text">
        <h4>🔒 ${plan?.name || "Higher"} Plan Required</h4>
        <p>${msg}</p>
      </div>
      <a href="dashboard.html#billing" class="btn btn-primary btn-sm">
        Upgrade →
      </a>
    </div>`;
}

// ── isStorefrontActive(seller) ────────────────────────────────
// Returns true if the store should be visible to buyers.
// Dashboard always works; storefront goes offline after grace.
export function isStorefrontActive(seller) {
  if (!seller) return false;
  const status = seller.planStatus;
  if (status === "expired" || status === "suspended") return false;
  return true;
}

// ── isInGrace(seller) ─────────────────────────────────────────
export function isInGrace(seller) {
  return seller?.planStatus === "grace";
}

// ── daysUntilExpiry(seller) ───────────────────────────────────
export function daysUntilExpiry(seller) {
  if (!seller?.planExpiry) return null;
  const expiry = seller.planExpiry.toDate?.() || new Date(seller.planExpiry);
  const diff   = expiry - new Date();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

// ── planDisplayName(plan) ─────────────────────────────────────
export function planDisplayName(plan) {
  return PLANS[plan]?.name || "Lite";
}