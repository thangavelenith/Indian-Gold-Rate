// scripts/post-telegram.mjs
// Zero-dependency Node 20+ script for GitHub Actions.
// Reads today's fixed shop rate from Firebase RTDB (/dailyRate.json, the same node the site reads)
// and posts it to a Telegram channel.
//
// Required env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (e.g. @YourChannelName or -100xxxxxxxxxx)
// Optional env: FIREBASE_DB_URL, SITE_URL, DRY_RUN=1 (print the message, do not send)

const FIREBASE_DB_URL = (
  process.env.FIREBASE_DB_URL ||
  'https://indian-gold-rate-default-rtdb.asia-southeast1.firebasedatabase.app'
).trim().replace(/\/+$/, '');
const SITE_URL = process.env.SITE_URL || 'https://thangavelenith.github.io/Indian-Gold-Rate/';
const DRY_RUN = process.env.DRY_RUN === '1';

const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function getJson(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.split('?')[0]}`);
  return res.json();
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!DRY_RUN && (!token || !chatId)) {
    throw new Error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID repository secret.');
  }

  const rate = await getJson(`${FIREBASE_DB_URL}/dailyRate.json`);
  const r22 = Number(rate?.rate22k);
  const r24 = Number(rate?.rate24k);
  if (!Number.isFinite(r22) || !Number.isFinite(r24) || r22 <= 1000 || r24 <= r22) {
    throw new Error('dailyRate in Firebase is missing or invalid — not posting.');
  }

  const today = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
  }).format(new Date());

  const text = [
    `🥇 <b>Gold Rate Today</b> — ${esc(today)}`,
    '',
    `<b>22K</b>  ${inr(r22)} / g   (8g: ${inr(r22 * 8)})`,
    `<b>24K</b>  ${inr(r24)} / g   (10g: ${inr(r24 * 10)})`,
    '',
    `Source: ${esc(rate.source || 'Daily shop rate')}${rate.updatedAt ? ' • ' + esc(rate.updatedAt) : ''}`,
    'Ex-GST, excludes making charges. Indicative only.',
    '',
    `📈 Live rate, history &amp; calculator: ${esc(SITE_URL)}`,
  ].join('\n');

  if (DRY_RUN) {
    console.log('--- DRY RUN: message that would be posted ---\n' + text);
    return;
  }

  const out = await getJson(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    }),
  });
  console.log('Posted to Telegram, message_id:', out?.result?.message_id);
}

main().catch((err) => {
  console.error('Telegram post failed:', err.message);
  process.exit(1);
});
