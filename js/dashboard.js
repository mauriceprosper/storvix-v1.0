// ============================================================
//  STORVIX — Seller Dashboard  (js/dashboard.js)
//  All tabs: Overview · Orders · Products · Customers ·
//  Discounts · Delivery · Payment Links · Analytics ·
//  Wallet · Settings · Billing
// ============================================================

import {
  auth, db, storage, onAuthStateChanged, logOut,
  getSeller, updateSeller, addProduct, updateProduct, deleteProduct,
  getProducts, listenOrders, updateOrderStatus, getDiscounts,
  getTransactions, getPaymentLinks, requestWithdrawal, uploadImage,
  doc, getDoc, getDocs, addDoc, updateDoc, setDoc,
  collection, query, where, orderBy, limit,
  onSnapshot, serverTimestamp, increment, callCreatePaymentLink,
} from "./firebase-config.js";
import {
  canAccess, isAtProductLimit, getProductLimit, planDisplayName,
  showUpgradeBanner, isStorefrontActive, isInGrace, daysUntilExpiry,
  PLANS,
} from "./plans.js";
import {
  fmt, toast, storeUrl, timeAgo, fmtDate, btnLoading, copyToClipboard,
  emptyState, statusBadge, planBadgeHTML, NIGERIAN_BANKS,
  CAT_EMOJI, readFileAsDataURL, debounce, openModal, closeModal,
  bindModalClose, generateOrderNumber,
} from "./utils.js";

// Chart.js is loaded via CDN in dashboard.html
let Chart;

// ── State ─────────────────────────────────────────────────────
let seller      = null;
let allOrders   = [];
let allProducts = [];
let allCustomers= [];
let unsubOrders = null;
let unsubSeller = null;
let editingProductId = null;
let newImageFiles    = [];
let existingImages   = [];
let analyticsPeriod  = 7;
let revenueChart     = null;
let statusChart      = null;

// ── Auth ──────────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "auth.html"; return; }

  seller = await getSeller(user.uid);
  if (!seller) { window.location.href = "onboarding.html"; return; }

  bootDashboard();

  // Real-time seller listener (wallet balance updates instantly)
  if (unsubSeller) unsubSeller();
  unsubSeller = onSnapshot(doc(db, "sellers", user.uid), snap => {
    if (!snap.exists()) return;
    seller = { id: snap.id, ...snap.data() };
    refreshWalletDisplay();
    checkPlanStatus();
  });
});

// ── Boot dashboard ────────────────────────────────────────────
function bootDashboard() {
  // Sidebar store info
  document.getElementById("sideStoreName").textContent = seller.storeName;
  document.getElementById("sideStoreUrl").textContent  = `/${seller.slug}.storvix.ng`;
  document.getElementById("avatarEl").textContent      = seller.storeName?.[0]?.toUpperCase() || "S";
  document.getElementById("settingStoreUrl").textContent = storeUrl(seller.slug);

  // Prefill settings
  prefillSettings();
  refreshWalletDisplay();
  checkPlanStatus();
  loadProducts();
  setupOrdersListener();

  // Handle hash navigation (e.g. #billing from upgrade prompts)
  if (window.location.hash) {
    const tab = window.location.hash.replace("#", "");
    const btn = document.querySelector(`.nav-item[data-tab="${tab}"]`);
    if (btn) showTab(tab, btn);
  }

  // Load Chart.js lazily
  import("https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js")
    .then(m => { Chart = m.default || m.Chart || window.Chart; })
    .catch(() => { Chart = window.Chart; });
}

// ── Tab navigation ────────────────────────────────────────────
window.showTab = function (tab, el) {
  document.querySelectorAll(".tab-content").forEach(t => t.classList.remove("active"));
  document.getElementById("tab-" + tab)?.classList.add("active");
  if (el) {
    document.querySelectorAll(".nav-item").forEach(n => n.classList.remove("active"));
    el.classList.add("active");
  }
  const titles = {
    overview: "Overview", orders: "Orders", products: "Products",
    customers: "Customers", discounts: "Discounts & Coupons",
    delivery: "Delivery", paymentLinks: "Payment Links & Invoices",
    analytics: "Analytics", wallet: "Wallet & Payouts",
    settings: "Store Settings", billing: "Plan & Billing",
  };
  document.getElementById("pageTitle").textContent = titles[tab] || "";
  window.history.replaceState(null, "", "#" + tab);

  // Lazy load tab content
  if (tab === "analytics")    loadAnalytics();
  if (tab === "wallet")       loadTransactions();
  if (tab === "customers")    loadCustomers();
  if (tab === "discounts")    loadDiscounts();
  if (tab === "paymentLinks") loadPaymentLinks();
  if (tab === "billing")      renderBillingTab();
};

