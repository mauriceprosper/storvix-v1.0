// ============================================================
//  STORVIX — Buyer Storefront  (js/store.js)
//  Loads seller data from subdomain → renders store →
//  cart → 3-step checkout → Paystack → WhatsApp confirmation
// ============================================================

import {
  db, collection, query, where, getDocs, addDoc, doc, getDoc,
  onSnapshot, serverTimestamp, limit,
} from "./firebase-config.js";
import {
  isStorefrontActive, isInGrace, canAccess,
} from "./plans.js";
import {
  fmt, calculateTotal, applyAccent, toast, storeUrl,
  CAT_EMOJI, normalisePhone, generateOrderNumber, getParam,
  isValidPhone, isValidEmail,
} from "./utils.js";

// ── State ─────────────────────────────────────────────────────
let seller       = null;
let allProducts  = [];
let filteredProds= [];
let cart         = [];
let currentProduct = null;
let selectedRate = null;
let deliveryRates= [];
let checkoutStep = 1;
let buyerInfo    = {};
let deliveryInfo = {};
let cartSessionId= null;

// ── Bootstrap ─────────────────────────────────────────────────
(async function init() {
  // Resolve slug from subdomain (slug.storvix.ng) or ?s= param
  const hostname = window.location.hostname;
  let slug;
  if (hostname.endsWith(".storvix.ng") && hostname !== "storvix.ng") {
    slug = hostname.replace(".storvix.ng", "");
  } else {
    slug = getParam("s");
  }

  if (!slug) { showUnavailable("Store Not Found", "No store URL was provided.", "🔍"); return; }

  // Load seller by slug
  const q    = query(collection(db, "sellers"), where("slug", "==", slug), limit(1));
  const snap = await getDocs(q);
  if (snap.empty) { showUnavailable("Store Not Found", "This store doesn't exist.", "🔍"); return; }

  seller = { id: snap.docs[0].id, ...snap.docs[0].data() };

  // Check availability
  if (!isStorefrontActive(seller)) {
    if (seller.holidayMode) {
      showUnavailable("Store on Break 🏖️", `${seller.storeName} is taking a short break. Check back soon!`, "🏖️"); return;
    }
    showUnavailable("Store Not Available", `${seller.storeName} is temporarily unavailable. Please try again later.`, "🏪"); return;
  }

  // Apply branding
  applyAccent(seller.accentColour || "#1B6EF5");
  document.title = seller.storeName;

  // Render store
  renderHeader();
  renderHero();
  await loadProducts();
  renderTestimonials();
  renderFooter();
  hidePlatformBar(); // hide if Basic+

  // Start cart session for abandoned cart tracking (Plus+ sellers)
  if (canAccess(seller, "abandonedCart")) startCartSession();
})();

// ── Platform bar ──────────────────────────────────────────────
function hidePlatformBar() {
  if (seller.plan !== "lite") {
    document.getElementById("platformBar")?.remove();
  }
}

// ── Store unavailable ─────────────────────────────────────────
function showUnavailable(title, msg, icon = "🏪") {
  document.getElementById("storePage").style.display   = "none";
  const ua = document.getElementById("storeUnavailable");
  if (ua) {
    ua.style.display = "flex";
    ua.querySelector(".icon").textContent = icon;
    ua.querySelector("h2").textContent    = title;
    ua.querySelector("p").textContent     = msg;
  }
}

// ── Header ────────────────────────────────────────────────────
function renderHeader() {
  const logo = document.getElementById("storeLogoEl");
  const name = document.getElementById("storeNameEl");
  const loc  = document.getElementById("storeLocEl");
  if (seller.logoUrl && logo) {
    logo.innerHTML = `<img src="${seller.logoUrl}" alt="${seller.storeName}">`;
  } else if (logo) {
    logo.textContent = seller.storeName?.[0] || "S";
  }
  if (name) name.textContent = seller.storeName;
  if (loc && (seller.city || seller.state)) loc.textContent = `${seller.city || ""}${seller.city && seller.state ? ", " : ""}${seller.state || ""}`;
}

