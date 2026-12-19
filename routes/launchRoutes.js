// routes/launchRoutes.js
// Public:  GET /api/launch                     launch date and cities, for the website and app banner
//          GET|POST /api/launch/unsubscribe    stop launch emails (link in every announcement)
// Admin:   PUT /api/launch                     set the launch date, cities and mailing address
//          GET /api/launch/announcement        recipient counts and sending progress
//          POST /api/launch/announcement/test  send one test email
//          POST /api/launch/announcement/send  email every app user and waitlist entry once
const express = require("express");
const crypto = require("crypto");
const adminAuth = require("../middleware/adminAuth");
const Setting = require("../models/Setting");
const User = require("../models/User");
const WaitlistEntry = require("../models/WaitlistEntry");
const { sendMarketingEmail } = require("../utils/emailService");

const router = express.Router();

const KEY = "launch";
const DEFAULT_CITIES = ["Texas"];
const APP_STORE_URL = "https://apps.apple.com/us/app/flexago/id6838470136";
const SITE_URL = "https://www.getflexago.com";
const API_URL = (process.env.BACKEND_URL || "https://flexago-backend.onrender.com").replace(/\/+$/, "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Test and placeholder addresses never get marketing email.
const SKIP_DOMAIN = /\.(test|example|invalid|localhost)$|@example\.(com|org|net)$/i;
// Gap between emails, so the mail provider's sending limits aren't hit.
const SEND_GAP_MS = Number(process.env.LAUNCH_EMAIL_GAP_MS || 1500);

// Progress of the current or last announcement (kept in memory; sent flags are saved per person).
let job = { status: "idle", total: 0, sent: 0, failed: 0, startedAt: null, finishedAt: null, error: null };

async function readSettings() {
  const doc = await Setting.findOne({ key: KEY }).lean();
  const value = doc?.value || {};
  return {
    date: value.date || null,
    cities: Array.isArray(value.cities) && value.cities.length ? value.cities : DEFAULT_CITIES,
    mailingAddress: value.mailingAddress || ""
  };
}

// Case-insensitive exact match, since older accounts may have capital letters in the email.
function exactEmail(email) {
  return new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
}

function unsubscribeToken(email) {
  return crypto.createHmac("sha256", process.env.JWT_SECRET || "flexago").update(`unsubscribe:${email}`).digest("hex").slice(0, 32);
}

function unsubscribeUrl(email) {
  return `${API_URL}/api/launch/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubscribeToken(email)}`;
}

// "2027-02-01" -> "Monday, February 1, 2027" (read as a calendar date, no time zone shift).
function longDate(date) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function isFuture(date) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  return date > today;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function cityList(cities) {
  return cities.length > 1 ? `${cities.slice(0, -1).join(", ")} and ${cities[cities.length - 1]}` : cities[0];
}

function buildEmail(settings, email) {
  const cities = cityList(settings.cities);
  const upcoming = settings.date && isFuture(settings.date);
  const subject = upcoming
    ? `FlexaGo launches in Texas on ${longDate(settings.date).replace(/, \d{4}$/, "")}`
    : "FlexaGo is now live in Texas";
  const lead = upcoming
    ? `FlexaGo officially launches on ${longDate(settings.date)} in ${cities}.`
    : `FlexaGo is now live in ${cities}.`;
  const unsub = unsubscribeUrl(email);
  const address = escapeHtml(settings.mailingAddress);

  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#0f172a">
    <h2 style="color:#00A3FF;margin:0 0 16px">${escapeHtml(lead)}</h2>
    <p style="font-size:15px;line-height:1.6;color:#334155">
      Send packages with verified travelers already going your way, or get paid for a trip you're already taking.
    </p>
    <ul style="font-size:15px;line-height:1.7;color:#334155;padding-left:20px">
      <li><strong>Travelers:</strong> open the app, enter your trip and see deliveries on your route.</li>
      <li><strong>Senders:</strong> post a delivery in minutes and pay securely in the app.</li>
    </ul>
    <p style="margin:24px 0">
      <a href="${APP_STORE_URL}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">Get FlexaGo on the App Store</a>
    </p>
    <p style="font-size:14px;color:#334155">Not on iPhone? Use FlexaGo on the web at <a href="https://app.getflexago.com">app.getflexago.com</a>. Outside Texas? We'll tell you when FlexaGo reaches your city.</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:28px 0 16px">
    <p style="font-size:12px;color:#94a3b8;line-height:1.6">
      You're getting this because you have a FlexaGo account or joined the waitlist at getflexago.com.
      <a href="${unsub}" style="color:#64748b">Unsubscribe from FlexaGo announcements</a>.
      Account and delivery emails are not affected.<br>
      Flexago LLC · ${address}
    </p>
  </div>`;

  const text = [
    lead,
    "",
    "Send packages with verified travelers already going your way, or get paid for a trip you're already taking.",
    "",
    `Get FlexaGo on the App Store: ${APP_STORE_URL}`,
    "On the web: https://app.getflexago.com",
    "",
    "You're getting this because you have a FlexaGo account or joined the waitlist at getflexago.com.",
    `Unsubscribe from FlexaGo announcements: ${unsub}`,
    `Flexago LLC · ${settings.mailingAddress}`
  ].join("\n");

  return { subject, html, text, unsubscribeUrl: unsub };
}

// Everyone who should get the announcement, one entry per email address.
async function recipients({ includeSent = false } = {}) {
  const sentFilter = includeSent ? {} : { launchEmailSentAt: { $exists: false } };
  const [users, waitlist] = await Promise.all([
    User.find({ marketingOptOut: { $ne: true }, ...sentFilter }).select("email").lean(),
    WaitlistEntry.find({ marketingOptOut: { $ne: true }, ...sentFilter }).select("email").lean()
  ]);
  const optedOut = new Set([
    ...(await User.find({ marketingOptOut: true }).select("email").lean()).map((u) => String(u.email).toLowerCase()),
    ...(await WaitlistEntry.find({ marketingOptOut: true }).select("email").lean()).map((w) => w.email)
  ]);
  const seen = new Set();
  const list = [];
  for (const { email } of [...users, ...waitlist]) {
    const e = String(email || "").trim().toLowerCase();
    if (!EMAIL.test(e) || SKIP_DOMAIN.test(e) || seen.has(e) || optedOut.has(e)) continue;
    seen.add(e);
    list.push(e);
  }
  return list;
}

async function markSent(email) {
  const now = new Date();
  await Promise.all([
    User.updateMany({ email: exactEmail(email) }, { $set: { launchEmailSentAt: now } }),
    WaitlistEntry.updateMany({ email }, { $set: { launchEmailSentAt: now } })
  ]);
}

async function runAnnouncement(settings) {
  const list = await recipients();
  job = { status: "sending", total: list.length, sent: 0, failed: 0, startedAt: new Date(), finishedAt: null, error: null };
  try {
    for (const email of list) {
      // Someone may unsubscribe while the list is being sent.
      const stopped = await WaitlistEntry.exists({ email, marketingOptOut: true }) ||
        await User.exists({ email: exactEmail(email), marketingOptOut: true });
      if (stopped) continue;
      const message = buildEmail(settings, email);
      const ok = await sendMarketingEmail({ to: email, ...message });
      if (ok) { job.sent += 1; await markSent(email); } else { job.failed += 1; }
      await new Promise((resolve) => setTimeout(resolve, SEND_GAP_MS));
    }
    job.status = "done";
  } catch (error) {
    console.error("Launch announcement error:", error);
    job.status = "error";
    job.error = "Sending stopped because of a server error. Send again to continue with the people who didn't get it.";
  }
  job.finishedAt = new Date();
}

// ---------- Public ----------

router.get("/", async (req, res) => {
  try {
    const { date, cities } = await readSettings();
    res.set("Cache-Control", "public, max-age=60");
    return res.json({ success: true, data: { date, cities, live: Boolean(date) && !isFuture(date) } });
  } catch (error) {
    console.error("Launch settings error:", error);
    return res.status(500).json({ success: false, error: "Unable to load launch details." });
  }
});

async function unsubscribe(req, res) {
  const email = String(req.query.e || "").trim().toLowerCase();
  const token = String(req.query.t || "");
  const valid = EMAIL.test(email) && token.length === 32 &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(unsubscribeToken(email)));

  if (valid) {
    await User.updateMany({ email: exactEmail(email) }, { $set: { marketingOptOut: true } });
    await WaitlistEntry.updateMany({ email }, { $set: { marketingOptOut: true } });
  }

  if (req.method === "POST") return res.status(valid ? 200 : 400).json({ success: valid });

  const title = valid ? "You're unsubscribed" : "This link doesn't work";
  const body = valid
    ? "You won't get FlexaGo announcements anymore. Emails about your account and deliveries still arrive as usual."
    : "The unsubscribe link is incomplete. Please use the link from the email again, or write to support@flexagoo.com.";
  res.status(valid ? 200 : 400).type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} – FlexaGo</title></head>
<body style="font-family:Arial,sans-serif;background:#f8fafc;margin:0;padding:48px 16px;color:#0f172a">
<main style="max-width:480px;margin:auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px">
<h1 style="font-size:22px;margin:0 0 12px">${title}</h1><p style="line-height:1.6;color:#334155">${body}</p>
<p><a href="${SITE_URL}" style="color:#2563eb">Back to FlexaGo</a></p></main></body></html>`);
}