// ── Plan status banner ────────────────────────────────────────
function checkPlanStatus() {
  const banner = document.getElementById("planStatusBanner");
  if (!banner) return;
  if (isInGrace(seller)) {
    const days = daysUntilExpiry(seller) || 0;
    banner.innerHTML = `
      <div class="upgrade-banner" style="background:#FEF9C3;border-color:#FDE68A">
        <div class="upgrade-text">
          <h4>⚠️ Payment Required</h4>
          <p>Your subscription payment failed. Your store is live for ${Math.abs(days)} more day(s) before going offline.</p>
        </div>
        <a href="#billing" onclick="showTab('billing',null)" class="btn btn-sm" style="background:#D97706;color:#fff">Pay Now</a>
      </div>`;
    banner.style.display = "block";
  } else if (seller.planStatus === "trial") {
    const days = daysUntilExpiry(seller);
    if (days !== null && days <= 3) {
      banner.innerHTML = `
        <div class="upgrade-banner">
          <div class="upgrade-text">
            <h4>🎉 Trial ending in ${days} day(s)</h4>
            <p>Subscribe now to keep your store live after the trial ends.</p>
          </div>
          <a href="#billing" onclick="showTab('billing',null)" class="btn btn-primary btn-sm">Subscribe →</a>
        </div>`;
      banner.style.display = "block";
    } else {
      banner.style.display = "none";
    }
  } else {
    banner.style.display = "none";
  }
}

// ── Products ──────────────────────────────────────────────────
async function loadProducts() {
  allProducts = await getProducts(seller.id);
  renderProducts();
  document.getElementById("statProducts").textContent = allProducts.length;
  document.getElementById("productCount").textContent = allProducts.length;
}

function renderProducts() {
  const grid = document.getElementById("productGrid");
  if (!grid) return;
  if (!allProducts.length) {
    grid.innerHTML = emptyState("📦", "No products yet", "Add your first product to start selling.", "openAddProduct()", "Add Product");
    return;
  }
  grid.innerHTML = allProducts.map(p => {
    const sc = p.stock === 0 ? "out-stock" : p.stock <= 3 ? "low-stock" : "in-stock";
    const sl = p.stock === 0 ? "Out of stock" : p.stock <= 3 ? `${p.stock} left` : `${p.stock} in stock`;
    const imgEl = p.images?.[0]
      ? `<img src="${p.images[0]}" alt="${p.name}">`
      : `<span>${CAT_EMOJI[p.category] || "📦"}</span>`;
    return `
      <div class="product-card">
        <div class="product-thumb">
          ${imgEl}
          <span class="product-stock-badge badge ${sc === "in-stock" ? "badge-green" : sc === "low-stock" ? "badge-amber" : "badge-red"}">${sl}</span>
        </div>
        <div class="product-info">
          <div class="product-name">${p.name}</div>
          <div class="product-cat">${p.category || ""}</div>
          <div class="product-price">${fmt(p.price)}</div>
          <div class="product-actions">
            <button class="btn btn-secondary btn-sm" onclick="editProduct('${p.id}')">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="deleteProductHandler('${p.id}')">Delete</button>
          </div>
        </div>
      </div>`;
  }).join("");
}

// Open Add Product modal
window.openAddProduct = function () {
  if (isAtProductLimit(seller, allProducts.length)) {
    const { msg } = { msg: `You've reached your ${getProductLimit(seller)} product limit. Upgrade to add more.` };
    toast(msg, "error"); return;
  }
  editingProductId = null; newImageFiles = []; existingImages = [];
  document.getElementById("productModalTitle").textContent = "Add Product";
  document.getElementById("productForm")?.reset();
  document.getElementById("imgPreviews").innerHTML = "";
  document.querySelectorAll(".chip").forEach(c => c.classList.remove("on"));
  openModal("productModal");
};

window.editProduct = function (id) {
  const p = allProducts.find(x => x.id === id); if (!p) return;
  editingProductId = id; newImageFiles = []; existingImages = p.images || [];
  document.getElementById("productModalTitle").textContent = "Edit Product";
  document.getElementById("pName").value     = p.name || "";
  document.getElementById("pPrice").value    = p.price || "";
  document.getElementById("pOldPrice").value = p.oldPrice || "";
  document.getElementById("pStock").value    = p.stock ?? "";
  document.getElementById("pDesc").value     = p.description || "";
  document.getElementById("pColours").value  = (p.colours || []).join(", ");
  document.getElementById("pCategory").value = p.category || "";
  document.getElementById("pDraft").checked  = p.active === false;
  if (canAccess(seller, "seo")) {
    document.getElementById("pSeoTitle").value = p.seoTitle || "";
    document.getElementById("pSeoDesc").value  = p.seoDesc  || "";
  }
  document.querySelectorAll(".chip").forEach(c => c.classList.toggle("on", (p.sizes || []).includes(c.dataset.val)));
  document.getElementById("imgPreviews").innerHTML =
    existingImages.map(url => `<div class="img-preview-item"><img src="${url}" alt=""><button class="img-preview-remove" onclick="removeExistingImage('${url}')">✕</button></div>`).join("");
  openModal("productModal");
};

window.removeExistingImage = function (url) {
  existingImages = existingImages.filter(u => u !== url);
  editProduct(editingProductId); // re-render
};

