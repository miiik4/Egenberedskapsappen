import { createPrivateKey, createSign } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

import { getStorage } from 'firebase-admin/storage';

import { appStoreDownloads, decodeReport, playInstalls, type Day } from './reports.js';

/** The App Store Connect API key, kept as JSON in the secret APP_STORE_CONNECT_KEY. */
export type AppStoreKey = { issuerId: string; keyId: string; privateKey: string; vendorNumber: string; appleId?: string };

/** Reads the secret; null when it's empty or incomplete (the test project), so that store is skipped. */
export function readAppStoreKey(json: string | undefined): AppStoreKey | null {
  try {
    const k = JSON.parse(json ?? '') as Partial<AppStoreKey>;
    if (k.issuerId && k.keyId && k.privateKey && k.vendorNumber) return k as AppStoreKey;
  } catch {
    // Not JSON: treated as not set.
  }
  return null;
}

const base64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');

/** A short-lived ES256 token for the App Store Connect API. */
function appStoreToken(key: AppStoreKey, now = Date.now()): string {
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: key.keyId, typ: 'JWT' }));
  const iat = Math.floor(now / 1000);
  const payload = base64url(JSON.stringify({ iss: key.issuerId, iat, exp: iat + 15 * 60, aud: 'appstoreconnect-v1' }));
  const signer = createSign('SHA256');
  signer.update(`${header}.${payload}`);
  // JWTs want the raw r||s signature, not DER.
  const signature = signer.sign({ key: createPrivateKey(key.privateKey.replace(/\\n/g, '\n')), dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * First-time downloads on one day, from the daily sales report. Null when Apple has no report
 * for the day: either nothing was downloaded, or the report isn't out yet (they come the
 * morning after, Pacific time).
 */
export async function fetchAppStoreDay(key: AppStoreKey, day: Day): Promise<number | null> {
  const query = new URLSearchParams({
    'filter[frequency]': 'DAILY',
    'filter[reportType]': 'SALES',
    'filter[reportSubType]': 'SUMMARY',
    'filter[vendorNumber]': key.vendorNumber,
    'filter[reportDate]': day,
    'filter[version]': '1_1',
  });
  const response = await fetch(`https://api.appstoreconnect.apple.com/v1/salesReports?${query}`, {
    headers: { Authorization: `Bearer ${appStoreToken(key)}`, Accept: 'application/a-gzip' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`app-store-${response.status}: ${(await response.text()).slice(0, 300)}`);
  const tsv = decodeReport(gunzipSync(Buffer.from(await response.arrayBuffer())));
  return appStoreDownloads(tsv, key.appleId).get(day) ?? 0;
}

/**
 * Installs per day for the given months (YYYYMM), from the reports Play writes to its Cloud
 * Storage bucket. The functions' service account must be a Play Console user allowed to
 * download bulk reports. A month with no file yet is left out.
 */
export async function fetchPlayMonths(bucket: string, packageName: string, months: string[]): Promise<Map<Day, number>> {
  const result = new Map<Day, number>();
  for (const month of months) {
    const file = getStorage().bucket(bucket).file(`stats/installs/installs_${packageName}_${month}_overview.csv`);
    const [exists] = await file.exists();
    if (!exists) continue;
    const [bytes] = await file.download();
    for (const [day, n] of playInstalls(decodeReport(bytes), packageName)) result.set(day, n);
  }
  return result;
}