router.get("/unsubscribe", unsubscribe);
router.post("/unsubscribe", unsubscribe);

// ---------- Admin ----------

router.put("/", adminAuth, async (req, res) => {
  const current = await readSettings();
  const date = req.body?.date === null || req.body?.date === "" ? null : String(req.body?.date ?? current.date ?? "");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, error: "Use a date like 2027-02-01." });
  }
  const cities = Array.isArray(req.body?.cities)
    ? req.body.cities.map((c) => String(c).trim().slice(0, 40)).filter(Boolean).slice(0, 12)
    : current.cities;
  const mailingAddress = req.body?.mailingAddress !== undefined
    ? String(req.body.mailingAddress).trim().slice(0, 200)
    : current.mailingAddress;

  const value = { date, cities: cities.length ? cities : DEFAULT_CITIES, mailingAddress };
  await Setting.updateOne({ key: KEY }, { $set: { value } }, { upsert: true });
  return res.json({ success: true, data: value });
});

router.get("/announcement", adminAuth, async (req, res) => {
  try {
    const settings = await readSettings();
    const [pending, everyone, optedOut] = await Promise.all([
      recipients(),
      recipients({ includeSent: true }),
      Promise.all([User.countDocuments({ marketingOptOut: true }), WaitlistEntry.countDocuments({ marketingOptOut: true })])
    ]);
    // Waitlist signups by where they came from (website or which QR code).
    const bySource = await WaitlistEntry.aggregate([{ $group: { _id: "$source", count: { $sum: 1 } } }, { $sort: { count: -1 } }]);
    // Reach: waitlist signups by country, and by state inside the US.
    const byCountry = await WaitlistEntry.aggregate([{ $group: { _id: "$country", count: { $sum: 1 } } }, { $sort: { count: -1 } }]);
    const byUsState = await WaitlistEntry.aggregate([
      { $match: { country: "US" } },
      { $group: { _id: "$state", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);
    const preview = buildEmail(settings.mailingAddress ? settings : { ...settings, mailingAddress: "[mailing address]" }, "you@example.com");
    return res.json({
      success: true,
      data: {
        settings,
        counts: { recipients: everyone.length, notYetSent: pending.length, alreadySent: everyone.length - pending.length, optedOut: optedOut[0] + optedOut[1] },
        waitlistByCountry: byCountry.map((row) => ({ country: row._id || "", count: row.count })),
        waitlistByUsState: byUsState.map((row) => ({ state: row._id || "", count: row.count })),
        waitlistBySource: bySource.map((row) => ({ source: row._id || "website", count: row.count })),
        preview: { subject: preview.subject, html: preview.html },
        job
      }
    });
  } catch (error) {
    console.error("Announcement status error:", error);
    return res.status(500).json({ success: false, error: "Unable to load the announcement." });
  }
});

function readyToSend(settings) {
  if (!settings.mailingAddress) return "Add a mailing address first. U.S. law requires one in marketing emails.";
  return null;
}

router.post("/announcement/test", adminAuth, async (req, res) => {
  const to = String(req.body?.to || "").trim().toLowerCase();
  if (!EMAIL.test(to)) return res.status(400).json({ success: false, error: "Enter a valid email address." });
  const settings = await readSettings();
  const problem = readyToSend(settings);
  if (problem) return res.status(400).json({ success: false, error: problem });
  const message = buildEmail(settings, to);
  const ok = await sendMarketingEmail({ to, ...message, subject: `[Test] ${message.subject}` });
  return ok
    ? res.json({ success: true })
    : res.status(502).json({ success: false, error: "The email couldn't be sent. Check the email settings on the server." });
});

router.post("/announcement/send", adminAuth, async (req, res) => {
  if (req.body?.confirm !== "SEND") {
    return res.status(400).json({ success: false, error: 'Type SEND to confirm.' });
  }
  if (job.status === "sending") {
    return res.status(409).json({ success: false, error: "The announcement is already being sent." });
  }
  const settings = await readSettings();
  const problem = readyToSend(settings);
  if (problem) return res.status(400).json({ success: false, error: problem });

  const pending = await recipients();
  if (!pending.length) return res.status(400).json({ success: false, error: "Everyone has already received the announcement." });

  runAnnouncement(settings);
  return res.status(202).json({ success: true, data: { total: pending.length } });
});

module.exports = router;
module.exports._test = { buildEmail, unsubscribeToken, longDate, recipients };