window.previewImages = async function (e) {
  const files = Array.from(e.target.files).slice(0, 5 - existingImages.length);
  newImageFiles = files;
  const prev = document.getElementById("newImgPreviews");
  if (!prev) return;
  prev.innerHTML = "";
  for (const f of files) {
    const url = await readFileAsDataURL(f);
    prev.innerHTML += `<div class="img-preview-item"><img src="${url}" alt=""></div>`;
  }
};

window.saveProduct = async function () {
  const name  = document.getElementById("pName")?.value.trim();
  const price = parseFloat(document.getElementById("pPrice")?.value);
  const stock = parseInt(document.getElementById("pStock")?.value);
  if (!name)        { toast("Enter a product name", "error"); return; }
  if (!price || isNaN(price)) { toast("Enter a valid price", "error"); return; }
  if (isNaN(stock)) { toast("Enter stock quantity", "error"); return; }

  const btn = document.getElementById("saveProductBtn");
  btnLoading(btn, true, "Save Product");
  try {
    const sizes   = Array.from(document.querySelectorAll(".chip.on")).map(c => c.dataset.val);
    const colours = document.getElementById("pColours")?.value.split(",").map(s => s.trim()).filter(Boolean) || [];
    const oldP    = parseFloat(document.getElementById("pOldPrice")?.value) || null;
    const data = {
      name, price, stock, colours, sizes,
      oldPrice:    oldP,
      category:    document.getElementById("pCategory")?.value || "",
      description: document.getElementById("pDesc")?.value.trim() || "",
      active:      !document.getElementById("pDraft")?.checked,
    };
    if (canAccess(seller, "seo")) {
      data.seoTitle = document.getElementById("pSeoTitle")?.value.trim() || "";
      data.seoDesc  = document.getElementById("pSeoDesc")?.value.trim()  || "";
    }
    // Upload new images
    let uploadedUrls = [];
    if (newImageFiles.length) {
      uploadedUrls = await Promise.all(
        newImageFiles.map((f, i) => uploadImage(seller.id, f, `products/${Date.now()}_${i}`))
      );
    }
    data.images = [...existingImages, ...uploadedUrls].slice(0, 5);

    if (editingProductId) {
      await updateProduct(seller.id, editingProductId, data);
      toast("Product updated!", "success");
    } else {
      await addProduct(seller.id, data);
      toast("Product added!", "success");
    }
    closeModal("productModal");
    loadProducts();
  } catch (err) {
    toast("Error saving product: " + err.message, "error");
  } finally {
    btnLoading(btn, false, "Save Product");
  }
};

window.deleteProductHandler = async function (id) {
  if (!confirm("Delete this product? It will be hidden from your store.")) return;
  try {
    await deleteProduct(seller.id, id);
    toast("Product removed", "success");
    loadProducts();
  } catch { toast("Could not delete product", "error"); }
};

// ── Orders ────────────────────────────────────────────────────
function setupOrdersListener() {
  if (unsubOrders) unsubOrders();
  unsubOrders = listenOrders(seller.id, (orders) => {
    allOrders = orders;
    renderOrders();
    const total = orders.reduce((s, o) => s + (o.total || 0), 0);
    document.getElementById("statOrders").textContent  = orders.length;
    document.getElementById("statRevenue").textContent = fmt(total);
    const pending = orders.filter(o => o.status === "pending").length;
    const badge = document.getElementById("newOrderBadge");
    if (badge) { badge.style.display = pending ? "flex" : "none"; badge.textContent = pending; }
    renderRecentOrders();
  });
}

function renderOrders(filter = "all") {
  const el = document.getElementById("allOrdersBody"); if (!el) return;
  let data = allOrders;
  if (filter !== "all") data = data.filter(o => o.status === filter);
  if (!data.length) { el.innerHTML = emptyState("📭", "No orders yet", "Share your store link to get your first order!"); return; }
  el.innerHTML = data.map(o => orderRow(o)).join("");
}

function renderRecentOrders() {
  const el = document.getElementById("recentOrdersBody"); if (!el) return;
  const data = allOrders.slice(0, 5);
  if (!data.length) { el.innerHTML = emptyState("📭", "No orders yet", "Share your store link to start selling!"); return; }
  el.innerHTML = data.map(o => orderRow(o)).join("");
}

function orderRow(o) {
  const date = o.createdAt?.toDate ? fmtDate(o.createdAt.toDate()) : "—";
  const statusOpts = ["pending","confirmed","shipped","delivered","cancelled"].map(s =>
    `<option value="${s}" ${o.status === s ? "selected" : ""}>${s[0].toUpperCase() + s.slice(1)}</option>`
  ).join("");
  return `
    <tr class="clickable" onclick="viewOrderDetail('${o.id}')">
      <td><strong style="color:var(--blue)">${o.orderNumber || "—"}</strong></td>
      <td><div class="buyer-name">${o.buyer?.name || "Unknown"}</div><div style="font-size:0.75rem;color:var(--muted)">${o.buyer?.phone || ""}</div></td>
      <td><strong>${fmt(o.total || 0)}</strong></td>
      <td onclick="event.stopPropagation()">
        <select class="form-select" style="font-size:0.8125rem;padding:5px 30px 5px 9px"
          onchange="changeOrderStatus('${o.id}', this.value)">${statusOpts}</select>
      </td>
      <td style="color:var(--muted);font-size:0.8125rem">${date}</td>
    </tr>`;
}

