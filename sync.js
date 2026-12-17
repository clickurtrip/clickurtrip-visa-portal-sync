'use strict';

// Visa portal -> CRM status sync.
//
// 1. Opens the dubaivisa.clickurtrip.com "Visa Applications" search for the
//    last DAYS_BACK days, using a saved login session (PORTAL_COOKIE).
// 2. Clicks the portal's own "CSV Export" button and reads the file.
// 3. Sends each traveller's passport number and portal status to the CRM
//    endpoint (Bubble backend workflow "portal-visa-status-sync").
//
// Environment:
//   PORTAL_COOKIE    Cookie header copied from a logged-in browser (secret)
//   BUBBLE_API_KEY   Bubble API token (secret)
//   BUBBLE_ENDPOINT  Full URL of the portal-visa-status-sync workflow
//   DAYS_BACK        Request-date window in days (default 30)
//   DRY_RUN          "true" = read the portal but do not update the CRM
//   PORTAL_USER_AGENT  optional: user agent of the browser the cookie came from

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const lib = require('./lib');

const EXIT_SESSION_EXPIRED = 2;
const EXIT_EXPORT_FAILED = 3;
const EXIT_CONFIG = 4;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

function env(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function summary(lines) {
  const text = lines.join('\n') + '\n';
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  }
}

async function isLoginPage(page) {
  if (/\/login/i.test(page.url())) return true;
  return (await page.locator('input[name="pw"]').count()) > 0;
}

async function downloadCsv(page) {
  const exportButton = page
    .locator([
      '[title*="CSV" i]',
      '[aria-label*="CSV" i]',
      '[data-title*="CSV" i]',
      '[data-tip*="CSV" i]',
      '[data-tooltip*="CSV" i]',
      'a[href*="csv" i]',
    ].join(', '))
    .locator('visible=true')
    .first();

  // The toolbar is drawn by the page's own scripts after load, so give it
  // time to appear instead of checking once.
  const found = await exportButton
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true, () => false);

  if (!found) {
    // Help the next fix without logging any traveller data: list the
    // toolbar's button titles only.
    const titles = await page.$$eval('[title]', (els) =>
      els.map((e) => e.getAttribute('title')).filter(Boolean).slice(0, 40));
    console.error('Could not find the CSV Export button. Titles on the page:', titles);
    return null;
  }

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    exportButton.click(),
  ]);
  const file = path.join(require('os').tmpdir(), `portal-export-${Date.now()}.csv`);
  await download.saveAs(file);
  const text = fs.readFileSync(file, 'utf8');
  fs.unlinkSync(file);
  return text;
}

async function postToCrm(endpoint, apiKey, item, crmStatus) {
  const body = { passport_no: item.passport, portal_status: item.portalStatus };
  if (crmStatus) body.crm_status = crmStatus;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`CRM responded ${res.status}: ${text.slice(0, 300)}`);
  }
}

async function main() {
  const cookieHeader = env('PORTAL_COOKIE');
  const apiKey = env('BUBBLE_API_KEY');
  const endpoint = env('BUBBLE_ENDPOINT');
  const daysBack = parseInt(env('DAYS_BACK', '30'), 10);
  const dryRun = env('DRY_RUN', 'false') === 'true';

  const missing = [];
  if (!cookieHeader) missing.push('PORTAL_COOKIE');
  if (!dryRun && !apiKey) missing.push('BUBBLE_API_KEY');
  if (!dryRun && !endpoint) missing.push('BUBBLE_ENDPOINT');
  if (missing.length) {
    console.error(`Missing settings: ${missing.join(', ')}`);
    process.exit(EXIT_CONFIG);
  }

  const statusMap = JSON.parse(fs.readFileSync(path.join(__dirname, 'status-map.json'), 'utf8'));
  const to = new Date();
  const from = new Date(to.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const url = lib.buildSearchUrl(lib.isoDate(from), lib.isoDate(to));

  // On the office Mac, use the installed Google Chrome so the portal sees the
  // same browser the login was made in. Falls back to Playwright's Chromium.
  let browser;
  try {
    browser = await chromium.launch({ channel: env('PORTAL_BROWSER_CHANNEL', 'chrome') });
  } catch (err) {
    console.log('Google Chrome not found, using Playwright Chromium.');
    browser = await chromium.launch();
  }
  let csvText;
  try {
    // Look like a normal desktop Chrome: the portal may tie a saved login
    // to the browser it was made in. PORTAL_USER_AGENT can be set to the
    // exact user agent of the browser the cookie was copied from.
    const userAgent = env('PORTAL_USER_AGENT', DEFAULT_USER_AGENT);
    const context = await browser.newContext({
      acceptDownloads: true,
      userAgent,
      locale: 'en-US',
      viewport: { width: 1440, height: 900 },
    });
    const cookies = lib.parseCookieHeader(cookieHeader);
    await context.addCookies(cookies);
    console.log(`Cookies loaded: ${cookies.map((c) => `${c.name} (${c.value.length} chars)`).join(', ') || 'none'}`);
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 90_000 });
    const landed = new URL(page.url());
    console.log(`Search page: HTTP ${response ? response.status() : '?'}, landed on ${landed.pathname}${landed.search.slice(0, 40)}`);

    if (await isLoginPage(page)) {
      const kept = (await context.cookies()).map((c) => c.name);
      console.log(`Cookies after the redirect: ${kept.join(', ') || 'none'}`);
      summary([
        '## Portal login expired',
        'The saved portal session no longer works, so nothing was synced.',
        'Log in to dubaivisa.clickurtrip.com in your browser (tick **Personal Device**),',
        'copy the Cookie header again and update the `PORTAL_COOKIE` secret. See README.',
      ]);
      process.exit(EXIT_SESSION_EXPIRED);
    }

    csvText = await downloadCsv(page);
  } finally {
    await browser.close();
  }

  if (csvText == null) {
    summary(['## CSV export failed', 'The CSV Export button was not found on the search page.']);
    process.exit(EXIT_EXPORT_FAILED);
  }

  const { header, columns, items } = lib.extractApplications(csvText);
  if (!columns || columns.passport < 0 || columns.status < 0) {
    summary([
      '## CSV columns not recognised',
      `Header row: ${header.join(' | ')}`,
      'Update findColumns() in lib.js to match these column names.',
    ]);
    process.exit(EXIT_EXPORT_FAILED);
  }

  let sent = 0;
  let mapped = 0;
  let failed = 0;
  const unmapped = new Map();
  for (const item of items) {
    const crmStatus = lib.mapStatus(item.portalStatus, statusMap);
    if (crmStatus) mapped++;
    else unmapped.set(item.portalStatus, (unmapped.get(item.portalStatus) || 0) + 1);
    if (dryRun) continue;
    try {
      await postToCrm(endpoint, apiKey, item, crmStatus);
      sent++;
    } catch (err) {
      failed++;
      console.error(`Update failed for application ${item.appId || '(no id)'}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const lines = [
    `## Portal sync ${dryRun ? '(dry run)' : ''}`,
    `Window: ${lib.isoDate(from)} to ${lib.isoDate(to)}`,
    `Travellers in export: ${items.length}`,
    `With a mapped CRM status: ${mapped}`,
    dryRun ? 'CRM not updated (dry run).' : `Sent to CRM: ${sent}, failed: ${failed}`,
  ];
  if (unmapped.size) {
    lines.push('', 'Portal statuses with no CRM mapping (saved as Portal Status only):');
    for (const [s, n] of unmapped) lines.push(`- ${s} (${n})`);
  }
  summary(lines);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
