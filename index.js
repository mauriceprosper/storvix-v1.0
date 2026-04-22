"use strict";

// ============================================================
//  STORVIX — Firebase Cloud Functions
//  Node 20 · Region: europe-west1
//  Deploy: firebase deploy --only functions
//
//  Before first deploy, set secrets:
//  firebase functions:secrets:set PAYSTACK_SECRET_KEY
//  firebase functions:secrets:set SENDCHAMP_API_KEY
//  firebase functions:secrets:set SHIPBUBBLE_API_KEY
//  firebase functions:secrets:set RESEND_API_KEY
// ============================================================

const { onRequest, onCall, HttpsError }    = require("firebase-functions/v2/https");
const { onDocumentUpdated }                = require("firebase-functions/v2/firestore");
const { onSchedule }                       = require("firebase-functions/v2/scheduler");
const { setGlobalOptions, defineSecret }   = require("firebase-functions/v2");
const admin  = require("firebase-admin");
const axios  = require("axios");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

// ── Global options ───────────────────────────────────────────
setGlobalOptions({ region: "europe-west1", memory: "256MiB", timeoutSeconds: 60 });

// ── Secrets ──────────────────────────────────────────────────
const PAYSTACK_SECRET   = defineSecret("PAYSTACK_SECRET_KEY");
const SENDCHAMP_KEY     = defineSecret("SENDCHAMP_API_KEY");
const SHIPBUBBLE_KEY    = defineSecret("SHIPBUBBLE_API_KEY");
const RESEND_KEY        = defineSecret("RESEND_API_KEY");

// ── Constants ────────────────────────────────────────────────
const SENDCHAMP_BASE  = "https://api.sendchamp.com/api/v1";
const SENDCHAMP_NAME  = "Storvix";
const PAYSTACK_BASE   = "https://api.paystack.co";
const SHIPBUBBLE_BASE = "https://app.shipbubble.com/v1";
const RESEND_BASE     = "https://api.resend.com";
const SUPPORT_WA      = "+2347089510199";
const STORVIX_EMAIL   = "orders@storvix.ng";
const DASHBOARD_URL   = "https://storvix.ng/dashboard.html";
const STORE_BASE_URL  = "https://storvix.ng"; // subdomain base, actual = slug.storvix.ng

// ── Helpers ───────────────────────────────────────────────────

/** Format naira amount */
function fmt(n) {
  const num = Number(n) || 0;
  return "₦" + num.toLocaleString("en-NG", { minimumFractionDigits: 0 });
}

