'use strict';

// Pure helpers (no browser, no network) so they can be unit-tested.

const PORTAL_ORIGIN = 'https://dubaivisa.clickurtrip.com';

// The portal's own "Visa Applications" search, with the request-date range
// filled in. Every other filter is left empty, exactly as in the saved link.
function buildSearchUrl(fromDate, toDate) {
  const params = new URLSearchParams({
    _: '303', s: 'vs.search', _p_st: '1', l_st: '0',
    l_d: '1', l_d_s: fromDate, l_d_e: toDate, l_tz: '0',
    st_i: '1', l_sr: '0', l_ln: '0',
  });
  return `${PORTAL_ORIGIN}/?${params.toString()}`;
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// "name=value; name2=value2" (the Cookie request header copied from the
// browser) -> Playwright cookie objects for the portal domain.
function parseCookieHeader(header) {
  return String(header || '')
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.includes('='))
    .map((p) => {
      const i = p.indexOf('=');
      return {
        name: p.slice(0, i).trim(),
        value: p.slice(i + 1).trim(),
        domain: 'dubaivisa.clickurtrip.com',
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      };
    })
    .filter((c) => c.name);
}

// Small RFC 4180 CSV parser: quoted fields, "" escapes, commas/newlines in quotes.
function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else { field += c; }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else { field += c; }
  }
  row.push(field);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

// Find the passport, status and application-id columns by their header text.
function findColumns(header) {
  const h = header.map((x) => String(x).trim().toLowerCase());
  const pick = (tests) => {
    for (const t of tests) {
      const i = h.findIndex((x) => t.test(x));
      if (i >= 0) return i;
    }
    return -1;
  };
  return {
    passport: pick([/^passport\s*(no|number|#)?\.?$/, /^passport/, /^pp\s*no/]),
    status: pick([/^status$/, /^application\s*status$/, /^visa\s*status$/, /status/]),
    // "ID" is the portal's own application number (VS-16058). "App ID" is the
    // government application number, so it must not be picked first.
    appId: pick([/^id$/, /^application\s*id$/, /^application\s*no\.?$/]),
  };
}

function normalisePassport(v) {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// CSV text -> [{ passport, portalStatus, appId }], one per passport.
// When a passport appears more than once, the first row wins (the portal
// export is sorted newest application first).
function extractApplications(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length === 0) return { header: [], columns: null, items: [] };
  const header = rows[0];
  const columns = findColumns(header);
  if (columns.passport < 0 || columns.status < 0) {
    return { header, columns, items: [] };
  }
  const seen = new Set();
  const items = [];
  for (const r of rows.slice(1)) {
    const passport = normalisePassport(r[columns.passport]);
    const portalStatus = String(r[columns.status] || '').trim();
    if (!passport || !portalStatus || seen.has(passport)) continue;
    seen.add(passport);
    items.push({
      passport,
      portalStatus,
      appId: columns.appId >= 0 ? String(r[columns.appId] || '').trim() : '',
    });
  }
  return { header, columns, items };
}

function mapStatus(portalStatus, statusMap) {
  const key = String(portalStatus || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(statusMap, key) && !key.startsWith('_')
    ? statusMap[key]
    : null;
}

module.exports = {
  PORTAL_ORIGIN,
  buildSearchUrl,
  isoDate,
  parseCookieHeader,
  parseCsv,
  findColumns,
  normalisePassport,
  extractApplications,
  mapStatus,
};