window.changeOrderStatus = async function (orderId, status) {
  try {
    const extra = {};
    if (status === "shipped") {
      const link = prompt("Enter tracking link (optional):") || "";
      if (link) extra.trackingLink = link;
    }
    await updateOrderStatus(seller.id, orderId, status, extra);
    toast("Order updated", "success");
  } catch { toast("Could not update order", "error"); }
};

window.filterOrders = function (status) {
  document.querySelectorAll(".order-filter-btn").forEach(b => b.classList.toggle("active", b.dataset.status === status));
  renderOrders(status);
};

window.viewOrderDetail = function (orderId) {
  const o = allOrders.find(x => x.id === orderId); if (!o) return;
  const items = (o.items || []).map(i => `
    <div class="order-item-row">
      <div class="order-item-img">${i.imageUrl ? `<img src="${i.imageUrl}" alt="">` : (CAT_EMOJI[i.category] || "📦")}</div>
      <div>
        <div class="order-item-name">${i.name}</div>
        <div class="order-item-meta">${[i.size, i.colour].filter(Boolean).join(" · ")} · Qty ${i.qty || 1}</div>
      </div>
      <div class="order-item-price">${fmt(i.price * (i.qty || 1))}</div>
    </div>`).join("");
  document.getElementById("orderDetailBody").innerHTML = `
    <div class="detail-grid" style="margin-bottom:16px">
      <div class="detail-item"><div class="lbl">Order #</div><div class="val">${o.orderNumber}</div></div>
      <div class="detail-item"><div class="lbl">Status</div><div class="val">${statusBadge(o.status)}</div></div>
      <div class="detail-item"><div class="lbl">Buyer</div><div class="val">${o.buyer?.name || "—"}</div></div>
      <div class="detail-item"><div class="lbl">Phone</div><div class="val">${o.buyer?.phone || "—"}</div></div>
      <div class="detail-item"><div class="lbl">Email</div><div class="val">${o.buyer?.email || "—"}</div></div>
      <div class="detail-item"><div class="lbl">Date</div><div class="val">${o.createdAt?.toDate ? fmtDate(o.createdAt.toDate()) : "—"}</div></div>
      <div class="detail-item" style="grid-column:1/-1"><div class="lbl">Delivery Address</div><div class="val">${o.address?.street || ""}, ${o.address?.city || ""}, ${o.address?.state || ""}</div></div>
    </div>
    <div class="order-items-list">${items}</div>
    <div style="background:var(--card);border-radius:var(--r-md);padding:14px;font-size:0.875rem">
      <div style="display:flex;justify-content:space-between;margin-bottom:5px"><span>Subtotal</span><span>${fmt(o.subtotal || 0)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:5px"><span>Delivery</span><span>${fmt(o.deliveryFee || 0)}</span></div>
      <div style="display:flex;justify-content:space-between;margin-bottom:5px"><span>VAT + Paystack</span><span>₦100</span></div>
      <div style="display:flex;justify-content:space-between;font-weight:800;font-size:1rem;padding-top:8px;border-top:1px solid var(--border)"><span>Total</span><span>${fmt(o.total || 0)}</span></div>
    </div>
    ${o.paymentRef ? `<p style="font-size:0.75rem;color:var(--muted);margin-top:10px">Payment Ref: ${o.paymentRef}</p>` : ""}
    ${o.trackingLink ? `<p style="font-size:0.875rem;margin-top:8px">🔍 <a href="${o.trackingLink}" target="_blank">Track Delivery</a></p>` : ""}`;
  openModal("orderDetailModal");
};

// ── Analytics ─────────────────────────────────────────────────
function loadAnalytics() {
  if (!canAccess(seller, "analytics")) {
    showUpgradeBanner(document.getElementById("analyticsContent"), "analytics"); return;
  }
  runAnalytics();
}

