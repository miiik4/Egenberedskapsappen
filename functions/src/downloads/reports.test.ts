import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';

import { appStoreDownloads, dayBefore, daysBetween, decodeReport, monthsBetween, playInstalls } from './reports.js';
import { readAppStoreKey } from './stores.js';

const APP_STORE_HEADER =
  'Provider\tProvider Country\tSKU\tDeveloper\tTitle\tVersion\tProduct Type Identifier\tUnits\tDeveloper Proceeds\tBegin Date\tEnd Date\tCustomer Currency\tCountry Code\tCurrency of Proceeds\tApple Identifier';
const row = (type: string, units: number, id = '6740000000', date = '11/04/2026') =>
  `APPLE\tUS\tSKU1\tHolm & Tall AS\tEgenberedskapsappen\t1.8.0\t${type}\t${units}\t0\t${date}\t${date}\tNOK\tNO\tNOK\t${id}`;

describe('appStoreDownloads', () => {
  it('counts first-time downloads only, for our app', () => {
    const tsv = [APP_STORE_HEADER, row('1', 5), row('1F', 3), row('1T', 2), row('7', 40), row('3F', 9), row('1', 100, '999')].join('\n');
    assert.deepEqual([...appStoreDownloads(tsv, '6740000000')], [['2026-11-04', 10]]);
    assert.equal(appStoreDownloads(tsv).get('2026-11-04'), 110);
  });

  it('reads an empty report as nothing', () => {
    assert.equal(appStoreDownloads('').size, 0);
    assert.equal(appStoreDownloads(APP_STORE_HEADER).size, 0);
  });
});

describe('playInstalls', () => {
  const csv = [
    'Date,Package Name,Daily Device Installs,Daily Device Uninstalls,Daily Device Upgrades,Total User Installs,Daily User Installs,Daily User Uninstalls,Active Device Installs',
    '2026-11-01,no.htas.egenberedskap,14,1,0,300,12,1,250',
    '2026-11-02,no.htas.egenberedskap,"1,204",3,0,1500,"1,180",2,1400',
  ].join('\r\n');

  it('takes Daily User Installs per day', () => {
    assert.deepEqual([...playInstalls(csv, 'no.htas.egenberedskap')], [
      ['2026-11-01', 12],
      ['2026-11-02', 1180],
    ]);
  });

  it('reads the UTF-16 files Play writes', () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csv, 'utf16le')]);
    assert.equal(playInstalls(decodeReport(bytes)).get('2026-11-02'), 1180);
  });

  it('refuses a report without the column it needs', () => {
    assert.throws(() => playInstalls('Date,Something\n2026-11-01,3'), /Daily User Installs/);
  });
});

describe('days and months', () => {
  it('lists days across a month end, both ends included', () => {
    assert.deepEqual(daysBetween('2026-10-30', '2026-11-02'), ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);
    assert.deepEqual(daysBetween('2026-11-02', '2026-11-01'), []);
  });

  it('names months as Play does', () => {
    assert.deepEqual(monthsBetween('2026-10-20', '2027-01-03'), ['202610', '202611', '202612', '202701']);
  });

  it('counts days back in UTC', () => {
    assert.equal(dayBefore(new Date('2026-12-09T09:00:00Z'), 1), '2026-12-08');
  });
});

describe('readAppStoreKey', () => {
  it('skips the App Store when the secret is empty or incomplete', () => {
    assert.equal(readAppStoreKey(undefined), null);
    assert.equal(readAppStoreKey('{}'), null);
    assert.equal(readAppStoreKey('not json'), null);
    const privateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    const key = readAppStoreKey(JSON.stringify({ issuerId: 'i', keyId: 'k', privateKey, vendorNumber: '8' }));
    assert.equal(key?.vendorNumber, '8');
  });
});
