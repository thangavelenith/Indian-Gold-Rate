// scripts/record-rate.mjs
// Zero-dependency Node 20+ script for GitHub Actions (run every 15 minutes via cron-job.org).
//  1. Saves the live landed rate as a point in Firebase RTDB:  /rateHistory/t<unixSeconds> = {a:24K, b:22K, x:XAU/USD, f:USD/INR}
//  2. Once per IST day: rolls expired days into /rateDaily/<YYYY-MM-DD> = {o,h,l,c} (24K), then deletes points older than 35 days.
// Env: FIREBASE_SERVICE_ACCOUNT (required unless DRY_RUN=1), FIREBASE_DB_URL, DRY_RUN=1

import crypto from "node:crypto";

const TROY_OZ_GRAMS = 31.1034768;
const DUTY_PCT = 15.0;
const KEEP_DAYS = 35;
const DB = (process.env.FIREBASE_DB_URL || "https://indian-gold-rate-default-rtdb.asia-southeast1.firebasedatabase.app").trim().replace(/\/+$/, "");
const DRY_RUN = process.env.DRY_RUN === "1";

const istDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms)); // YYYY-MM-DD
const keyOf = (sec) => "t" + String(sec).padStart(10, "0");
const secOf = (key) => Number(key.slice(1));
const q = (s) => encodeURIComponent(`"${s}"`);

async function getJson(url, options = {}, timeoutMs = 20000) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) { const e = new Error(`HTTP ${res.status} from ${url.split("?")[0]}`); e.status = res.status; e.body = await res.text().catch(() => ""); throw e; }
  return res.status === 204 ? null : res.json();
}

async function liveRates() {
  let xau = null, fx = null;
  try { const d = await getJson("https://api.gold-api.com/price/XAU"); if (Number(d?.price) > 500) xau = Number(d.price); } catch (e) { console.warn("gold-api failed:", e.message); }
  try { const d = await getJson("https://open.er-api.com/v6/latest/USD"); if (Number(d?.rates?.INR) > 20) fx = Number(d.rates.INR); } catch (e) { console.warn("er-api failed:", e.message); }
  if (fx === null) { try { const d = await getJson("https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR"); if (Number(d?.rates?.INR) > 20) fx = Number(d.rates.INR); } catch (e) { console.warn("frankfurter failed:", e.message); } }
  if (!xau || !fx) throw new Error("Live gold or FX feed unavailable — nothing recorded.");
  const r24 = ((xau * fx) / TROY_OZ_GRAMS) * (1 + DUTY_PCT / 100);
  return { xau, fx, r24, r22: r24 * (22 / 24) };
}

const b64u = (x) => Buffer.from(x).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64u(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }))}`;
  const signer = crypto.createSign("RSA-SHA256"); signer.update(unsigned); signer.end();
  const sig = signer.sign(sa.private_key, "base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const d = await getJson("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }).toString(),
  });
  if (!d?.access_token) throw new Error("OAuth token exchange failed");
  return d.access_token;
}

async function dailyMaintenance(auth, nowMs) {
  const today = istDate(nowMs);
  const meta = await getJson(`${DB}/rateMeta.json`, { headers: auth }).catch(() => null);
  if (meta?.lastRollup === today) return;

  // Read every stored point from the retention window (<= ~3,400 small records, once a day).
  const startSec = Math.floor(nowMs / 1000) - (KEEP_DAYS + 1) * 86400;
  const pts = await getJson(`${DB}/rateHistory.json?orderBy=${q("$key")}&startAt=${q(keyOf(startSec))}`, { headers: auth }) || {};
  const byDay = {};
  for (const k of Object.keys(pts).sort()) {
    const d = istDate(secOf(k) * 1000);
    if (d >= today) continue; // only completed days
    (byDay[d] ||= []).push(Number(pts[k].a));
  }
  const updates = {};
  for (const [d, arr] of Object.entries(byDay)) {
    const v = arr.filter(Number.isFinite);
    if (v.length) updates[`rateDaily/${d}`] = { o: v[0], h: Math.max(...v), l: Math.min(...v), c: v[v.length - 1] };
  }
  if (Object.keys(updates).length) {
    await getJson(`${DB}/.json`, { method: "PATCH", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(updates) });
    console.log(`Rolled up ${Object.keys(updates).length} day(s) into rateDaily.`);
  }

  // Prune: points older than KEEP_DAYS (their days were rolled up above or on an earlier day).
  const cutoff = keyOf(Math.floor(nowMs / 1000) - KEEP_DAYS * 86400);
  let removed = 0;
  for (let i = 0; i < 20; i++) {
    const old = await getJson(`${DB}/rateHistory.json?orderBy=${q("$key")}&endAt=${q(cutoff)}&limitToFirst=1000`, { headers: auth }) || {};
    const keys = Object.keys(old);
    if (!keys.length) break;
    const del = Object.fromEntries(keys.map((k) => [`rateHistory/${k}`, null]));
    await getJson(`${DB}/.json`, { method: "PATCH", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(del) });
    removed += keys.length;
  }
  if (removed) console.log(`Pruned ${removed} old point(s).`);
  await getJson(`${DB}/rateMeta/lastRollup.json`, { method: "PUT", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(today) });
}

async function main() {
  const sa = DRY_RUN ? null : JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "null");
  if (!DRY_RUN && !sa) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT repository secret.");
  const token = sa ? await accessToken(sa) : null;
  const auth = token ? { Authorization: `Bearer ${token}` } : {};

  const r = await liveRates();
  const nowMs = Date.now();
  const point = { a: +r.r24.toFixed(2), b: +r.r22.toFixed(2), x: +r.xau.toFixed(2), f: +r.fx.toFixed(4) };

  // Skip when nothing changed since the last saved point (weekend / market closed) so charts show gaps, not flat lines.
  let last = null;
  try {
    const l = await getJson(`${DB}/rateHistory.json?orderBy=${q("$key")}&limitToLast=1`, { headers: auth });
    last = l ? Object.values(l)[0] : null;
  } catch (e) { console.warn("Could not read last point:", e.message); }
  if (last && Number(last.x) === point.x && Number(last.f) === point.f) {
    console.log("Prices unchanged since last point (market likely closed) — skipping save.");
  } else if (DRY_RUN) {
    console.log("--- DRY RUN: would save ---", keyOf(Math.floor(nowMs / 1000)), JSON.stringify(point));
  } else {
    await getJson(`${DB}/rateHistory/${keyOf(Math.floor(nowMs / 1000))}.json`, { method: "PUT", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(point) });
    console.log("Saved", JSON.stringify(point));
  }
  if (!DRY_RUN) await dailyMaintenance(auth, nowMs);
}

main().catch((e) => { console.error("Record failed:", e.message); process.exit(1); });