window.setPeriod = function (days, btn) {
  document.querySelectorAll(".period-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  analyticsPeriod = days;
  runAnalytics();
};

function runAnalytics() {
  const cutoff  = new Date(); cutoff.setDate(cutoff.getDate() - analyticsPeriod);
  const pCutoff = new Date(); pCutoff.setDate(pCutoff.getDate() - analyticsPeriod * 2);

  const cur  = allOrders.filter(o => o.createdAt?.toDate && o.createdAt.toDate() >= cutoff && o.status !== "cancelled");
  const prev = allOrders.filter(o => o.createdAt?.toDate && o.createdAt.toDate() >= pCutoff && o.createdAt.toDate() < cutoff && o.status !== "cancelled");

  const rev  = cur.reduce((s, o) => s + (o.total || 0), 0);
  const pRev = prev.reduce((s, o) => s + (o.total || 0), 0);
  const aov  = cur.length ? rev / cur.length : 0;
  const pAov = prev.length ? pRev / prev.length : 0;

  document.getElementById("aRevenue").textContent   = fmt(rev);
  document.getElementById("aOrders").textContent    = cur.length;
  document.getElementById("aAov").textContent       = fmt(aov);
  document.getElementById("aDelivered").textContent = cur.filter(o => o.status === "delivered").length;

  setDelta("aRevDelta",  rev,       pRev);
  setDelta("aOrdDelta",  cur.length, prev.length);
  setDelta("aAovDelta",  aov,       pAov);

  buildRevenueChart(cur);
  buildStatusChart(allOrders);
  buildTopProducts(cur);
  buildActivityFeed(allOrders);
}

function setDelta(id, cur, prev) {
  const el = document.getElementById(id); if (!el || !prev) { if (el) el.textContent = ""; return; }
  const pct = ((cur - prev) / prev * 100).toFixed(1);
  el.textContent = `${cur >= prev ? "↑" : "↓"} ${Math.abs(pct)}% vs prev period`;
  el.className = `kpi-delta ${cur >= prev ? "up" : "down"}`;
}

function buildRevenueChart(orders) {
  if (!Chart) return;
  const labels = [], data = [];
  for (let i = analyticsPeriod - 1; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    labels.push(d.toLocaleDateString("en-NG", { month: "short", day: "numeric" }));
    data.push(orders.filter(o => o.createdAt?.toDate && o.createdAt.toDate().toDateString() === d.toDateString()).reduce((s, o) => s + (o.total || 0), 0));
  }
  document.getElementById("revChartSub").textContent = `Last ${analyticsPeriod} days · ${fmt(data.reduce((a,b)=>a+b,0))} total`;
  const ctx = document.getElementById("revenueChart")?.getContext("2d"); if (!ctx) return;
  if (revenueChart) revenueChart.destroy();
  revenueChart = new Chart(ctx, {
    type: "line",
    data: { labels, datasets: [{ data, fill: true, borderColor: "#1B6EF5", backgroundColor: "rgba(27,110,245,0.07)", tension: 0.4, pointRadius: analyticsPeriod <= 14 ? 4 : 2, borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => "  " + fmt(c.raw) } } }, scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 11 } } }, y: { grid: { color: "#f0ede8" }, ticks: { font: { size: 11 }, callback: v => v >= 1000 ? "₦" + (v/1000).toFixed(0) + "k" : "₦" + v } } } },
  });
}

function buildStatusChart(orders) {
  if (!Chart) return;
  const c = { Pending: 0, Confirmed: 0, Shipped: 0, Delivered: 0, Cancelled: 0 };
  orders.forEach(o => { const k = o.status?.[0].toUpperCase() + o.status?.slice(1); if (c[k] !== undefined) c[k]++; });
  const f = Object.entries(c).filter(([,v]) => v > 0);
  const ctx = document.getElementById("statusChart")?.getContext("2d"); if (!ctx) return;
  if (statusChart) statusChart.destroy();
  if (!f.length) return;
  statusChart = new Chart(ctx, {
    type: "doughnut",
    data: { labels: f.map(([k])=>k), datasets: [{ data: f.map(([,v])=>v), backgroundColor: ["#D97706","#1B6EF5","#1D4ED8","#16A34A","#DC2626"], borderWidth: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "65%", plugins: { legend: { position: "bottom", labels: { font: { size: 11 }, padding: 10 } } } },
  });
}

function buildTopProducts(orders) {
  const map = {};
  orders.forEach(o => (o.items || []).forEach(i => {
    if (!map[i.name]) map[i.name] = { n: i.name, u: 0, r: 0 };
    map[i.name].u += i.qty || 1;
    map[i.name].r += (i.price || 0) * (i.qty || 1);
  }));
  const top = Object.values(map).sort((a,b) => b.r - a.r).slice(0,5);
  const el  = document.getElementById("topProductsList"); if (!el) return;
  el.innerHTML = top.length
    ? top.map((p,i) => `
        <div class="top-seller-row">
          <div class="ts-rank ${i===0?"gold-rank":""}">${i+1}</div>
          <div class="ts-info"><div class="ts-name">${p.n}</div><div class="ts-owner">${p.u} unit${p.u!==1?"s":""} sold</div></div>
          <div class="ts-rev">${fmt(p.r)}</div>
        </div>`).join("")
    : `<p style="padding:20px;text-align:center;color:var(--muted);font-size:0.875rem">No sales in this period</p>`;
}

function buildActivityFeed(orders) {
  const el = document.getElementById("activityFeed"); if (!el) return;
  el.innerHTML = orders.slice(0,8).map(o => {
    const t  = timeAgo(o.createdAt?.toDate?.());
    const ic = o.status === "cancelled" ? "🚫" : o.status === "delivered" ? "✅" : "🛍️";
    const tx = o.status === "cancelled"
      ? `Order ${o.orderNumber} cancelled`
      : o.status === "delivered"
        ? `${o.buyer?.name || "Customer"} received order ${o.orderNumber}`
        : `New order from ${o.buyer?.name || "Customer"} — ${fmt(o.total)}`;
    return `<div class="top-seller-row"><span>${ic}</span><div style="flex:1;font-size:0.8125rem">${tx}</div><span style="font-size:0.75rem;color:var(--muted)">${t}</span></div>`;
  }).join("") || `<p style="padding:20px;text-align:center;color:var(--muted);font-size:0.875rem">No activity yet</p>`;
}

// ── Wallet ────────────────────────────────────────────────────
function refreshWalletDisplay() {
  const w = seller.wallet || {};
  ["statBalance","walletBalance"].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = fmt(w.balance); });
  const te = document.getElementById("totalEarned");    if (te) te.textContent = fmt(w.totalEarned);
  const tw = document.getElementById("totalWithdrawn"); if (tw) tw.textContent = fmt(w.totalWithdrawn);
  document.getElementById("withdrawBankInfo").textContent =
    seller.bank?.accountName ? `${seller.bank.bankName} · ${seller.bank.accountNumber}` : "No bank account saved";
  // Flash wallet card
  const card = document.getElementById("walletCard");
  if (card && w.balance > 0) {
    card.classList.add("flash");
    setTimeout(() => card.classList.remove("flash"), 1000);
  }
}

