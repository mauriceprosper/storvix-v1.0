// ============================================================
//  STORVIX — Admin Panel  (js/admin.js)
//  Access locked to: usestorvix@gmail.com + mauriceprosper1@gmail.com
//  Overview · Sellers · Orders · Withdrawals · Settings
// ============================================================

import {
  auth, db, onAuthStateChanged, logOut,
  collection, collectionGroup, query, where, orderBy,
  limit, getDocs, getDoc, doc, updateDoc, serverTimestamp,
  callProcessPayout,
} from "./firebase-config.js";
import { fmt, toast, fmtDate, planBadgeHTML, statusBadge, btnLoading, openModal, closeModal, emptyState } from "./utils.js";

// ── Admin emails ──────────────────────────────────────────────
const ADMIN_EMAILS = ["usestorvix@gmail.com", "mauriceprosper1@gmail.com"];

// ── State ─────────────────────────────────────────────────────
let allSellers  = [];
let allAdminOrders = [];
let allWithdrawals = [];
let gmvChart    = null;

// ── Auth guard ────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user || !ADMIN_EMAILS.includes(user.email)) {
    window.location.href = "auth.html"; return;
  }
  document.getElementById("adminEmail").textContent = user.email;
  document.getElementById("adminLoader")?.classList.add("hide");
  document.getElementById("adminContent")?.classList.remove("hidden");
  loadOverview();
});

// ── Tab navigation ────────────────────────────────────────────
window.showAdminTab = function (tab, el) {
  document.querySelectorAll(".admin-tab-content").forEach(t => t.classList.remove("active"));
  document.getElementById("adminTab-" + tab)?.classList.add("active");
  document.querySelectorAll(".admin-nav-item[data-tab]").forEach(n => n.classList.remove("active"));
  el.classList.add("active");
  document.getElementById("adminTopbarTitle").textContent = {
    overview: "Overview", sellers: "Sellers", orders: "All Orders",
    withdrawals: "Withdrawals", settings: "Settings",
  }[tab] || "";

  if (tab === "sellers")     loadSellers();
  if (tab === "orders")      loadAllOrders();
  if (tab === "withdrawals") loadWithdrawals();
};

// ── Overview ──────────────────────────────────────────────────
async function loadOverview() {
  // Load sellers
  const sellersSnap = await getDocs(collection(db, "sellers"));
  allSellers = sellersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  document.getElementById("statTotalSellers").textContent = allSellers.length;

  // Total GMV + pending withdrawals from all sellers
  let gmv       = 0;
  let pending   = 0;
  let pendingAmt= 0;
  let totalOrders = 0;
  const ordersByDay = {};

  // Load orders via collectionGroup
  try {
    const ordSnap = await getDocs(
      query(collectionGroup(db, "orders"), orderBy("createdAt", "desc"), limit(500))
    );
    allAdminOrders = ordSnap.docs.map(d => ({ id: d.id, sellerId: d.ref.parent.parent.id, ...d.data() }));
  } catch (err) {
    console.warn("collectionGroup failed, falling back to per-seller:", err.message);
    allAdminOrders = [];
    for (const s of allSellers.slice(0, 20)) {
      const snap = await getDocs(query(collection(db, "sellers", s.id, "orders"), orderBy("createdAt", "desc"), limit(50)));
      snap.docs.forEach(d => allAdminOrders.push({ id: d.id, sellerId: s.id, ...d.data() }));
    }
  }

  allAdminOrders.forEach(o => {
    if (o.status !== "cancelled") {
      gmv += o.total || 0;
      totalOrders++;
    }
    if (o.createdAt?.toDate) {
      const day = o.createdAt.toDate().toISOString().split("T")[0];
      ordersByDay[day] = (ordersByDay[day] || 0) + (o.total || 0);
    }
  });

  // Pending withdrawals
  const wSnap = await getDocs(query(collection(db, "withdrawals"), where("status","==","pending")));
  allWithdrawals = wSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  pending    = allWithdrawals.length;
  pendingAmt = allWithdrawals.reduce((s, w) => s + (w.amount || 0), 0);

  document.getElementById("statPlatformGMV").textContent   = fmt(gmv);
  document.getElementById("statTotalOrders").textContent   = totalOrders;
  document.getElementById("statPendingPayouts").textContent = pending;
  document.getElementById("statPendingAmt").textContent    = fmt(pendingAmt);

  buildGMVChart(ordersByDay);
  renderTopSellers();
  renderPendingPayoutsPreview();
}

