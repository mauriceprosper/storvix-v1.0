// ============================================================
//  STORVIX — Railway Express Server  (server.js)
//  Handles *.storvix.ng subdomain routing.
//  Every seller store is served from: slug.storvix.ng
//
//  Deploy to: storvix-v10-production.up.railway.app
//  DNS: *.storvix.ng → A record → Railway IP
//
//  Install: npm install express
//  Start:   node server.js
// ============================================================

const express = require("express");
const path    = require("path");
const fs      = require("fs");

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Static files directory ────────────────────────────────────
// In production, point this to wherever your HTML/CSS/JS files
// are located. If deploying from GitHub, this would be the repo root.
const STATIC_DIR = process.env.STATIC_DIR || __dirname;

// ── Health check ──────────────────────────────────────────────
app.get("/health", (req, res) => res.json({ status: "ok", time: new Date().toISOString() }));

// ── Subdomain router ──────────────────────────────────────────
app.use((req, res, next) => {
  const hostname = req.hostname; // e.g. "amaka-closet.storvix.ng"

  // Skip if Railway health/root domain
  if (
    hostname === "storvix.ng" ||
    hostname === "www.storvix.ng" ||
    hostname === "storvix-v10-production.up.railway.app" ||
    !hostname.endsWith(".storvix.ng")
  ) {
    return next();
  }

  // Extract slug from subdomain
  const slug = hostname.replace(".storvix.ng", "").toLowerCase();
  if (!slug || slug === "www") return next();

  // Serve store.html with the slug injected via a meta tag
  // The store.js client script reads from the subdomain itself
  const storePath = path.join(STATIC_DIR, "store.html");
  if (!fs.existsSync(storePath)) {
    return res.status(404).send("Store not found");
  }

  // Read store.html and inject meta to tell JS the slug
  let html = fs.readFileSync(storePath, "utf8");

  // Inject canonical URL and slug as a data attribute so store.js
  // can resolve the slug even if subdomain detection differs in some envs
  html = html.replace(
    "<head>",
    `<head>\n  <meta name="storvix-slug" content="${slug}">\n  <link rel="canonical" href="https://${hostname}">`
  );

  res.setHeader("Content-Type", "text/html");
  res.send(html);
});

// ── Static file serving ───────────────────────────────────────
// Serve all static assets (CSS, JS, images, etc.)
app.use(express.static(STATIC_DIR, {
  index: "index.html",
  etag:  true,
  maxAge: "1d", // cache static assets for 1 day
  setHeaders: (res, filePath) => {
    // No-cache for HTML files so updates propagate immediately
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    }
  },
}));

// ── SPA fallback routes ───────────────────────────────────────
app.get("/store/*", (req, res) => {
  res.sendFile(path.join(STATIC_DIR, "store.html"));
});
app.get("/pay/*", (req, res) => {
  res.sendFile(path.join(STATIC_DIR, "pay.html"));
});

// ── 404 handler ───────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).sendFile(path.join(STATIC_DIR, "index.html"));
});

// ── Error handler ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);
  res.status(500).send("Something went wrong");
});

// ── Start ─────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ Storvix server running on port ${PORT}`);
  console.log(`   Subdomain routing: *.storvix.ng → store.html`);
  console.log(`   Static dir: ${STATIC_DIR}`);
});