async function loadTransactions() {
  const txns = await getTransactions(seller.id, 30);
  const el   = document.getElementById("txnList"); if (!el) return;
  if (!txns.length) { el.innerHTML = emptyState("💳", "No transactions yet", "Transactions appear here when orders are paid."); return; }
  el.innerHTML = txns.map(t => {
    const isCredit = t.type === "credit";
    return `
      <div class="txn-row">
        <div class="order-item-img" style="background:${isCredit?"var(--success-bg)":"var(--danger-bg)"}">${isCredit?"💰":"💸"}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;font-size:0.875rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.description || "Transaction"}</div>
          <div style="font-size:0.75rem;color:var(--muted)">${t.createdAt?.toDate ? fmtDate(t.createdAt.toDate()) : "—"}</div>
        </div>
        <div style="font-weight:800;color:${isCredit?"var(--success)":"var(--danger)"}">${isCredit?"+":"-"}${fmt(t.amount)}</div>
      </div>`;
  }).join("");
}

window.handleWithdraw = async function () {
  const amt = parseFloat(document.getElementById("withdrawAmt")?.value);
  const btn = document.getElementById("withdrawBtn");
  if (!amt || isNaN(amt) || amt < 5000) { toast("Minimum withdrawal is ₦5,000", "error"); return; }
  if (!seller?.bank?.accountNumber) { toast("No bank account saved. Add one in Store Settings.", "error"); return; }
  const balance = seller.wallet?.balance || 0;
  if (amt > balance) { toast(`Insufficient balance. Available: ${fmt(balance)}`, "error"); return; }
  btnLoading(btn, true, "Request Withdrawal");
  try {
    await requestWithdrawal(seller.id, amt, seller.bank);
    toast("Withdrawal requested! Processing same day.", "success");
    document.getElementById("withdrawAmt").value = "";
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btnLoading(btn, false, "Request Withdrawal");
  }
};

// ── Customers ─────────────────────────────────────────────────
async function loadCustomers() {
  if (!allOrders.length) return;
  // Build customer list from orders
  const map = {};
  allOrders.forEach(o => {
    const phone = o.buyer?.phone;
    if (!phone) return;
    if (!map[phone]) map[phone] = { name: o.buyer.name, phone, email: o.buyer.email || "—", orders: 0, spent: 0, lastOrder: null };
    map[phone].orders++;
    map[phone].spent += o.total || 0;
    if (!map[phone].lastOrder || o.createdAt?.toDate?.() > map[phone].lastOrder) map[phone].lastOrder = o.createdAt?.toDate?.();
  });
  allCustomers = Object.values(map).sort((a,b) => b.spent - a.spent);
  const tbody = document.getElementById("customersBody"); if (!tbody) return;
  if (!allCustomers.length) { tbody.innerHTML = `<tr><td colspan="6">${emptyState("👥","No customers yet","Customers appear here once they place orders.")}</td></tr>`; return; }
  tbody.innerHTML = allCustomers.map(c => `
    <tr>
      <td><strong>${c.name || "—"}</strong></td>
      <td>${c.phone}</td>
      <td>${c.email}</td>
      <td>${c.orders}</td>
      <td><strong>${fmt(c.spent)}</strong></td>
      <td>${c.lastOrder ? fmtDate(c.lastOrder) : "—"}</td>
    </tr>`).join("");
}

window.exportCustomers = function () {
  if (!canAccess(seller, "csvExport")) { toast("CSV export is a Storvix Pro feature.", "error"); return; }
  const rows = [["Name","Phone","Email","Orders","Total Spent"],...allCustomers.map(c => [c.name, c.phone, c.email, c.orders, c.spent])];
  const csv  = rows.map(r => r.join(",")).join("\n");
  const a    = document.createElement("a");
  a.href     = "data:text/csv," + encodeURIComponent(csv);
  a.download = `${seller.storeName}_customers.csv`;
  a.click();
};