function buildGMVChart(ordersByDay) {
  if (!window.Chart) { setTimeout(() => buildGMVChart(ordersByDay), 600); return; }
  const last30 = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = d.toISOString().split("T")[0];
    last30.push({ label: d.toLocaleDateString("en-NG",{month:"short",day:"numeric"}), value: ordersByDay[key] || 0 });
  }
  const ctx = document.getElementById("gmvChart")?.getContext("2d"); if (!ctx) return;
  if (gmvChart) gmvChart.destroy();
  gmvChart = new window.Chart(ctx, {
    type: "bar",
    data: {
      labels: last30.map(d => d.label),
      datasets: [{ data: last30.map(d => d.value), backgroundColor: "rgba(27,110,245,0.18)", borderColor: "#1B6EF5", borderWidth: 1.5, borderRadius: 3 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 10, font: { size: 10 } } }, y: { ticks: { callback: v => "₦" + (v/1000).toFixed(0) + "k", font: { size: 10 } } } } },
  });
}

function renderTopSellers() {
  const bySeller = {};
  allAdminOrders.forEach(o => {
    if (o.status === "cancelled") return;
    if (!bySeller[o.sellerId]) bySeller[o.sellerId] = { revenue: 0, orders: 0 };
    bySeller[o.sellerId].revenue += o.total || 0;
    bySeller[o.sellerId].orders++;
  });
  const top = allSellers
    .map(s => ({ ...s, revenue: bySeller[s.id]?.revenue || 0, orders: bySeller[s.id]?.orders || 0 }))
    .sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  const el = document.getElementById("topSellersList"); if (!el) return;
  el.innerHTML = top.map((s, i) => `
    <div class="top-seller-row" style="cursor:pointer" onclick="viewSellerDetail('${s.id}')">
      <div class="ts-rank ${i===0?"gold-rank":""}">${i+1}</div>
      <div class="seller-col">
        <div class="seller-avatar">${s.storeName?.[0]||"S"}</div>
        <div><div class="seller-store-name">${s.storeName}</div><div class="seller-store-url">${s.slug}.storvix.ng</div></div>
      </div>
      <div class="ts-rev">${fmt(s.revenue)}</div>
    </div>`).join("");
}

function renderPendingPayoutsPreview() {
  const pending = allWithdrawals.filter(w => w.status === "pending").slice(0, 5);
  const el = document.getElementById("pendingPayoutsList"); if (!el) return;
  if (!pending.length) { el.innerHTML = `<p style="padding:16px;text-align:center;color:var(--muted);font-size:0.875rem">No pending payouts</p>`; return; }
  el.innerHTML = pending.map(w => {
    const s = allSellers.find(x => x.id === w.sellerId);
    return `
      <div class="top-seller-row">
        <div class="ts-info"><div class="ts-name">${s?.storeName || "Unknown"}</div><div class="ts-owner">${w.bank?.bankName || ""} · ${w.bank?.accountNumber || ""}</div></div>
        <div class="ts-rev">${fmt(w.amount)}</div>
        <button class="btn btn-primary btn-sm" onclick="processWithdrawal('${w.id}','${w.sellerId}')">Pay</button>
      </div>`;
  }).join("");
}

