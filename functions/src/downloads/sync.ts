import { FieldValue } from 'firebase-admin/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { db } from '../shared.js';
import { dayBefore, daysBetween, FIRST_DAY, monthsBetween, type Day } from './reports.js';
import { fetchAppStoreDay, fetchPlayMonths, readAppStoreKey } from './stores.js';

/**
 * Download totals for the dashboard (apps/dashboard): one document per day in `downloads`,
 * with `appStore` and `googlePlay`. Only users with the downloadsDashboard claim may read
 * them (firestore.rules). Nothing about users is fetched or stored.
 */

/** JSON {issuerId, keyId, privateKey, vendorNumber, appleId?}; `{}` where there is no key (test). */
const APP_STORE_CONNECT_KEY = defineSecret('APP_STORE_CONNECT_KEY');
/** pubsite_prod_…, from Play Console → Download reports; empty where there is none (test). */
const PLAY_REPORTS_BUCKET = defineString('PLAY_REPORTS_BUCKET', {
  default: '',
});
const PLAY_PACKAGE = 'no.htas.egenberedskap';

/** Apple and Google both revise the last few days; earlier days are settled. */
const UNSETTLED_DAYS = 4;
/** Keeps a first run (or a long gap) well inside App Store Connect's rate limit. */
const MAX_APP_STORE_REQUESTS = 150;

type DownloadDay = { appStore?: number; googlePlay?: number };

export async function syncDownloadTotals(now: Date, keyJson: string | undefined, bucket: string): Promise<void> {
  const last = dayBefore(now, 1);
  const settled = dayBefore(now, UNSETTLED_DAYS);
  const collection = db.collection('downloads');
  const existing = new Map<Day, DownloadDay>();
  for (const doc of (await collection.get()).docs) existing.set(doc.id, doc.data() as DownloadDay);
  const updates = new Map<Day, DownloadDay>();
  const update = (day: Day, value: DownloadDay) => updates.set(day, { ...updates.get(day), ...value });
  const failures: string[] = [];

  // One store failing (Play access not through yet, an Apple outage) must not keep the other's figures out.
  const key = readAppStoreKey(keyJson);
  if (key) {
    try {
      const wanted = daysBetween(FIRST_DAY, last).filter(
        (day) => day > settled || existing.get(day)?.appStore === undefined,
      );
      for (const day of wanted.slice(-MAX_APP_STORE_REQUESTS)) {
        const n = await fetchAppStoreDay(key, day);
        // No report for a settled day means nothing was downloaded; for a recent one, it may not be out yet.
        if (n !== null) update(day, { appStore: n });
        else if (day <= settled) update(day, { appStore: 0 });
      }
    } catch (e) {
      failures.push('appStore');
      logger.error('downloads: App Store failed', e);
    }
  } else {
    logger.info('downloads: no App Store Connect key, skipped');
  }

  if (bucket) {
    try {
      const play = await fetchPlayMonths(bucket, PLAY_PACKAGE, monthsBetween(FIRST_DAY, last));
      for (const [day, n] of play) {
        if (day >= FIRST_DAY && day <= last && existing.get(day)?.googlePlay !== n) update(day, { googlePlay: n });
      }
    } catch (e) {
      failures.push('googlePlay');
      logger.error('downloads: Google Play failed', e);
    }
  } else {
    logger.info('downloads: no Play reports bucket, skipped');
  }

  const changed = [...updates].filter(([day, value]) => {
    const before = existing.get(day);
    return (
      before?.appStore !== (value.appStore ?? before?.appStore) ||
      before?.googlePlay !== (value.googlePlay ?? before?.googlePlay)
    );
  });
  for (let i = 0; i < changed.length; i += 400) {
    const batch = db.batch();
    for (const [day, value] of changed.slice(i, i + 400)) {
      batch.set(collection.doc(day), { ...value, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    await batch.commit();
  }
  logger.info('downloads: synced', { days: changed.length });
  // Fails the run after saving what it could, so the error shows in Cloud Scheduler and the retry runs.
  if (failures.length > 0) throw new Error(`downloads-failed: ${failures.join(', ')}`);
}

/**
 * Every morning, after both stores have published the day before. Cloud Scheduler isn't
 * offered in europe-north1, so this runs in europe-west1 like sweepAnalyses.
 */
export const syncDownloads = onSchedule(
  {
    schedule: 'every day 10:00',
    timeZone: 'Europe/Oslo',
    region: 'europe-west1',
    secrets: [APP_STORE_CONNECT_KEY],
    timeoutSeconds: 540,
    retryCount: 1,
  },
  async () => {
    await syncDownloadTotals(new Date(), APP_STORE_CONNECT_KEY.value(), PLAY_REPORTS_BUCKET.value());
  },
);