// ── Discounts ─────────────────────────────────────────────────
async function loadDiscounts() {
  if (!canAccess(seller, "coupons") && seller.plan !== "lite") {
    showUpgradeBanner(document.getElementById("discountsContent"), "coupons"); return;
  }
  const discounts = await getDiscounts(seller.id);
  const el = document.getElementById("discountsList"); if (!el) return;
  if (!discounts.length) { el.innerHTML = emptyState("🏷️","No discounts yet","Create your first discount or coupon code."); return; }
  el.innerHTML = discounts.map(d => `
    <div class="coupon-card">
      <div>
        <div class="coupon-code">${d.code || (d.type === "percent" ? d.value + "% OFF" : fmt(d.value) + " OFF")}</div>
        <div class="coupon-meta">${d.type === "percent" ? d.value + "% off" : fmt(d.value) + " off"} · ${d.usageLimit ? d.usageLimit - (d.usageCount||0) + " uses left" : "Unlimited"} · ${d.active ? "Active" : "Paused"}</div>
      </div>
      <div class="coupon-actions">
        <span class="badge ${d.active ? "badge-green":"badge-gray"}">${d.active?"Active":"Paused"}</span>
        <button class="btn btn-ghost btn-sm" onclick="toggleDiscount('${d.id}', ${!d.active})">${d.active?"Pause":"Activate"}</button>
        <button class="btn btn-danger btn-sm" onclick="deleteDiscount('${d.id}')">Delete</button>
      </div>
    </div>`).join("");
}

window.openAddDiscount = function () {
  if (!canAccess(seller, "coupons") && seller.plan !== "lite") {
    toast("Upgrade to Basic or above to create coupon codes", "error"); return;
  }
  openModal("discountModal");
};

window.saveDiscount = async function () {
  const type  = document.getElementById("discountType")?.value;
  const value = parseFloat(document.getElementById("discountValue")?.value);
  const code  = document.getElementById("discountCode")?.value.trim().toUpperCase();
  const limit = parseInt(document.getElementById("discountLimit")?.value) || null;
  if (!value || isNaN(value)) { toast("Enter a discount value", "error"); return; }
  try {
    await addDoc(collection(db, "sellers", seller.id, "discounts"), {
      type, value, code: code || null, usageLimit: limit, usageCount: 0,
      active: true, createdAt: serverTimestamp(),
    });
    toast("Discount created!", "success");
    closeModal("discountModal");
    loadDiscounts();
  } catch { toast("Could not create discount", "error"); }
};

window.toggleDiscount = async function (id, active) {
  await updateDoc(doc(db, "sellers", seller.id, "discounts", id), { active });
  loadDiscounts();
};
window.deleteDiscount = async function (id) {
  if (!confirm("Delete this discount?")) return;
  await deleteDoc(doc(db, "sellers", seller.id, "discounts", id));
  loadDiscounts();
};

// ── Payment Links ─────────────────────────────────────────────
async function loadPaymentLinks() {
  if (!canAccess(seller, "paymentLinks")) {
    showUpgradeBanner(document.getElementById("paymentLinksContent"), "paymentLinks"); return;
  }
  const links = await getPaymentLinks(seller.id);
  const el = document.getElementById("paymentLinksList"); if (!el) return;
  if (!links.length) { el.innerHTML = emptyState("🔗","No payment links yet","Create a link to accept custom payments."); return; }
  el.innerHTML = links.map(l => `
    <div class="coupon-card">
      <div>
        <div class="coupon-code" style="font-size:0.875rem">${l.description || "Payment link"}</div>
        <div class="coupon-meta">${fmt(l.amount)} · ${l.oneTime ? "One-time" : "Reusable"} · ${l.used ? "Used" : "Active"}</div>
        <div style="font-size:0.75rem;color:var(--blue);margin-top:4px;cursor:pointer" onclick="copyToClipboard('https://storvix.ng/pay?ref=${l.ref}','Link copied!')">
          storvix.ng/pay?ref=${l.ref}
        </div>
      </div>
      <div class="coupon-actions">
        <button class="btn btn-primary btn-sm" onclick="copyToClipboard('https://storvix.ng/pay?ref=${l.ref}','Link copied!')">Copy Link</button>
      </div>
    </div>`).join("");
}

window.openCreateLink = function () {
  if (!canAccess(seller, "paymentLinks")) { toast("Upgrade to Basic or above to use payment links", "error"); return; }
  openModal("paymentLinkModal");
};

window.savePaymentLink = async function () {
  const desc    = document.getElementById("linkDesc")?.value.trim();
  const amount  = parseFloat(document.getElementById("linkAmount")?.value);
  const oneTime = document.getElementById("linkOneTime")?.checked ?? true;
  if (!desc)               { toast("Enter a description", "error"); return; }
  if (!amount || isNaN(amount)) { toast("Enter an amount", "error"); return; }
  const btn = document.getElementById("saveLinkBtn");
  btnLoading(btn, true, "Create Link");
  try {
    const result = await callCreatePaymentLink({ sellerId: seller.id, description: desc, amount, oneTime });
    toast("Payment link created!", "success");
    closeModal("paymentLinkModal");
    loadPaymentLinks();
  } catch (err) { toast(err.message, "error"); }
  finally { btnLoading(btn, false, "Create Link"); }
};