// ── Sellers tab ───────────────────────────────────────────────
async function loadSellers() {
  const tbody = document.getElementById("sellersBody"); if (!tbody) return;
  if (!allSellers.length) {
    const snap = await getDocs(collection(db, "sellers"));
    allSellers  = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  renderSellersTable(allSellers);
}

function renderSellersTable(sellers) {
  const tbody = document.getElementById("sellersBody"); if (!tbody) return;
  if (!sellers.length) { tbody.innerHTML = `<tr><td colspan="7">${emptyState("🏪","No sellers yet","")}</td></tr>`; return; }
  tbody.innerHTML = sellers.map(s => `
    <tr class="clickable" onclick="viewSellerDetail('${s.id}')">
      <td>
        <div class="seller-col">
          <div class="seller-avatar">${s.logoUrl ? `<img src="${s.logoUrl}" alt="">` : (s.storeName?.[0]||"S")}</div>
          <div><div class="seller-store-name">${s.storeName}</div><div class="seller-store-url">${s.slug}.storvix.ng</div></div>
        </div>
      </td>
      <td>${s.ownerName || "—"}</td>
      <td>${s.email || "—"}</td>
      <td>${planBadgeHTML(s.plan || "lite")}</td>
      <td><span class="badge ${s.planStatus === "active" || s.planStatus === "trial" ? "badge-green" : "badge-red"}">${s.planStatus || "—"}</span></td>
      <td><strong>${fmt(s.wallet?.balance || 0)}</strong></td>
      <td>${fmtDate(s.createdAt?.toDate?.())}</td>
    </tr>`).join("");
}

window.searchSellers = function (query) {
  const q = query.toLowerCase();
  const filtered = allSellers.filter(s =>
    s.storeName?.toLowerCase().includes(q) ||
    s.ownerName?.toLowerCase().includes(q) ||
    s.email?.toLowerCase().includes(q) ||
    s.slug?.toLowerCase().includes(q)
  );
  renderSellersTable(filtered);
};

window.viewSellerDetail = async function (sellerId) {
  const seller = allSellers.find(s => s.id === sellerId);
  if (!seller) return;
  const orders  = allAdminOrders.filter(o => o.sellerId === sellerId).slice(0, 5);

  document.getElementById("sellerDetailBody").innerHTML = `
    <div class="seller-detail-grid">
      <div class="seller-detail-item"><div class="sd-label">Store Name</div><div class="sd-value">${seller.storeName}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Owner</div><div class="sd-value">${seller.ownerName || "—"}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Email</div><div class="sd-value">${seller.email || "—"}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Phone</div><div class="sd-value">${seller.phone || "—"}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Plan</div><div class="sd-value">${planBadgeHTML(seller.plan||"lite")} ${seller.planStatus||""}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Wallet</div><div class="sd-value">${fmt(seller.wallet?.balance||0)}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Total Earned</div><div class="sd-value">${fmt(seller.wallet?.totalEarned||0)}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Store URL</div><div class="sd-value">${seller.slug}.storvix.ng</div></div>
      <div class="seller-detail-item"><div class="sd-label">Bank</div><div class="sd-value">${seller.bank?.bankName||"—"}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Account #</div><div class="sd-value">${seller.bank?.accountNumber||"—"}</div></div>
      <div class="seller-detail-item"><div class="sd-label">City</div><div class="sd-value">${seller.city||"—"}, ${seller.state||""}</div></div>
      <div class="seller-detail-item"><div class="sd-label">Joined</div><div class="sd-value">${fmtDate(seller.createdAt?.toDate?.())}</div></div>
    </div>
    <h4 style="margin:18px 0 10px;font-size:0.9375rem">Recent Orders</h4>
    <div class="recent-orders-mini">${orders.length
      ? orders.map(o => `<div class="recent-order-row"><span class="recent-order-num">${o.orderNumber}</span><span class="recent-order-buyer">${o.buyer?.name||"—"}</span><span>${statusBadge(o.status)}</span><span class="recent-order-amount">${fmt(o.total)}</span></div>`).join("")
      : `<p style="color:var(--muted);font-size:0.875rem;padding:10px 0">No orders yet</p>`
    }</div>
    <div style="display:flex;gap:10px;margin-top:20px">
      <button class="btn btn-danger btn-sm" onclick="toggleSuspend('${sellerId}', ${seller.planStatus !== "suspended"})">
        ${seller.planStatus === "suspended" ? "Reactivate Store" : "Suspend Store"}
      </button>
      <a href="https://${seller.slug}.storvix.ng" target="_blank" class="btn btn-ghost btn-sm">View Store</a>
    </div>`;
  openModal("sellerDetailModal");
};

window.toggleSuspend = async function (sellerId, suspend) {
  const msg = suspend ? "Suspend this seller's store?" : "Reactivate this seller?";
  if (!confirm(msg)) return;
  await updateDoc(doc(db, "sellers", sellerId), {
    planStatus: suspend ? "suspended" : "active",
    updatedAt:  serverTimestamp(),
  });
  toast(suspend ? "Seller suspended" : "Seller reactivated", suspend ? "error" : "success");
  closeModal("sellerDetailModal");
  loadSellers();
};

// ── All Orders tab ────────────────────────────────────────────
async function loadAllOrders() {
  const tbody = document.getElementById("allOrdersBody"); if (!tbody) return;
  renderAllOrdersTable(allAdminOrders);
}

function renderAllOrdersTable(orders) {
  const tbody = document.getElementById("allOrdersBody"); if (!tbody) return;
  if (!orders.length) { tbody.innerHTML = `<tr><td colspan="6">${emptyState("📦","No orders yet","")}</td></tr>`; return; }
  tbody.innerHTML = orders.slice(0, 200).map(o => {
    const seller = allSellers.find(s => s.id === o.sellerId);
    return `
      <tr>
        <td><strong style="color:var(--blue)">${o.orderNumber||"—"}</strong></td>
        <td>
          <div class="seller-col">
            <div class="seller-avatar" style="width:26px;height:26px;font-size:0.6875rem">${seller?.storeName?.[0]||"S"}</div>
            <span style="font-size:0.8125rem">${seller?.storeName||"—"}</span>
          </div>
        </td>
        <td>${o.buyer?.name||"—"}</td>
        <td><strong>${fmt(o.total||0)}</strong></td>
        <td>${statusBadge(o.status)}</td>
        <td style="color:var(--muted);font-size:0.8125rem">${o.createdAt?.toDate ? fmtDate(o.createdAt.toDate()) : "—"}</td>
      </tr>`;
  }).join("");
}

window.filterAdminOrders = function (status) {
  const filtered = status === "all" ? allAdminOrders : allAdminOrders.filter(o => o.status === status);
  renderAllOrdersTable(filtered);
};

window.searchAdminOrders = function (q) {
  const lq = q.toLowerCase();
  const filtered = allAdminOrders.filter(o =>
    o.orderNumber?.toLowerCase().includes(lq) ||
    o.buyer?.name?.toLowerCase().includes(lq) ||
    o.buyer?.phone?.includes(lq)
  );
  renderAllOrdersTable(filtered);
};

// ── Withdrawals tab ───────────────────────────────────────────
async function loadWithdrawals() {
  let snap;
  try {
    snap = await getDocs(query(collection(db, "withdrawals"), orderBy("requestedAt","desc"), limit(100)));
  } catch {
    snap = await getDocs(collection(db, "withdrawals"));
  }
  allWithdrawals = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  renderWithdrawals(allWithdrawals);
}

function renderWithdrawals(withdrawals) {
  const el = document.getElementById("withdrawalsList"); if (!el) return;
  if (!withdrawals.length) { el.innerHTML = emptyState("💸","No withdrawals yet",""); return; }
  el.innerHTML = withdrawals.map(w => {
    const seller = allSellers.find(s => s.id === w.sellerId);
    const statusBadgeHTML = w.status === "paid" ? '<span class="badge badge-green">Paid</span>'
      : w.status === "processing" ? '<span class="badge badge-blue">Processing</span>'
      : w.status === "failed"     ? '<span class="badge badge-red">Failed</span>'
      : '<span class="badge badge-amber">Pending</span>';
    return `
      <div class="withdrawal-card">
        <div class="wc-info">
          <div class="wc-seller">${seller?.storeName || w.sellerId}</div>
          <div class="wc-bank">${w.bank?.bankName||"—"} · ${w.bank?.accountNumber||"—"} · ${w.bank?.accountName||""}</div>
          <div style="font-size:0.75rem;color:var(--muted);margin-top:3px">${w.requestedAt?.toDate ? fmtDate(w.requestedAt.toDate()) : "—"}</div>
        </div>
        <div style="display:flex;align-items:center;gap:14px">
          <div class="wc-amount">${fmt(w.amount)}</div>
          ${statusBadgeHTML}
          <div class="wc-actions">
            ${w.status === "pending"
              ? `<button class="btn btn-primary btn-sm" onclick="processWithdrawal('${w.id}','${w.sellerId}')">Process</button>`
              : w.status === "processing"
                ? `<button class="btn btn-ghost btn-sm" onclick="markWithdrawalPaid('${w.id}')">Mark Paid</button>`
                : ""}
          </div>
        </div>
      </div>`;
  }).join("");
}

window.filterWithdrawals = function (status) {
  const filtered = status === "all" ? allWithdrawals : allWithdrawals.filter(w => w.status === status);
  renderWithdrawals(filtered);
};

window.processWithdrawal = async function (withdrawalId, sellerId) {
  const w = allWithdrawals.find(x => x.id === withdrawalId);
  if (!w) return;
  const seller = allSellers.find(s => s.id === sellerId);
  document.getElementById("payoutConfirmBody").innerHTML = `
    <div class="payout-warning">⚠️ You are about to transfer <strong>${fmt(w.amount - 100)}</strong> (after ₦100 fee) to <strong>${w.bank?.accountName||""}</strong> at <strong>${w.bank?.bankName||""}</strong> (${w.bank?.accountNumber||""}). This action cannot be undone.</div>
    <p style="font-size:0.875rem">Seller: <strong>${seller?.storeName||"—"}</strong></p>`;
  document.getElementById("confirmPayoutBtn").onclick = () => doProcessPayout(withdrawalId, sellerId);
  openModal("payoutConfirmModal");
};

async function doProcessPayout(withdrawalId, sellerId) {
  const btn = document.getElementById("confirmPayoutBtn");
  btnLoading(btn, true, "Processing…");
  try {
    await callProcessPayout({ withdrawalId, sellerId });
    toast("Payout initiated via Paystack Transfer!", "success");
    closeModal("payoutConfirmModal");
    loadWithdrawals();
    loadOverview();
  } catch (err) {
    toast("Payout failed: " + err.message, "error");
  } finally {
    btnLoading(btn, false, "Confirm & Pay");
  }
}

window.markWithdrawalPaid = async function (withdrawalId) {
  if (!confirm("Mark this withdrawal as manually paid?")) return;
  await updateDoc(doc(db, "withdrawals", withdrawalId), { status: "paid", paidAt: serverTimestamp() });
  toast("Marked as paid", "success");
  loadWithdrawals();
};

// ── Settings tab ──────────────────────────────────────────────
window.copyWebhookUrl = function (url) {
  navigator.clipboard.writeText(url).then(() => toast("Copied!", "success"));
};

// ── Logout ────────────────────────────────────────────────────
window.adminLogout = async function () {
  await logOut();
  window.location.href = "auth.html";
};

// ── Modal bind ────────────────────────────────────────────────
["sellerDetailModal","payoutConfirmModal"].forEach(id => {
  document.getElementById(id)?.addEventListener("click", (e) => {
    if (e.target.id === id) closeModal(id);
  });
});