/** Capitalise first letter */
function cap(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/** Get seller document */
async function getSeller(sellerId) {
  const snap = await db.collection("sellers").doc(sellerId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() };
}

/** Get store URL for a seller slug */
function storeUrl(slug) {
  return `https://${slug}.storvix.ng`;
}

/** Check if plan is active */
function isPlanActive(seller) {
  if (!seller.planExpiry) return true; // trial
  return seller.planExpiry.toDate() > new Date();
}

/** Get plan name display */
function planName(plan) {
  const names = { lite: "Lite", basic: "Basic", plus: "Storvix Plus", pro: "Storvix Pro" };
  return names[plan] || cap(plan);
}

/** Check if seller has feature access */
function canAccess(seller, feature) {
  const plan = seller.plan || "lite";
  const access = {
    lite:  { cartTracking: false, abandonedCart: false, globalPayments: false, staffAccounts: 0 },
    basic: { cartTracking: false, abandonedCart: false, globalPayments: false, staffAccounts: 0 },
    plus:  { cartTracking: true,  abandonedCart: true,  globalPayments: true,  staffAccounts: 2 },
    pro:   { cartTracking: true,  abandonedCart: true,  globalPayments: true,  staffAccounts: 5 },
  };
  return access[plan]?.[feature] ?? false;
}

// ── SendChamp: send WhatsApp (SMS fallback) ──────────────────
async function sendWA(apiKey, phone, message) {
  // Normalise phone to international format
  let to = phone.replace(/\s+/g, "").replace(/^0/, "+234");
  if (!to.startsWith("+")) to = "+" + to;

  try {
    await axios.post(
      `${SENDCHAMP_BASE}/whatsapp/message/send`,
      { sender: SENDCHAMP_NAME, message, recipient: to },
      { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" } }
    );
  } catch (waErr) {
    // Fallback to SMS if WhatsApp fails
    console.warn(`WhatsApp failed for ${to}, falling back to SMS:`, waErr.message);
    await axios.post(
      `${SENDCHAMP_BASE}/sms/send`,
      { to, message, sender_name: SENDCHAMP_NAME, route: "dnd" },
      { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" } }
    );
  }
}

// ── Resend: send email ───────────────────────────────────────
async function sendEmail(apiKey, { to, subject, html }) {
  await axios.post(
    `${RESEND_BASE}/emails`,
    { from: STORVIX_EMAIL, to, subject, html },
    { headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" } }
  );
}

// ── Order number generator ───────────────────────────────────
function generateOrderNumber() {
  return "STX-" + Date.now().toString(36).toUpperCase().slice(-6);
}

// ── Short ref generator ──────────────────────────────────────
function shortRef(len = 6) {
  return Math.random().toString(36).substring(2, 2 + len).toUpperCase();
}


// ============================================================
//  1. PAYSTACK WEBHOOK
//  POST /paystackWebhook
//  Handles: charge.success, transfer.success, transfer.failed
// ============================================================
exports.paystackWebhook = onRequest(
  { secrets: [PAYSTACK_SECRET, SENDCHAMP_KEY, RESEND_KEY] },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).send("Method Not Allowed"); return; }

    // ── Verify HMAC-SHA512 signature ─────────────────────────
    const secret    = PAYSTACK_SECRET.value();
    const signature = req.headers["x-paystack-signature"];
    const body      = JSON.stringify(req.body);
    const expected  = crypto.createHmac("sha512", secret).update(body).digest("hex");

    if (signature !== expected) {
      console.error("Invalid Paystack signature");
      res.status(401).send("Unauthorized");
      return;
    }

    const event = req.body.event;
    const data  = req.body.data;

    // ── Route events ─────────────────────────────────────────
    try {
      if (event === "charge.success") {
        await handleChargeSuccess(data);
      } else if (event === "transfer.success") {
        await handleTransferSuccess(data);
      } else if (event === "transfer.failed") {
        await handleTransferFailed(data);
      }
      res.status(200).send("OK");
    } catch (err) {
      console.error("Webhook error:", err);
      res.status(500).send("Internal error");
    }
  }
);

async function handleChargeSuccess(data) {
  const ref = data.reference;

  // Idempotency: skip if already processed
  const processedRef = db.collection("_processedWebhooks").doc(ref);
  const already = await processedRef.get();
  if (already.exists) { console.log("Duplicate webhook, skipping:", ref); return; }
  await processedRef.set({ processedAt: admin.firestore.FieldValue.serverTimestamp() });

  const meta = data.metadata || {};

  // ── Detect payment type ───────────────────────────────────
  if (meta.type === "subscription") {
    await handleSubscriptionPayment(data);
    return;
  }
  if (meta.type === "paymentLink") {
    await handlePaymentLinkSuccess(data);
    return;
  }

  // ── Standard order payment ────────────────────────────────
  const sellerId = meta.sellerId;
  const orderId  = meta.orderId;
  if (!sellerId || !orderId) {
    console.error("Missing sellerId or orderId in metadata:", meta);
    return;
  }

  const orderRef  = db.collection("sellers").doc(sellerId).collection("orders").doc(orderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) { console.error("Order not found:", orderId); return; }

  const order  = orderSnap.data();
  const seller = await getSeller(sellerId);
  if (!seller) { console.error("Seller not found:", sellerId); return; }

  const sendchampKey = SENDCHAMP_KEY.value();
  const resendKey    = RESEND_KEY.value();

  // ── Mark order confirmed ──────────────────────────────────
  const amount      = data.amount / 100; // Paystack amounts are in kobo
  const paystackFee = Math.min(amount * 0.015 + 100, 2000); // Storvix absorbs this
  const creditAmt   = amount - 100; // subtract ₦100 Storvix fee from product total
  const productAmt  = order.subtotal || (amount - 100 - (order.deliveryFee || 0));

  await orderRef.update({
    status:       "confirmed",
    paidAt:       admin.firestore.FieldValue.serverTimestamp(),
    paymentRef:   ref,
    amountPaid:   amount,
  });

  // ── Credit seller wallet ──────────────────────────────────
  const sellerRef = db.collection("sellers").doc(sellerId);
  await db.runTransaction(async (txn) => {
    const sellerDoc = await txn.get(sellerRef);
    const wallet    = sellerDoc.data().wallet || { balance: 0, totalEarned: 0, totalWithdrawn: 0 };
    const credit    = (order.subtotal || 0) + (order.deliveryFee || 0);
    txn.update(sellerRef, {
      "wallet.balance":      (wallet.balance      || 0) + credit,
      "wallet.totalEarned":  (wallet.totalEarned  || 0) + credit,
      lastOrderAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    // Log transaction
    txn.set(sellerRef.collection("transactions").doc(), {
      type:        "credit",
      amount:      credit,
      description: `Order ${order.orderNumber} — ${order.buyer?.name || "Customer"}`,
      orderId,
      createdAt:   admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  // ── Decrement stock per item ──────────────────────────────
  const items = order.items || [];
  const batch = db.batch();
  for (const item of items) {
    if (item.productId) {
      const prodRef = db.collection("sellers").doc(sellerId).collection("products").doc(item.productId);
      batch.update(prodRef, {
        stock: admin.firestore.FieldValue.increment(-(item.qty || 1))
      });
    }
  }
  await batch.commit();

  // ── Low stock check ───────────────────────────────────────
  for (const item of items) {
    if (item.productId) {
      const prodSnap = await db.collection("sellers").doc(sellerId).collection("products").doc(item.productId).get();
      if (prodSnap.exists) {
        const prod      = prodSnap.data();
        const threshold = seller.lowStockThreshold || 3;
        if (prod.stock <= threshold && prod.stock > 0) {
          await sendWA(sendchampKey, seller.phone,
            `⚠️ Low Stock Alert\n\n` +
            `*${prod.name}* in your store *${seller.storeName}* is running low.\n\n` +
            `📦 Only *${prod.stock} unit${prod.stock !== 1 ? "s" : ""}* remaining.\n\n` +
            `Update your stock now:\n${DASHBOARD_URL}`
          ).catch(e => console.error("Low stock WA failed:", e.message));
        }
      }
    }
  }

  // ── First sale milestone check ────────────────────────────
  const ordersSnap = await db.collection("sellers").doc(sellerId).collection("orders")
    .where("status", "!=", "cancelled").limit(2).get();
  if (ordersSnap.size === 1) {
    await sendWA(sendchampKey, seller.phone,
      `🎉 You made your first sale!\n\n` +
      `Congratulations *${seller.storeName}*! Your first order just came in. This is just the beginning.\n\n` +
      `💰 *${fmt(creditAmt)}* is now in your Storvix wallet.\n\n` +
      `Log in to manage your orders:\n${DASHBOARD_URL}\n\n` +
      `⚡ Team Storvix`
    ).catch(e => console.error("First sale WA failed:", e.message));
  }

  // ── Item summary string ───────────────────────────────────
  const itemSummary = items.map(i => `${i.name} x${i.qty || 1}`).join(", ");

  // ── B1: WhatsApp to buyer ─────────────────────────────────
  const buyerPhone = order.buyer?.phone;
  const buyerName  = order.buyer?.name || "Customer";
  if (buyerPhone) {
    await sendWA(sendchampKey, buyerPhone,
      `Hi ${buyerName}! 🎉\n\n` +
      `Your order from *${seller.storeName}* has been confirmed.\n\n` +
      `📦 Order: *${order.orderNumber}*\n` +
      `💰 Total: *${fmt(amount)}*\n` +
      `🛍️ Items: ${itemSummary}\n\n` +
      `We'll send you a tracking update once your order is on the way.\n\n` +
      `Questions? WhatsApp the store: ${seller.phone}\n` +
      `Thank you for shopping! ❤️`
    ).catch(e => console.error("Buyer WA B1 failed:", e.message));
  }

  // ── S1: WhatsApp to seller ────────────────────────────────
  await sendWA(sendchampKey, seller.phone,
    `🛍️ New Order! 💰\n\n` +
    `*${buyerName}* just placed an order on *${seller.storeName}*!\n\n` +
    `📦 Order: *${order.orderNumber}*\n` +
    `🛒 Items: ${itemSummary}\n` +
    `💰 Amount: *${fmt(order.subtotal + (order.deliveryFee || 0))}*\n\n` +
    `Log in to confirm and arrange delivery:\n${DASHBOARD_URL}`
  ).catch(e => console.error("Seller WA S1 failed:", e.message));

  // ── Order confirmation email to buyer ─────────────────────
  if (order.buyer?.email) {
    const itemRows = items.map(i =>
      `<tr><td style="padding:8px 0;border-bottom:1px solid #E8E6E0">${i.name} (${i.size || ""}${i.colour ? " · " + i.colour : ""})</td><td style="padding:8px 0;border-bottom:1px solid #E8E6E0;text-align:right">x${i.qty || 1}</td><td style="padding:8px 0;border-bottom:1px solid #E8E6E0;text-align:right;font-weight:700">${fmt(i.price * (i.qty || 1))}</td></tr>`
    ).join("");

    await sendEmail(resendKey, {
      to:      order.buyer.email,
      subject: `Order Confirmed — ${order.orderNumber} · ${seller.storeName}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;background:#FAF9F7;padding:20px">
          <div style="background:#0E0E0E;padding:24px 28px;border-radius:10px 10px 0 0;text-align:center">
            <h1 style="color:#fff;font-size:22px;margin:0">${seller.storeName}</h1>
            <p style="color:#888;font-size:13px;margin:6px 0 0">Powered by Storvix</p>
          </div>
          <div style="background:#fff;padding:28px;border:1px solid #E8E6E0;border-top:none">
            <h2 style="font-size:20px;margin:0 0 6px">Your order is confirmed! 🎉</h2>
            <p style="color:#6B6B6B;margin:0 0 20px">Hi ${buyerName}, thanks for your purchase.</p>
            <table style="width:100%;font-size:14px">
              <tr style="background:#F5F4F1">
                <th style="padding:8px;text-align:left">Item</th>
                <th style="padding:8px;text-align:right">Qty</th>
                <th style="padding:8px;text-align:right">Price</th>
              </tr>
              ${itemRows}
            </table>
            <table style="width:100%;font-size:14px;margin-top:10px">
              <tr><td style="padding:5px 0;color:#6B6B6B">Subtotal</td><td style="text-align:right">${fmt(order.subtotal)}</td></tr>
              <tr><td style="padding:5px 0;color:#6B6B6B">Delivery</td><td style="text-align:right">${fmt(order.deliveryFee || 0)}</td></tr>
              <tr><td style="padding:5px 0;color:#6B6B6B">VAT + Paystack</td><td style="text-align:right">₦100</td></tr>
              <tr style="border-top:2px solid #E8E6E0"><td style="padding:10px 0 5px;font-weight:700">Total</td><td style="text-align:right;font-weight:700;font-size:16px">${fmt(amount)}</td></tr>
            </table>
            <div style="background:#F5F4F1;border-radius:8px;padding:14px;margin-top:20px;font-size:13px">
              <strong>Delivery to:</strong><br>
              ${order.address?.street || ""}, ${order.address?.city || ""}, ${order.address?.state || ""}
            </div>
            <p style="font-size:13px;color:#6B6B6B;margin-top:20px">
              For enquiries, contact the store on WhatsApp: <a href="https://wa.me/${seller.phone?.replace(/\D/g, "")}" style="color:#1B6EF5">${seller.phone}</a>
            </p>
          </div>
          <div style="text-align:center;padding:14px;font-size:12px;color:#A0A0B8">
            Order ${order.orderNumber} · <a href="https://storvix.ng" style="color:#1B6EF5">storvix.ng</a>
          </div>
        </div>
      `
    }).catch(e => console.error("Order email failed:", e.message));
  }

  // ── Mark cart session used (to prevent abandoned cart WA) ─
  if (meta.sessionId) {
    await db.collection("cartSessions").doc(meta.sessionId).update({ converted: true }).catch(() => {});
  }
}

async function handleSubscriptionPayment(data) {
  const meta     = data.metadata || {};
  const sellerId = meta.sellerId;
  const plan     = meta.plan;
  if (!sellerId || !plan) return;

  const expiry = new Date();
  expiry.setMonth(expiry.getMonth() + (meta.annual ? 12 : 1));

  await db.collection("sellers").doc(sellerId).update({
    plan,
    planStatus:            "active",
    planExpiry:            admin.firestore.Timestamp.fromDate(expiry),
    paystackCustomerCode:  data.customer?.customer_code || "",
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const seller = await getSeller(sellerId);
  if (!seller) return;
  const sendchampKey = SENDCHAMP_KEY.value();

  // S8: Store back online
  await sendWA(sendchampKey, seller.phone,
    `✅ Your store is back online!\n\n` +
    `Payment confirmed. *${seller.storeName}* is now live again at ${storeUrl(seller.slug)}\n\n` +
    `Thank you for continuing with Storvix. Keep selling! ⚡`
  ).catch(e => console.error("S8 WA failed:", e.message));
}

async function handlePaymentLinkSuccess(data) {
  const meta   = data.metadata || {};
  const linkId = meta.linkId;
  const sellerId = meta.sellerId;
  if (!linkId || !sellerId) return;

  const linkRef  = db.collection("sellers").doc(sellerId).collection("paymentLinks").doc(linkId);
  const linkSnap = await linkRef.get();
  if (!linkSnap.exists) return;
  const link = linkSnap.data();

  if (link.oneTime) await linkRef.update({ used: true });

  const amount   = data.amount / 100;
  const buyerName = data.metadata?.buyerName || "Customer";
  const buyerPhone = data.metadata?.buyerPhone;
  const sendchampKey = SENDCHAMP_KEY.value();
  const seller = await getSeller(sellerId);

  // Credit seller wallet
  await db.runTransaction(async (txn) => {
    const sRef = db.collection("sellers").doc(sellerId);
    const sDoc = await txn.get(sRef);
    const w    = sDoc.data().wallet || { balance: 0, totalEarned: 0 };
    txn.update(sRef, {
      "wallet.balance":     (w.balance     || 0) + amount - 100,
      "wallet.totalEarned": (w.totalEarned || 0) + amount - 100,
    });
    txn.set(sRef.collection("transactions").doc(), {
      type: "credit", amount: amount - 100,
      description: `Payment link — ${link.description || "Custom payment"}`,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  // S1 to seller
  if (seller) {
    await sendWA(sendchampKey, seller.phone,
      `💳 Payment Link Paid!\n\n*${buyerName}* paid *${fmt(amount)}* via your payment link.\n📋 For: ${link.description || "Custom payment"}\n\n${DASHBOARD_URL}`
    ).catch(() => {});
  }

  // B5 to buyer
  if (buyerPhone) {
    await sendWA(sendchampKey, buyerPhone,
      `Payment Received! 🎉\n\nHi ${buyerName}, your payment of *${fmt(amount)}* to *${seller?.storeName || "the store"}* was successful.\n\n📋 For: ${link.description || "Custom payment"}\n\nThank you!`
    ).catch(() => {});
  }
}

async function handleTransferSuccess(data) {
  const reason     = data.reason || "";
  const sellerId   = reason.split(":")[1];
  const withdrawId = reason.split(":")[2];
  if (!sellerId) return;

  const seller = await getSeller(sellerId);
  if (!seller) return;
  const sendchampKey = SENDCHAMP_KEY.value();
  const resendKey    = RESEND_KEY.value();
  const amount       = data.amount / 100;
  const netAmount    = amount - 100; // ₦100 withdrawal fee

  // Mark withdrawal as paid
  if (withdrawId) {
    await db.collection("withdrawals").doc(withdrawId).update({
      status: "paid",
      paidAt: admin.firestore.FieldValue.serverTimestamp(),
      transferCode: data.transfer_code || "",
    }).catch(() => {});
  }

  // S3: Payout processed WA
  await sendWA(sendchampKey, seller.phone,
    `💸 Payout Sent!\n\n` +
    `Your withdrawal from *${seller.storeName}* has been processed.\n\n` +
    `💰 Amount: *${fmt(netAmount)}* (after ₦100 fee)\n` +
    `🏦 Bank: ${seller.bank?.bankName || "Your bank"}  ·  Acct: ${seller.bank?.accountNumber || ""}\n\n` +
    `Funds should arrive within minutes. If not received in 24 hours, contact us: ${SUPPORT_WA}`
  ).catch(e => console.error("S3 WA failed:", e.message));

  // Payout email
  if (seller.email) {
    await sendEmail(resendKey, {
      to:      seller.email,
      subject: `Payout of ${fmt(netAmount)} Processed — Storvix`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:20px">
          <h2 style="color:#15803D">Payout Sent 💸</h2>
          <p>Hi ${seller.ownerName || seller.storeName},</p>
          <p>Your withdrawal has been processed successfully.</p>
          <table style="width:100%;font-size:14px;margin:20px 0">
            <tr><td style="padding:7px 0;color:#6B6B6B">Amount requested</td><td style="text-align:right">${fmt(amount)}</td></tr>
            <tr><td style="padding:7px 0;color:#6B6B6B">Withdrawal fee</td><td style="text-align:right">-₦100</td></tr>
            <tr style="border-top:2px solid #E8E6E0"><td style="padding:10px 0;font-weight:700">Net transferred</td><td style="text-align:right;font-weight:700">${fmt(netAmount)}</td></tr>
            <tr><td style="padding:5px 0;color:#6B6B6B">Bank</td><td style="text-align:right">${seller.bank?.bankName || ""}</td></tr>
            <tr><td style="padding:5px 0;color:#6B6B6B">Account</td><td style="text-align:right">${seller.bank?.accountNumber || ""}</td></tr>
          </table>
          <p style="font-size:13px;color:#6B6B6B">Funds arrive within minutes. Contact us at <a href="mailto:usestorvix@gmail.com">usestorvix@gmail.com</a> if not received in 24 hours.</p>
        </div>
      `
    }).catch(e => console.error("Payout email failed:", e.message));
  }
}

async function handleTransferFailed(data) {
  const reason   = data.reason || "";
  const sellerId = reason.split(":")[1];
  if (!sellerId) return;

  const seller = await getSeller(sellerId);
  if (!seller) return;
  const sendchampKey = SENDCHAMP_KEY.value();
  const amount       = data.amount / 100;

  // Refund wallet
  await db.collection("sellers").doc(sellerId).update({
    "wallet.balance": admin.firestore.FieldValue.increment(amount),
  });

  // S4: Payout failed WA
  await sendWA(sendchampKey, seller.phone,
    `⚠️ Payout Failed\n\n` +
    `Your withdrawal of *${fmt(amount)}* from *${seller.storeName}* could not be processed.\n` +
    `🏦 Bank: ${seller.bank?.bankName || "Your bank"}\n\n` +
    `Your wallet has been refunded. Please check your bank details in the dashboard and try again.\n\n` +
    `Need help? Contact us: ${SUPPORT_WA}`
  ).catch(e => console.error("S4 WA failed:", e.message));
}


// ============================================================
//  2. SUBSCRIPTION WEBHOOK
//  POST /subscriptionWebhook
//  Handles Paystack subscription lifecycle events
// ============================================================
exports.subscriptionWebhook = onRequest(
  { secrets: [PAYSTACK_SECRET, SENDCHAMP_KEY] },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).send("Method Not Allowed"); return; }

    const secret    = PAYSTACK_SECRET.value();
    const signature = req.headers["x-paystack-signature"];
    const body      = JSON.stringify(req.body);
    const expected  = crypto.createHmac("sha512", secret).update(body).digest("hex");
    if (signature !== expected) { res.status(401).send("Unauthorized"); return; }

    const event = req.body.event;
    const data  = req.body.data;

    try {
      const meta     = data?.metadata || {};
      const sellerId = meta.sellerId || data?.customer?.metadata?.sellerId;
      if (!sellerId) { res.status(200).send("OK"); return; }

      const seller = await getSeller(sellerId);
      if (!seller) { res.status(200).send("OK"); return; }

      const sendchampKey = SENDCHAMP_KEY.value();

      if (event === "invoice.payment_failed" || event === "subscription.not_renew") {
        // Start grace period
        const graceEnd = new Date();
        graceEnd.setDate(graceEnd.getDate() + 3);
        await db.collection("sellers").doc(sellerId).update({
          planStatus:   "grace",
          graceEndDate: admin.firestore.Timestamp.fromDate(graceEnd),
          updatedAt:    admin.firestore.FieldValue.serverTimestamp(),
        });

        // S6: Day 1 grace warning
        const plan = seller.plan || "lite";
        await sendWA(sendchampKey, seller.phone,
          `⚠️ Action Required — Payment Failed\n\n` +
          `Hi, we couldn't process your *${planName(plan)}* subscription payment for *${seller.storeName}*.\n\n` +
          `💳 Please update your payment details.\n\n` +
          `Your store is still live for 3 days. Update now:\n${DASHBOARD_URL}`
        ).catch(e => console.error("S6 WA failed:", e.message));

      } else if (event === "customer.subscription.disable") {
        await db.collection("sellers").doc(sellerId).update({
          planStatus: "expired",
          updatedAt:  admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      res.status(200).send("OK");
    } catch (err) {
      console.error("Subscription webhook error:", err);
      res.status(500).send("Error");
    }
  }
);


// ============================================================
//  3. ON ORDER STATUS CHANGE (Firestore Trigger)
//  Fires when seller updates order status in dashboard
// ============================================================
exports.onOrderStatusChange = onDocumentUpdated(
  { document: "sellers/{sellerId}/orders/{orderId}", secrets: [SENDCHAMP_KEY] },
  async (event) => {
    const before = event.data.before.data();
    const after  = event.data.after.data();

    if (before.status === after.status) return; // No status change

    const sellerId = event.params.sellerId;
    const orderId  = event.params.orderId;
    const newStatus = after.status;
    const sendchampKey = SENDCHAMP_KEY.value();

    const seller    = await getSeller(sellerId);
    const buyerPhone = after.buyer?.phone;
    const buyerName  = after.buyer?.name || "Customer";
    const orderNum   = after.orderNumber;

    if (!buyerPhone || !seller) return;

    // ── B2: Shipped ──────────────────────────────────────────
    if (newStatus === "shipped") {
      const trackingLink = after.trackingLink || "Contact the store for tracking info";
      await sendWA(sendchampKey, buyerPhone,
        `📦 Your order is on the way!\n\n` +
        `Hi ${buyerName}, your order from *${seller.storeName}* has been shipped.\n\n` +
        `🔍 Track your delivery: ${trackingLink}\n` +
        `📋 Order: *${orderNum}*\n\n` +
        `For any questions, contact the store: ${seller.phone}`
      ).catch(e => console.error("B2 WA failed:", e.message));
    }

    // ── B3: Delivered ────────────────────────────────────────
    else if (newStatus === "delivered") {
      await sendWA(sendchampKey, buyerPhone,
        `✅ Order Delivered!\n\n` +
        `Hi ${buyerName}, we hope you received your order from *${seller.storeName}*.\n` +
        `📋 Order: *${orderNum}*\n\n` +
        `Enjoy your purchase! If anything isn't right, contact the store: ${seller.phone} 🎉`
      ).catch(e => console.error("B3 WA failed:", e.message));

      // Schedule review request in 24 hours by writing a Firestore doc
      // The reviewRequestScheduler picks this up daily
      await db.collection("pendingReviewRequests").add({
        sellerId, orderId, buyerPhone, buyerName,
        storeName:   seller.storeName,
        storeUrl:    storeUrl(seller.slug),
        items:       (after.items || []).map(i => i.name).join(", "),
        scheduledAt: admin.firestore.Timestamp.fromDate(
          new Date(Date.now() + 24 * 60 * 60 * 1000)
        ),
        sent: false,
      });
    }

    // ── B4: Cancelled ────────────────────────────────────────
    else if (newStatus === "cancelled") {
      await sendWA(sendchampKey, buyerPhone,
        `Order Cancelled\n\n` +
        `Hi ${buyerName}, your order *${orderNum}* from *${seller.storeName}* has been cancelled.\n\n` +
        `If a payment was made, a refund will be processed. Please contact the store for details:\n${seller.phone}\n\n` +
        `We're sorry for the inconvenience.`
      ).catch(e => console.error("B4 WA failed:", e.message));
    }
  }
);


// ============================================================
//  4. GET DELIVERY RATES (Callable)
//  Called from buyer checkout to fetch Shipbubble rates
// ============================================================
exports.getDeliveryRates = onCall(
  { secrets: [SHIPBUBBLE_KEY] },
  async (request) => {
    const { sellerId, address, items } = request.data;
    if (!sellerId || !address) throw new HttpsError("invalid-argument", "Missing required fields");

    const seller = await getSeller(sellerId);
    if (!seller) throw new HttpsError("not-found", "Seller not found");

    const apiKey = SHIPBUBBLE_KEY.value();

    // Calculate total weight (default 0.5kg per item if not set)
    const totalWeight = items?.reduce((sum, item) => sum + ((item.weight || 0.5) * (item.qty || 1)), 0) || 0.5;

    try {
      const resp = await axios.post(
        `${SHIPBUBBLE_BASE}/shipping/fetch-rates`,
        {
          api_key:           apiKey,
          sender_address_code: seller.pickupAddressCode || null,
          receiver_details: {
            name:    address.name || "Buyer",
            email:   address.email || "",
            phone:   address.phone || "",
            address: address.street || "",
            city:    address.city || "",
            state:   address.state || "Lagos",
            country: "NG",
          },
          package_details: {
            name:   "Storvix Order",
            weight: totalWeight,
            length: 30, breadth: 20, height: 10,
          },
        },
        { headers: { "api-key": apiKey, "Content-Type": "application/json" }, timeout: 15000 }
      );

      const rates = resp.data?.data?.rates || [];
      return {
        success: true,
        rates: rates.map(r => ({
          courier:       r.courier_name || r.name,
          service:       r.service_type || "",
          price:         Math.round(r.total || r.rate || 0),
          eta:           r.delivery_eta || r.estimated_days || "3-5 days",
          pickupDate:    r.pickup_date || "",
          courierId:     r.courier_id || r.id || "",
        })).filter(r => r.price > 0),
      };
    } catch (err) {
      console.error("Shipbubble rates error:", err.response?.data || err.message);
      // Return hardcoded fallback rates so checkout never blocks
      return {
        success: true,
        fallback: true,
        rates: [
          { courier: "GIG Logistics",    service: "Standard", price: 2500, eta: "1-3 days",  courierId: "gig"     },
          { courier: "Kwik Delivery",    service: "Express",  price: 3500, eta: "Same day",  courierId: "kwik"    },
          { courier: "Sendbox Delivery", service: "Standard", price: 2000, eta: "2-4 days",  courierId: "sendbox" },
        ],
      };
    }
  }
);


// ============================================================
//  5. VERIFY BANK ACCOUNT (Callable)
//  Called from onboarding step 4 — Paystack Resolve API
// ============================================================
exports.verifyBankAccount = onCall(
  { secrets: [PAYSTACK_SECRET] },
  async (request) => {
    const { accountNumber, bankCode } = request.data;
    if (!accountNumber || !bankCode) throw new HttpsError("invalid-argument", "accountNumber and bankCode required");
    if (accountNumber.length !== 10) throw new HttpsError("invalid-argument", "Account number must be 10 digits");

    const secret = PAYSTACK_SECRET.value();
    try {
      const resp = await axios.get(
        `${PAYSTACK_BASE}/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`,
        { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 }
      );
      if (!resp.data?.status) throw new Error("Paystack returned unsuccessful");
      return {
        success:     true,
        accountName: resp.data.data.account_name,
        accountNumber: resp.data.data.account_number,
      };
    } catch (err) {
      const msg = err.response?.data?.message || err.message;
      throw new HttpsError("invalid-argument", "Could not verify account: " + msg);
    }
  }
);


// ============================================================
//  6. PROCESS PAYOUT (Callable — Admin only)
//  Initiates Paystack Transfer to seller bank account
// ============================================================
exports.processPayout = onCall(
  { secrets: [PAYSTACK_SECRET] },
  async (request) => {
    // Verify caller is admin
    const email = request.auth?.token?.email;
    const admins = ["usestorvix@gmail.com", "mauriceprosper1@gmail.com"];
    if (!admins.includes(email)) throw new HttpsError("permission-denied", "Admin only");

    const { withdrawalId, sellerId } = request.data;
    if (!withdrawalId || !sellerId) throw new HttpsError("invalid-argument", "Missing fields");

    const wSnap = await db.collection("withdrawals").doc(withdrawalId).get();
    if (!wSnap.exists) throw new HttpsError("not-found", "Withdrawal not found");
    const w = wSnap.data();
    if (w.status !== "pending") throw new HttpsError("failed-precondition", "Withdrawal already processed");

    const seller = await getSeller(sellerId);
    if (!seller?.bank?.accountNumber) throw new HttpsError("not-found", "Seller bank details missing");

    const secret    = PAYSTACK_SECRET.value();
    const netAmount = (w.amount - 100) * 100; // in kobo, minus ₦100 fee

    try {
      // Step 1: Create transfer recipient
      const recipResp = await axios.post(
        `${PAYSTACK_BASE}/transferrecipient`,
        {
          type:           "nuban",
          name:           seller.bank.accountName,
          account_number: seller.bank.accountNumber,
          bank_code:      seller.bank.bankCode,
          currency:       "NGN",
        },
        { headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" } }
      );
      const recipCode = recipResp.data.data.recipient_code;

      // Step 2: Initiate transfer
      const transferResp = await axios.post(
        `${PAYSTACK_BASE}/transfer`,
        {
          source:    "balance",
          amount:    netAmount,
          recipient: recipCode,
          reason:    `STORVIX_PAYOUT:${sellerId}:${withdrawalId}`,
        },
        { headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" } }
      );

      const transferCode = transferResp.data.data.transfer_code;

      // Mark withdrawal processing
      await db.collection("withdrawals").doc(withdrawalId).update({
        status:       "processing",
        transferCode,
        processedAt:  admin.firestore.FieldValue.serverTimestamp(),
        processedBy:  email,
      });

      return { success: true, transferCode };
    } catch (err) {
      console.error("Payout error:", err.response?.data || err.message);
      throw new HttpsError("internal", "Transfer failed: " + (err.response?.data?.message || err.message));
    }
  }
);


// ============================================================
//  7. SEND NOTIFICATION (Callable)
//  Send a custom WhatsApp message to a specific number
// ============================================================
exports.sendNotification = onCall(
  { secrets: [SENDCHAMP_KEY] },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Login required");

    const { phone, message, sellerId } = request.data;
    if (!phone || !message) throw new HttpsError("invalid-argument", "phone and message required");

    // Verify caller owns this seller account or is admin
    const email   = request.auth?.token?.email;
    const admins  = ["usestorvix@gmail.com", "mauriceprosper1@gmail.com"];
    if (sellerId && !admins.includes(email)) {
      const seller = await getSeller(sellerId);
      if (seller?.ownerId !== uid) throw new HttpsError("permission-denied", "Forbidden");
    }

    const sendchampKey = SENDCHAMP_KEY.value();
    await sendWA(sendchampKey, phone, message);
    return { success: true };
  }
);


// ============================================================
//  8. CREATE PAYMENT LINK (Callable)
//  Seller creates a custom payment link — Basic+ only
// ============================================================
exports.createPaymentLink = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Login required");

  const { sellerId, description, amount, oneTime = true, expiryDays } = request.data;
  if (!sellerId || !description || !amount) throw new HttpsError("invalid-argument", "Missing required fields");

  const seller = await getSeller(sellerId);
  if (!seller) throw new HttpsError("not-found", "Seller not found");
  if (seller.ownerId !== uid) throw new HttpsError("permission-denied", "Forbidden");

  const plan = seller.plan || "lite";
  if (plan === "lite") throw new HttpsError("failed-precondition", "Upgrade to Basic or above to use payment links");

  const ref     = shortRef(7);
  const expiry  = expiryDays ? admin.firestore.Timestamp.fromDate(
    new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000)
  ) : null;

  await db.collection("sellers").doc(sellerId).collection("paymentLinks").add({
    ref, description, amount, oneTime,
    expiry:    expiry,
    used:      false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    createdBy: uid,
  });

  return {
    success: true,
    ref,
    url: `https://storvix.ng/pay?ref=${ref}`,
  };
});


// ============================================================
//  9. GENERATE INVOICE (Callable)
//  Returns invoice data structure for invoice.html rendering
// ============================================================
exports.generateInvoice = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Login required");

  const { sellerId, invoiceData } = request.data;
  if (!sellerId || !invoiceData) throw new HttpsError("invalid-argument", "Missing fields");

  const seller = await getSeller(sellerId);
  if (!seller) throw new HttpsError("not-found", "Seller not found");
  if (seller.ownerId !== uid) throw new HttpsError("permission-denied", "Forbidden");

  const plan = seller.plan || "lite";
  if (plan === "lite") throw new HttpsError("failed-precondition", "Upgrade to Basic or above to use invoices");

  const invoiceNumber = "INV-" + Date.now().toString(36).toUpperCase();
  const subtotal      = invoiceData.items?.reduce((s, i) => s + (i.price * i.qty), 0) || 0;

  const invoice = {
    invoiceNumber,
    issueDate:    new Date().toISOString().split("T")[0],
    dueDate:      invoiceData.dueDate || "",
    seller: {
      name:    seller.storeName,
      phone:   seller.phone,
      email:   seller.email || "",
      address: seller.city || "",
      logoUrl: seller.logoUrl || "",
    },
    buyer: invoiceData.buyer || {},
    items: invoiceData.items || [],
    subtotal,
    tax:     invoiceData.tax || 0,
    total:   subtotal + (invoiceData.tax || 0),
    notes:   invoiceData.notes || "",
    whiteLabel: ["plus", "pro"].includes(plan),
  };

  // Save invoice
  const docRef = await db.collection("sellers").doc(sellerId).collection("invoices").add({
    ...invoice, createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { success: true, invoiceId: docRef.id, invoice };
});


// ============================================================
//  10. GRACE PERIOD SCHEDULER
//  Runs daily at 8 AM — checks expired plans
// ============================================================
exports.gracePeriodScheduler = onSchedule(
  { schedule: "every day 08:00", timeZone: "Africa/Lagos", secrets: [SENDCHAMP_KEY] },
  async () => {
    const now         = new Date();
    const sendchampKey = SENDCHAMP_KEY.value();

    // Find sellers with expired plans
    const snap = await db.collection("sellers")
      .where("planStatus", "in", ["grace", "active"])
      .get();

    for (const doc of snap.docs) {
      const seller = { id: doc.id, ...doc.data() };
      if (!seller.planExpiry) continue;

      const expiry   = seller.planExpiry.toDate();
      const diffMs   = now - expiry;
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      if (diffMs <= 0) continue; // Not expired yet

      const plan = planName(seller.plan || "lite");

      if (diffDays === 0 || (diffDays < 1 && seller.planStatus !== "grace")) {
        // Start grace period
        const graceEnd = new Date(expiry);
        graceEnd.setDate(graceEnd.getDate() + 3);
        await doc.ref.update({ planStatus: "grace", graceEndDate: admin.firestore.Timestamp.fromDate(graceEnd) });

        // S6: Day 1 warning
        await sendWA(sendchampKey, seller.phone,
          `⚠️ Action Required — Payment Failed\n\n` +
          `Hi, we couldn't process your *${plan}* subscription payment for *${seller.storeName}*.\n\n` +
          `Your store is still live for 3 days. Please update your payment to avoid disruption.\n\n` +
          `Update now: ${DASHBOARD_URL}`
        ).catch(e => console.error("Grace day 1 WA failed:", e.message));

      } else if (diffDays === 2) {
        // S7: Day 3 final warning
        await sendWA(sendchampKey, seller.phone,
          `🔴 Final Warning — Store Going Offline Tomorrow\n\n` +
          `Hi, your *${plan}* subscription for *${seller.storeName}* is still unpaid.\n\n` +
          `Your storefront will go offline in 24 hours if payment is not made.\n` +
          `Your dashboard will remain accessible.\n\n` +
          `Pay now to keep your store live: ${DASHBOARD_URL}\n` +
          `Need help? ${SUPPORT_WA}`
        ).catch(e => console.error("Grace day 3 WA failed:", e.message));

      } else if (diffDays >= 3 && seller.planStatus !== "expired") {
        // Expire the seller — storefront shows "Store Not Available"
        await doc.ref.update({ planStatus: "expired" });
        console.log(`Seller ${seller.storeName} (${seller.id}) plan expired`);
      }
    }

    console.log("Grace period scheduler complete");
  }
);


// ============================================================
//  11. ABANDONED CART CHECKER
//  Runs every 2 hours — Plus+ sellers only
// ============================================================
exports.abandonedCartChecker = onSchedule(
  { schedule: "every 2 hours", timeZone: "Africa/Lagos", secrets: [SENDCHAMP_KEY] },
  async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const sendchampKey = SENDCHAMP_KEY.value();

    const snap = await db.collection("cartSessions")
      .where("converted",     "==", false)
      .where("reminderSent",  "==", false)
      .where("createdAt",     "<=", admin.firestore.Timestamp.fromDate(twoHoursAgo))
      .where("reachedStep",   ">=", 2) // reached checkout step 2
      .limit(50)
      .get();

    for (const doc of snap.docs) {
      const session = doc.data();
      const seller  = await getSeller(session.sellerId);

      // Only fire for Plus+ sellers
      if (!seller || !canAccess(seller, "abandonedCart")) continue;

      const buyerPhone = session.buyerPhone;
      const buyerName  = session.buyerName || "there";
      const itemsSummary = (session.items || []).map(i => `${i.name} x${i.qty}`).join(", ");
      const url        = storeUrl(seller.slug);

      await sendWA(sendchampKey, buyerPhone,
        `Hey ${buyerName} 👋\n\n` +
        `You left something behind at *${seller.storeName}*!\n\n` +
        `🛒 ${itemsSummary}\n\n` +
        `Your cart is still waiting. Complete your order here:\n${url}\n\n` +
        `Stock is limited — grab yours before it's gone! 🏃`
      ).catch(e => console.error(`Abandoned cart WA failed for ${doc.id}:`, e.message));

      // Mark reminder sent
      await doc.ref.update({ reminderSent: true });
    }

    console.log(`Abandoned cart checker done. Processed ${snap.size} sessions.`);
  }
);


// ============================================================
//  12. REVIEW REQUEST SCHEDULER
//  Runs daily at 9 AM — fires 24h after delivery
// ============================================================
exports.reviewRequestScheduler = onSchedule(
  { schedule: "every day 09:00", timeZone: "Africa/Lagos", secrets: [SENDCHAMP_KEY] },
  async () => {
    const now          = admin.firestore.Timestamp.fromDate(new Date());
    const sendchampKey = SENDCHAMP_KEY.value();

    const snap = await db.collection("pendingReviewRequests")
      .where("sent",        "==", false)
      .where("scheduledAt", "<=", now)
      .limit(50)
      .get();

    for (const doc of snap.docs) {
      const req = doc.data();
      const reviewLink = `${storeUrl(req.slug || "storvix")}?review=1`;

      await sendWA(sendchampKey, req.buyerPhone,
        `How was your order? ⭐\n\n` +
        `Hi ${req.buyerName || "there"}, we hope you're loving your purchase from *${req.storeName}*.\n\n` +
        `🛍️ ${req.items || "Your recent order"}\n\n` +
        `It would mean a lot to leave a quick review:\n${req.storeUrl}\n\n` +
        `It only takes 30 seconds and helps the store grow. Thank you! 🙏`
      ).catch(e => console.error(`B7 review WA failed for ${doc.id}:`, e.message));

      await doc.ref.update({ sent: true, sentAt: admin.firestore.FieldValue.serverTimestamp() });
    }

    console.log(`Review scheduler done. Sent ${snap.size} review requests.`);
  }
);


// ============================================================
//  13. RENEWAL REMINDER SCHEDULER
//  Runs daily at 10 AM — fires 3 days before renewal
// ============================================================
exports.renewalReminderScheduler = onSchedule(
  { schedule: "every day 10:00", timeZone: "Africa/Lagos", secrets: [SENDCHAMP_KEY] },
  async () => {
    const sendchampKey = SENDCHAMP_KEY.value();

    // Find sellers whose plan expires in exactly 3 days
    const in3Days = new Date();
    in3Days.setDate(in3Days.getDate() + 3);
    const dayStart = new Date(in3Days); dayStart.setHours(0,0,0,0);
    const dayEnd   = new Date(in3Days); dayEnd.setHours(23,59,59,999);

    const snap = await db.collection("sellers")
      .where("planStatus", "==", "active")
      .where("planExpiry", ">=", admin.firestore.Timestamp.fromDate(dayStart))
      .where("planExpiry", "<=", admin.firestore.Timestamp.fromDate(dayEnd))
      .get();

    const planPrices = { lite: "₦2,100", basic: "₦4,850", plus: "₦9,800", pro: "₦15,600" };

    for (const doc of snap.docs) {
      const seller  = { id: doc.id, ...doc.data() };
      const plan    = seller.plan || "lite";
      const expiry  = seller.planExpiry.toDate().toLocaleDateString("en-NG", { day:"numeric", month:"long", year:"numeric" });
      const amount  = planPrices[plan] || "";

      // S5: Renewal reminder
      await sendWA(sendchampKey, seller.phone,
        `⚡ Subscription Renewal Coming Up\n\n` +
        `Hi! Your *${planName(plan)}* plan for *${seller.storeName}* renews on *${expiry}*.\n\n` +
        `💳 Amount: *${amount}/month*\n\n` +
        `Ensure your card is funded to avoid any disruption to your store.\n\n` +
        `Manage your subscription: ${DASHBOARD_URL}`
      ).catch(e => console.error(`S5 renewal WA failed for ${seller.id}:`, e.message));
    }

    console.log(`Renewal reminder done. Sent ${snap.size} reminders.`);
  }
);


// ============================================================
//  14. GET WEBHOOK URL (Callable — Admin only)
//  Returns webhook URL for Paystack dashboard setup
// ============================================================
exports.getWebhookUrl = onCall(async (request) => {
  const email  = request.auth?.token?.email;
  const admins = ["usestorvix@gmail.com", "mauriceprosper1@gmail.com"];
  if (!admins.includes(email)) throw new HttpsError("permission-denied", "Admin only");

  return {
    paystackWebhook:      "https://europe-west1-storvix-95bc8.cloudfunctions.net/paystackWebhook",
    subscriptionWebhook:  "https://europe-west1-storvix-95bc8.cloudfunctions.net/subscriptionWebhook",
  };
});