// ── Hero ──────────────────────────────────────────────────────
function renderHero() {
  const heroName = document.getElementById("heroStoreName");
  const heroTag  = document.getElementById("heroTagline");
  const heroBanner = document.getElementById("heroBannerBg");
  if (heroName) heroName.textContent = seller.storeName;
  if (heroTag)  heroTag.textContent  = seller.tagline || "Shop our collection";
  if (heroBanner && seller.bannerUrl) heroBanner.style.backgroundImage = `url(${seller.bannerUrl})`;
}

// ── Products ──────────────────────────────────────────────────
async function loadProducts() {
  const q    = query(
    collection(db, "sellers", seller.id, "products"),
    where("active", "!=", false),
  );
  const snap = await getDocs(q);
  allProducts = snap.docs.map(d => ({ id: d.id, ...d.data() }));

  // Build category filters
  const cats = [...new Set(allProducts.map(p => p.category).filter(Boolean))];
  buildFilterPills(cats);

  filteredProds = [...allProducts];
  renderProducts();

  // Stats in hero
  const statProds = document.getElementById("statProdsCount");
  if (statProds) statProds.textContent = allProducts.length + "+ products";
}

function buildFilterPills(cats) {
  const container = document.getElementById("filterPills"); if (!container) return;
  container.innerHTML = `<button class="filter-pill active" onclick="filterCategory('all', this)">All</button>` +
    cats.map(c => `<button class="filter-pill" onclick="filterCategory('${c}', this)">${CAT_EMOJI[c] || ""} ${c}</button>`).join("");
}

window.filterCategory = function (cat, el) {
  document.querySelectorAll(".filter-pill").forEach(p => p.classList.remove("active"));
  el.classList.add("active");
  filteredProds = cat === "all" ? [...allProducts] : allProducts.filter(p => p.category === cat);
  renderProducts();
};

