'use strict';
const assert = require('assert');
const lib = require('../lib');
const statusMap = require('../status-map.json');

let n = 0;
function t(name, fn) { fn(); n++; console.log('ok -', name); }

t('search url keeps the portal parameters and dates', () => {
  const u = new URL(lib.buildSearchUrl('2026-11-15', '2026-12-15'));
  assert.strictEqual(u.origin, 'https://dubaivisa.clickurtrip.com');
  assert.strictEqual(u.searchParams.get('s'), 'vs.search');
  assert.strictEqual(u.searchParams.get('l_d_s'), '2026-11-15');
  assert.strictEqual(u.searchParams.get('l_d_e'), '2026-12-15');
});

t('cookie header becomes portal cookies', () => {
  const c = lib.parseCookieHeader('9W=abc=def; other=1;');
  assert.deepStrictEqual(c.map((x) => [x.name, x.value]), [['9W', 'abc=def'], ['other', '1']]);
  assert.strictEqual(c[0].domain, 'dubaivisa.clickurtrip.com');
});

t('csv parser handles quotes, commas, newlines and BOM', () => {
  const rows = lib.parseCsv('﻿a,b\r\n"x, y","line1\nline2"\r\n"he said ""hi""",2\n');
  assert.deepStrictEqual(rows, [['a', 'b'], ['x, y', 'line1\nline2'], ['he said "hi"', '2']]);
});

t('extracts one row per passport, first row wins', () => {
  const csv = [
    'Application ID,Name,Nationality,Passport No,Status',
    'VS-16058,Amir E Shams Tabrez,India,W 2703988,IMM Sent',
    'VS-16001,Amir E Shams Tabrez,India,w2703988,Approved',
    'VS-16059,No Passport,India,,IMM Sent',
  ].join('\n');
  const { items, columns } = lib.extractApplications(csv);
  assert.strictEqual(columns.passport, 3);
  assert.strictEqual(columns.status, 4);
  assert.deepStrictEqual(items, [{ passport: 'W2703988', portalStatus: 'IMM Sent', appId: 'VS-16058' }]);
});

t('real portal export header: ID is the application, not App ID', () => {
  const header = ['ID', 'Record Time', 'Status', 'Type', 'Type DR', 'Type OP', 'Nationality',
    'First Name', 'Middle Name', 'Last Name', 'Passport No.', 'Expiry', 'U.I.D.', 'Debtor',
    'App SRC', 'App ID', 'Visa No.'];
  const c = lib.findColumns(header);
  assert.strictEqual(header[c.appId], 'ID');
  assert.strictEqual(header[c.passport], 'Passport No.');
  assert.strictEqual(header[c.status], 'Status');
  assert.strictEqual(lib.mapStatus('Exchanged', statusMap), 'Posted');
  assert.strictEqual(lib.mapStatus('Cancelled', statusMap), null);
  assert.strictEqual(lib.mapStatus('User Typed', statusMap), null);
});

t('unknown columns give no items', () => {
  const r = lib.extractApplications('foo,bar\n1,2\n');
  assert.strictEqual(r.items.length, 0);
});

t('status mapping is case-insensitive and ignores comments', () => {
  assert.strictEqual(lib.mapStatus('IMM Sent', statusMap), 'Applied');
  assert.strictEqual(lib.mapStatus(' approved ', statusMap), 'Approved');
  assert.strictEqual(lib.mapStatus('Something new', statusMap), null);
  assert.strictEqual(lib.mapStatus('_comment', statusMap), null);
});

console.log(`\n${n} tests passed`);