// ── Settings ──────────────────────────────────────────────────
function prefillSettings() {
  document.getElementById("setStoreName").value  = seller.storeName || "";
  document.getElementById("setTagline").value    = seller.tagline   || "";
  document.getElementById("setAbout").value      = seller.about     || "";
  document.getElementById("setPhone").value      = seller.phone     || "";
  document.getElementById("setCity").value       = seller.city      || "";
  document.getElementById("setInstagram").value  = seller.social?.instagram || "";
  document.getElementById("setTiktok").value     = seller.social?.tiktok    || "";
  document.getElementById("setTwitter").value    = seller.social?.twitter   || "";
  document.getElementById("setFacebook").value   = seller.social?.facebook  || "";
  document.getElementById("setHoliday").checked  = seller.holidayMode || false;
  document.getElementById("setLowStock").value   = seller.lowStockThreshold || 3;
  if (seller.accentColour) {
    const inp = document.getElementById("customColourSetting");
    if (inp) inp.value = seller.accentColour;
  }
  if (!canAccess(seller, "seo")) {
    document.getElementById("seoSection")?.classList.add("hidden");
  }
}

window.saveSettings = async function () {
  const btn = document.getElementById("saveSettingsBtn");
  btnLoading(btn, true, "Save Changes");
  try {
    const data = {
      storeName:          document.getElementById("setStoreName")?.value.trim(),
      tagline:            document.getElementById("setTagline")?.value.trim(),
      about:              document.getElementById("setAbout")?.value.trim(),
      phone:              document.getElementById("setPhone")?.value.trim(),
      city:               document.getElementById("setCity")?.value.trim(),
      holidayMode:        document.getElementById("setHoliday")?.checked || false,
      lowStockThreshold:  parseInt(document.getElementById("setLowStock")?.value) || 3,
      accentColour:       document.getElementById("customColourSetting")?.value || seller.accentColour,
      social: {
        instagram: document.getElementById("setInstagram")?.value.trim() || "",
        tiktok:    document.getElementById("setTiktok")?.value.trim()    || "",
        twitter:   document.getElementById("setTwitter")?.value.trim()   || "",
        facebook:  document.getElementById("setFacebook")?.value.trim()  || "",
      },
    };
    if (canAccess(seller, "seo")) {
      data.seoTitle = document.getElementById("setSeoTitle")?.value.trim() || "";
      data.seoDesc  = document.getElementById("setSeoDesc")?.value.trim()  || "";
    }
    // Upload new logo
    const logoFile = document.getElementById("logoUploadSetting")?.files[0];
    if (logoFile) {
      data.logoUrl = await uploadImage(seller.id, logoFile, "logo.png");
    }
    await updateSeller(seller.id, data);
    toast("Settings saved!", "success");
    document.getElementById("sideStoreName").textContent = data.storeName || seller.storeName;
  } catch (err) {
    toast("Could not save settings: " + err.message, "error");
  } finally {
    btnLoading(btn, false, "Save Changes");
  }
};

// ── Billing Tab ───────────────────────────────────────────────
function renderBillingTab() {
  const plan = seller.plan || "lite";
  const info = PLANS[plan];
  const el   = document.getElementById("currentPlanInfo"); if (!el) return;
  const days = daysUntilExpiry(seller);
  el.innerHTML = `
    <div class="plan-current-card">
      <div class="plan-current-info">
        <h3>${info?.name || "Lite"} ${planBadgeHTML(plan)}</h3>
        <p>
          ${seller.planStatus === "trial" ? `Free trial — ${days !== null ? days + " days remaining" : "active"}` :
            seller.planStatus === "active" ? `Renews ${days !== null ? "in " + days + " days" : "soon"}` :
            seller.planStatus === "grace" ? "⚠️ Payment required — grace period" : "Plan expired"}
        </p>
      </div>
      <a href="https://paystack.com" target="_blank" class="btn btn-ghost btn-sm">Manage Billing</a>
    </div>
    <div style="background:var(--blue-light);border:1px solid var(--blue-mid);border-radius:var(--r-md);padding:14px 16px;margin-bottom:16px;font-size:0.875rem">
      <strong>Paystack Business Bank Account</strong><br>
      <span style="color:var(--muted)">Get a free dedicated business bank account for your store.</span>
      <a href="https://paystack.com/ng/virtual-accounts" target="_blank" class="btn btn-primary btn-sm" style="margin-top:8px;display:inline-flex">Get Free Account →</a>
    </div>`;
}

// ── Misc ──────────────────────────────────────────────────────
window.openStore     = () => seller && window.open(storeUrl(seller.slug), "_blank");
window.copyStoreLink = () => seller && copyToClipboard(storeUrl(seller.slug), "Store link copied!");
window.handleLogout  = async () => { await logOut(); window.location.href = "auth.html"; };

// Bind modal close on overlay click
["productModal","orderDetailModal","discountModal","paymentLinkModal"].forEach(bindModalClose);

// Mobile sidebar toggle
document.getElementById("mobileSidebarToggle")?.addEventListener("click", () => {
  document.getElementById("sidebar")?.classList.toggle("open");
});
document.getElementById("sidebarOverlay")?.addEventListener("click", () => {
  document.getElementById("sidebar")?.classList.remove("open");
});