function renderProducts() {
  const grid = document.getElementById("storeProductGrid"); if (!grid) return;
  if (!filteredProds.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><div class="empty-icon">📦</div><h4>No products here yet</h4></div>`;
    return;
  }
  grid.innerHTML = filteredProds.map((p, i) => productCard(p, i)).join("");
}

function productCard(p, i) {
  const isSoldOut = p.stock === 0;
  const isLow     = p.stock > 0 && p.stock <= 3;
  const isNew     = p.createdAt?.toDate && (Date.now() - p.createdAt.toDate()) < 7 * 24 * 60 * 60 * 1000;
  const imgEl     = p.images?.[0] ? `<img src="${p.images[0]}" alt="${p.name}">` : `<span>${CAT_EMOJI[p.category]||"📦"}</span>`;
  const colourDots= (p.colours||[]).slice(0,4).map(c => `<div class="colour-dot" style="background:${c}" title="${c}"></div>`).join("");
  const oldPrice  = p.oldPrice ? `<span class="old-price">${fmt(p.oldPrice)}</span>` : "";
  const badge     = isSoldOut
    ? `<span class="product-badge-flag badge-sold-out">Sold Out</span>`
    : isLow ? `<span class="product-badge-flag badge-amber">Only ${p.stock} left</span>`
    : isNew ? `<span class="product-badge-flag badge-new">New</span>` : "";

  return `
    <div class="store-product-card" style="animation-delay:${i * 0.05}s" onclick="openProductModal('${p.id}')">
      <div class="product-img-wrap">
        ${imgEl}
        ${badge}
        ${!isSoldOut ? `<button class="product-quick-add" onclick="event.stopPropagation();quickAdd('${p.id}')">Add to Cart</button>` : ""}
      </div>
      <div class="product-card-info">
        <div class="product-card-cat">${p.category || ""}</div>
        <div class="product-card-name">${p.name}</div>
        <div class="product-card-footer">
          <div class="product-card-price">${oldPrice}${fmt(p.price)}</div>
          <div class="colour-dots">${colourDots}</div>
        </div>
      </div>
    </div>`;
}

// ── Product modal ─────────────────────────────────────────────
window.openProductModal = function (id) {
  const p = allProducts.find(x => x.id === id); if (!p) return;
  currentProduct = { ...p, selectedSize: null, selectedColour: null, qty: 1 };

  const modal = document.getElementById("productDetailModal");
  if (!modal) return;

  // Gallery
  const galleryEl = document.getElementById("modalGallery");
  if (galleryEl) {
    if (p.images?.length) {
      galleryEl.innerHTML = `<img id="mainGalleryImg" src="${p.images[0]}" alt="${p.name}">
        <div class="gallery-thumbs">${p.images.map((u,i) => `<div class="gallery-thumb${i===0?" active":""}" onclick="switchGalleryImg('${u}', this)"><img src="${u}" alt=""></div>`).join("")}</div>`;
    } else {
      galleryEl.innerHTML = `<span style="font-size:5rem">${CAT_EMOJI[p.category]||"📦"}</span>`;
    }
  }

  // Info
  document.getElementById("modalCat").textContent   = p.category || "";
  document.getElementById("modalName").textContent  = p.name;
  document.getElementById("modalDesc").textContent  = p.description || "";
  const priceEl = document.getElementById("modalPrice");
  if (priceEl) priceEl.innerHTML = p.oldPrice ? `<span class="old">${fmt(p.oldPrice)}</span> <span class="current">${fmt(p.price)}</span>` : `<span class="current">${fmt(p.price)}</span>`;

  // Sizes
  const sizesEl = document.getElementById("modalSizes");
  const sizesWrap = document.getElementById("modalSizesWrap");
  if (sizesEl && p.sizes?.length) {
    sizesWrap?.classList.remove("hidden");
    sizesEl.innerHTML = p.sizes.map(s => `<button class="size-btn" onclick="selectSize('${s}', this)">${s}</button>`).join("");
  } else {
    sizesWrap?.classList.add("hidden");
    currentProduct.selectedSize = "N/A";
  }

  // Colours
  const coloursEl  = document.getElementById("modalColours");
  const coloursWrap = document.getElementById("modalColoursWrap");
  if (coloursEl && p.colours?.length) {
    coloursWrap?.classList.remove("hidden");
    coloursEl.innerHTML = p.colours.map(c => `<button class="colour-opt-btn" style="background:${c}" onclick="selectColour('${c}', this)" title="${c}"></button>`).join("");
  } else {
    coloursWrap?.classList.add("hidden");
    currentProduct.selectedColour = "N/A";
  }

  // Qty
  document.getElementById("modalQty").textContent = 1;
  updateAddToCartBtn();

  modal.classList.add("open");
  document.body.style.overflow = "hidden";
};

window.switchGalleryImg = function (url, thumbEl) {
  document.getElementById("mainGalleryImg").src = url;
  document.querySelectorAll(".gallery-thumb").forEach(t => t.classList.remove("active"));
  thumbEl.classList.add("active");
};

window.selectSize = function (size, btn) {
  document.querySelectorAll(".size-btn").forEach(b => b.classList.remove("sel"));
  btn.classList.add("sel");
  currentProduct.selectedSize = size;
  updateAddToCartBtn();
};

window.selectColour = function (colour, btn) {
  document.querySelectorAll(".colour-opt-btn").forEach(b => b.classList.remove("sel"));
  btn.classList.add("sel");
  currentProduct.selectedColour = colour;
  updateAddToCartBtn();
};

window.changeQty = function (delta) {
  const p   = currentProduct; if (!p) return;
  const max = p.stock || 99;
  p.qty     = Math.max(1, Math.min(max, (p.qty || 1) + delta));
  document.getElementById("modalQty").textContent = p.qty;
};

function updateAddToCartBtn() {
  const btn = document.getElementById("modalAddToCart"); if (!btn) return;
  const p   = currentProduct;
  const needSize   = p.sizes?.length && !p.selectedSize;
  const needColour = p.colours?.length && !p.selectedColour;
  const soldOut    = p.stock === 0;
  btn.disabled     = soldOut || needSize || needColour;
  btn.textContent  = soldOut ? "Out of Stock" : "Add to Cart";
  btn.style.background = soldOut ? "var(--dim)" : "";
}

window.closeProductModal = function () {
  document.getElementById("productDetailModal")?.classList.remove("open");
  document.body.style.overflow = "";
};

window.addCurrentToCart = function () {
  const p = currentProduct; if (!p) return;
  addToCart(p, p.selectedSize, p.selectedColour, p.qty || 1);
  const btn = document.getElementById("modalAddToCart");
  if (btn) { btn.textContent = "Added! ✓"; btn.classList.add("added"); btn.style.background = "var(--success)"; setTimeout(() => closeProductModal(), 800); }
};

window.quickAdd = function (id) {
  const p = allProducts.find(x => x.id === id); if (!p || p.stock === 0) return;
  if (p.sizes?.length > 0 || p.colours?.length > 0) { openProductModal(id); return; }
  addToCart(p, null, null, 1);
  toast("Added to cart!", "success");
};

// ── Cart ──────────────────────────────────────────────────────
function addToCart(p, size, colour, qty = 1) {
  const key = `${p.id}-${size}-${colour}`;
  const existing = cart.find(c => c.key === key);
  if (existing) { existing.qty = Math.min(p.stock, existing.qty + qty); }
  else { cart.push({ key, productId: p.id, name: p.name, price: p.price, size, colour, qty, imageUrl: p.images?.[0] || null, category: p.category }); }
  updateCartUI();
  updateCartSession();
}

function updateCartUI() {
  const count = cart.reduce((s, c) => s + c.qty, 0);
  const badge = document.getElementById("cartCount");
  if (badge) { badge.textContent = count; badge.classList.toggle("show", count > 0); }
  renderCartItems();
  renderCartSummary();
}

function renderCartItems() {
  const el = document.getElementById("cartItems"); if (!el) return;
  if (!cart.length) { el.innerHTML = `<div style="text-align:center;padding:40px 20px;color:var(--muted)"><div style="font-size:3rem;margin-bottom:12px">🛒</div><p>Your cart is empty</p></div>`; return; }
  el.innerHTML = cart.map(item => `
    <div class="cart-item">
      <div class="ci-img">${item.imageUrl ? `<img src="${item.imageUrl}" alt="">` : (CAT_EMOJI[item.category]||"📦")}</div>
      <div class="ci-info">
        <div class="ci-name">${item.name}</div>
        <div class="ci-meta">
          ${item.size && item.size !== "N/A" ? `<span>${item.size}</span>` : ""}
          ${item.colour && item.colour !== "N/A" ? `<span class="ci-color-dot" style="background:${item.colour}"></span>` : ""}
        </div>
        <div class="ci-foot">
          <span class="ci-price">${fmt(item.price * item.qty)}</span>
          <div style="display:flex;align-items:center;gap:8px">
            <button class="qty-btn" onclick="updateCartItem('${item.key}',-1)">−</button>
            <span style="font-size:0.875rem;font-weight:700">${item.qty}</span>
            <button class="qty-btn" onclick="updateCartItem('${item.key}',1)">+</button>
            <button class="ci-remove" onclick="removeCartItem('${item.key}')">✕</button>
          </div>
        </div>
      </div>
    </div>`).join("");
}

function renderCartSummary() {
  const subtotal = cart.reduce((s, c) => s + c.price * c.qty, 0);
  const { fee, total } = calculateTotal(subtotal, selectedRate?.price || 0);
  const cartSubtotal = document.getElementById("cartSubtotal");
  const cartDelivery = document.getElementById("cartDelivery");
  const cartFee      = document.getElementById("cartFee");
  const cartTotal    = document.getElementById("cartTotal");
  if (cartSubtotal) cartSubtotal.textContent = fmt(subtotal);
  if (cartDelivery) cartDelivery.textContent = selectedRate ? fmt(selectedRate.price) : "—";
  if (cartFee)      cartFee.textContent      = fee > 0 ? fmt(fee) : "₦0";
  if (cartTotal)    cartTotal.textContent    = fmt(total);
}

window.updateCartItem = function (key, delta) {
  const item = cart.find(c => c.key === key); if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) { cart = cart.filter(c => c.key !== key); }
  updateCartUI();
};
window.removeCartItem = function (key) { cart = cart.filter(c => c.key !== key); updateCartUI(); };

window.openCart = function () {
  document.getElementById("cartDrawer")?.classList.add("open");
  document.getElementById("drawerBg")?.classList.add("open");
  document.body.style.overflow = "hidden";
};
window.closeCart = function () {
  document.getElementById("cartDrawer")?.classList.remove("open");
  document.getElementById("drawerBg")?.classList.remove("open");
  document.body.style.overflow = "";
};
document.getElementById("drawerBg")?.addEventListener("click", () => window.closeCart());

// ── Checkout ──────────────────────────────────────────────────
window.openCheckout = function () {
  if (!cart.length) { toast("Your cart is empty", "error"); return; }
  closeCart();
  checkoutStep = 1;
  showCheckoutStep(1);
  document.getElementById("checkoutModal")?.classList.add("open");
  document.body.style.overflow = "hidden";
};

window.closeCheckout = function () {
  document.getElementById("checkoutModal")?.classList.remove("open");
  document.body.style.overflow = "";
};

function showCheckoutStep(n) {
  document.querySelectorAll(".checkout-step").forEach(s => s.classList.remove("active"));
  document.getElementById("cStep" + n)?.classList.add("active");
  document.querySelectorAll(".checkout-step-dot").forEach((d, i) => {
    d.classList.toggle("done", i < n - 1);
    d.classList.toggle("here", i === n - 1);
  });
  checkoutStep = n;
}

// Step 1: Buyer details
window.checkoutStep1Next = function () {
  const name  = document.getElementById("buyerName")?.value.trim();
  const phone = document.getElementById("buyerPhone")?.value.trim();
  const email = document.getElementById("buyerEmail")?.value.trim();
  if (!name)  { toast("Enter your name", "error"); return; }
  if (!phone || !isValidPhone(phone)) { toast("Enter a valid WhatsApp number", "error"); return; }
  buyerInfo = { name, phone: normalisePhone(phone), email };
  showCheckoutStep(2);
};

// Step 2: Delivery address + Shipbubble rates
window.checkoutStep2Back = function () { showCheckoutStep(1); };

window.fetchDeliveryRates = async function () {
  const street = document.getElementById("deliveryStreet")?.value.trim();
  const city   = document.getElementById("deliveryCity")?.value.trim();
  const state  = document.getElementById("deliveryState")?.value;
  if (!street || !city || !state) { toast("Enter your full delivery address", "error"); return; }
  deliveryInfo = { street, city, state };

  const btn = document.getElementById("getRatesBtn");
  btnLoading(btn, true, "Get Delivery Rates");
  document.getElementById("deliveryRates").innerHTML = `<div style="text-align:center;padding:16px"><div class="spinner"></div></div>`;

  try {
    // Call Shipbubble via Cloud Function
    const { getFunctions, httpsCallable } = await import(
      "https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js"
    );
    const { app } = await import("./firebase-config.js");
    const fns      = getFunctions(app, "europe-west1");
    const getRates = httpsCallable(fns, "getDeliveryRates");
    const result   = await getRates({
      sellerId: seller.id,
      address: { ...deliveryInfo, phone: buyerInfo.phone, name: buyerInfo.name, email: buyerInfo.email },
      items: cart.map(c => ({ weight: 0.5, qty: c.qty })),
    });
    deliveryRates = result.data.rates || [];
  } catch (err) {
    console.warn("Rate fetch failed, using fallback:", err.message);
    deliveryRates = [
      { courier: "GIG Logistics",    service: "Standard", price: 2500, eta: "1-3 days" },
      { courier: "Kwik Delivery",    service: "Express",  price: 3500, eta: "Same day" },
      { courier: "Sendbox Delivery", service: "Standard", price: 2000, eta: "2-4 days" },
    ];
  } finally {
    btnLoading(btn, false, "Get Delivery Rates");
  }

  renderDeliveryRates();
};

function renderDeliveryRates() {
  const el = document.getElementById("deliveryRates"); if (!el) return;
  if (!deliveryRates.length) { el.innerHTML = `<p style="color:var(--muted);font-size:0.875rem">No delivery rates available for this address.</p>`; return; }
  el.innerHTML = deliveryRates.map((r, i) => `
    <div class="rate-card${i===0?" selected":""}" onclick="selectRate(${i}, this)">
      <div>
        <div class="courier-name">${r.courier}</div>
        <div class="courier-eta">${r.service || ""} · ${r.eta}</div>
      </div>
      <div class="courier-price">${fmt(r.price)}</div>
    </div>`).join("");
  // Auto-select first
  selectedRate = deliveryRates[0];
  renderCartSummary();
}

window.selectRate = function (idx, el) {
  document.querySelectorAll(".rate-card").forEach(c => c.classList.remove("selected"));
  el.classList.add("selected");
  selectedRate = deliveryRates[idx];
  renderCartSummary();
};

window.checkoutStep2Next = function () {
  const street = document.getElementById("deliveryStreet")?.value.trim();
  const city   = document.getElementById("deliveryCity")?.value.trim();
  const state  = document.getElementById("deliveryState")?.value;
  if (!street || !city || !state) { toast("Enter your delivery address", "error"); return; }
  if (!selectedRate) { toast("Please select a delivery option first", "error"); return; }
  deliveryInfo = { street, city, state };
  renderOrderSummary();
  showCheckoutStep(3);
};

// Step 3: Payment summary + Paystack
window.checkoutStep3Back = function () { showCheckoutStep(2); };

function renderOrderSummary() {
  const subtotal = cart.reduce((s, c) => s + c.price * c.qty, 0);
  const delivery = selectedRate?.price || 0;
  const { fee, total } = calculateTotal(subtotal, delivery);
  const itemsSummary = cart.map(c => `${c.name}${c.size && c.size !== "N/A" ? " ("+c.size+")" : ""} ×${c.qty}`).join(", ");
  const el = document.getElementById("orderSummary"); if (!el) return;
  el.innerHTML = `
    <div class="order-sum-row"><span>${itemsSummary}</span><span>${fmt(subtotal)}</span></div>
    <div class="order-sum-row"><span>Delivery (${selectedRate?.courier || ""})</span><span>${fmt(delivery)}</span></div>
    ${fee > 0 ? `<div class="order-sum-row"><span>VAT + Paystack</span><span>${fmt(fee)}</span></div>` : ""}
    <div class="order-sum-row total"><span>Total</span><span>${fmt(total)}</span></div>`;
}

window.payWithPaystack = async function () {
  if (!cart.length) { toast("Cart is empty", "error"); return; }

  const subtotal = cart.reduce((s, c) => s + c.price * c.qty, 0);
  const delivery = selectedRate?.price || 0;
  const { fee, total } = calculateTotal(subtotal, delivery);

  // Save order to Firestore first (pending status)
  const orderNumber = generateOrderNumber();
  let orderId;

  try {
    const orderRef = await addDoc(collection(db, "sellers", seller.id, "orders"), {
      orderNumber,
      status:      "pending",
      buyer:       buyerInfo,
      address:     deliveryInfo,
      items:       cart.map(c => ({ productId: c.productId, name: c.name, price: c.price, qty: c.qty, size: c.size, colour: c.colour, imageUrl: c.imageUrl })),
      subtotal,
      deliveryFee: delivery,
      fee,
      total,
      courier:     selectedRate?.courier || "",
      sellerId:    seller.id,
      createdAt:   serverTimestamp(),
    });
    orderId = orderRef.id;
  } catch (err) {
    toast("Could not create order. Please try again.", "error"); return;
  }

  // Update cart session
  if (cartSessionId) {
    await addDoc(collection(db, "cartSessions"), {}).catch(() => {});
  }

  // Launch Paystack popup
  const paystackPK = "pk_live_51a8f2a4d502029c54e9141167aff10daf1e384b";
  const handler = window.PaystackPop?.setup({
    key:       paystackPK,
    email:     buyerInfo.email || `${buyerInfo.phone.replace(/\D/g,"")}@storvix.ng`,
    amount:    Math.round(total * 100), // kobo
    currency:  "NGN",
    ref:       `STORVIX-${orderId}-${Date.now()}`,
    metadata: {
      type:      "order",
      sellerId:  seller.id,
      orderId,
      orderNumber,
      sessionId: cartSessionId || "",
      custom_fields: [
        { display_name: "Store",        variable_name: "store",      value: seller.storeName },
        { display_name: "Order Number", variable_name: "order_num",  value: orderNumber },
        { display_name: "Buyer",        variable_name: "buyer_name", value: buyerInfo.name },
      ],
    },
    callback: (response) => {
      // Payment successful — webhook does the real processing
      showOrderSuccess(orderNumber, response.reference);
      cart = []; updateCartUI(); updateCartSession();
    },
    onClose: () => {
      toast("Payment cancelled. Your order is saved — try again.", "warn");
    },
  });
  handler?.openIframe();
};

// ── Order success ─────────────────────────────────────────────
function showOrderSuccess(orderNumber, ref) {
  document.querySelectorAll(".checkout-step").forEach(s => s.classList.remove("active"));
  const success = document.getElementById("checkoutSuccess");
  if (!success) return;
  success.classList.add("show");

  // WA preview
  const waPreview = document.getElementById("waPreviewMsg");
  if (waPreview) {
    const items = cart.map(c => `${c.name} ×${c.qty}`).join(", ");
    waPreview.innerHTML = `
      Hi ${buyerInfo.name}! 🎉<br><br>
      Your order from <strong>${seller.storeName}</strong> has been confirmed.<br><br>
      📦 Order: <strong>${orderNumber}</strong><br>
      We'll send you a tracking update once shipped.<br><br>
      Thank you for shopping! ❤️`;
  }
}

// ── Testimonials ──────────────────────────────────────────────
function renderTestimonials() {
  if (!canAccess(seller, "testimonials")) return;
  const testimonials = seller.testimonials || [];
  if (!testimonials.length) return;
  const section = document.getElementById("testimonialsSection"); if (!section) return;
  section.style.display = "block";
  document.getElementById("testimonialsGrid").innerHTML = testimonials.map(t => `
    <div class="testimonial-card">
      <div class="testimonial-stars">${"★".repeat(t.rating || 5)}</div>
      <p class="testimonial-text">"${t.text}"</p>
      <div class="testimonial-author">
        <div class="ta-avatar">${t.name?.[0] || "C"}</div>
        <div><div class="ta-name">${t.name}</div><div class="ta-sub">${t.location || ""}</div></div>
      </div>
    </div>`).join("");
}

// ── Footer ────────────────────────────────────────────────────
function renderFooter() {
  const nameEl  = document.getElementById("footerStoreName");
  const aboutEl = document.getElementById("footerAbout");
  const waEl    = document.getElementById("footerWA");
  const urlEl   = document.getElementById("footerUrl");
  if (nameEl)  nameEl.textContent  = seller.storeName;
  if (aboutEl) aboutEl.textContent = seller.about || "";
  if (waEl)    waEl.href           = `https://wa.me/${seller.phone?.replace(/\D/g,"")}`;
  if (urlEl)   urlEl.textContent   = `${seller.slug}.storvix.ng`;

  const social = seller.social || {};
  const ig = document.getElementById("footerIG"); if (ig && social.instagram) { ig.href = `https://instagram.com/${social.instagram.replace("@","")}`; ig.style.display = "flex"; }
  const tt = document.getElementById("footerTT"); if (tt && social.tiktok)    { tt.href = `https://tiktok.com/@${social.tiktok.replace("@","")}`; tt.style.display = "flex"; }
  const tw = document.getElementById("footerTW"); if (tw && social.twitter)   { tw.href = `https://twitter.com/${social.twitter.replace("@","")}`; tw.style.display = "flex"; }
}

// ── Cart session tracking (Plus+) ─────────────────────────────
async function startCartSession() {
  cartSessionId = "cs-" + Date.now().toString(36);
}

async function updateCartSession() {
  if (!cartSessionId || !canAccess(seller, "abandonedCart")) return;
  if (!cart.length) return;
  // Update/create session doc for abandoned cart tracking
  try {
    const { doc, setDoc } = await import("./firebase-config.js");
    await setDoc(doc(db, "cartSessions", cartSessionId), {
      sellerId:    seller.id,
      buyerPhone:  buyerInfo.phone || null,
      buyerName:   buyerInfo.name  || null,
      items:       cart.map(c => ({ name: c.name, qty: c.qty })),
      converted:   false,
      reminderSent:false,
      reachedStep: checkoutStep,
      createdAt:   serverTimestamp(),
    }, { merge: true });
  } catch { /* silent — non-critical */ }
}