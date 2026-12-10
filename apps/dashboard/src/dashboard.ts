import { initializeApp, type FirebaseOptions } from 'firebase/app';
import {
  getAuth,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, getDocs, getFirestore, type Timestamp } from 'firebase/firestore/lite';

/**
 * The download dashboard. Sign-in is by email link (Firebase Auth); the figures are the
 * `downloads` documents written by syncDownloads (functions/src/downloads/sync.ts), which
 * Firestore lets only users with the downloadsDashboard claim read.
 */

type Day = { day: string; appStore: number; googlePlay: number };
type Range = '30' | '90' | 'all';

const EMAIL_KEY = 'dashboard.signInEmail';
const SVG = 'http://www.w3.org/2000/svg';
const number = new Intl.NumberFormat('nb-NO');
const shortDate = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('nb-NO', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const stamp = new Intl.DateTimeFormat('nb-NO', { dateStyle: 'long', timeStyle: 'short' });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STATES = ['loading', 'sign-in', 'sent', 'denied', 'dashboard'] as const;
function show(state: (typeof STATES)[number]) {
  for (const s of STATES) $(s).hidden = s !== state;
}

let days: Day[] = [];
let range: Range = '30';
/** The last day each store has reported. Play's reports trail by several days, so its total is older than Apple's. */
let through: { appStore?: string; googlePlay?: string } = {};

async function start() {
  // Development only: `npm run dev` and ?demo shows made-up figures without signing in.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('demo')) {
    days = demoDays();
    through = { appStore: days.at(-1)?.day, googlePlay: days.at(-5)?.day };
    days = days.map((d) => (d.day > (through.googlePlay ?? '') ? { ...d, googlePlay: 0 } : d));
    showDashboard(new Date());
    return;
  }

  // Firebase Hosting serves the project's web app settings here, so none are in the code.
  const config = (await (await fetch('/__/firebase/init.json')).json()) as FirebaseOptions;
  const app = initializeApp(config);
  const auth = getAuth(app);
  auth.languageCode = 'no';

  if (isSignInWithEmailLink(auth, location.href)) {
    // Opened on another device, the address isn't remembered; asking keeps a forwarded link useless.
    const email = localStorage.getItem(EMAIL_KEY) ?? prompt('Bekreft e-postadressen din') ?? '';
    try {
      await signInWithEmailLink(auth, email, location.href);
      localStorage.removeItem(EMAIL_KEY);
    } catch {
      show('sign-in');
      signInError('Lenken virker ikke lenger. Be om en ny.');
    }
    history.replaceState(null, '', location.pathname);
  }

  $('sign-in-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $<HTMLInputElement>('email').value.trim();
    $('sign-in-error').hidden = true;
    try {
      await sendSignInLinkToEmail(auth, email, { url: location.origin + location.pathname, handleCodeInApp: true });
      localStorage.setItem(EMAIL_KEY, email);
      $('sent-to').textContent = email;
      show('sent');
    } catch {
      signInError('Klarte ikke å sende lenken. Sjekk adressen og prøv igjen.');
    }
  });
  $('sign-out').addEventListener('click', () => signOut(auth));

  onAuthStateChanged(auth, async (user) => {
    $('sign-out').hidden = !user;
    if (!user) return show('sign-in');
    show('loading');
    await load(user, getFirestore(app));
  });
}

function signInError(message: string) {
  $('sign-in-error').textContent = message;
  $('sign-in-error').hidden = false;
}

async function load(user: User, db: ReturnType<typeof getFirestore>) {
  const token = await user.getIdTokenResult(true);
  if (token.claims.downloadsDashboard !== true) {
    $('denied-as').textContent = user.email ?? '';
    return show('denied');
  }
  const snapshot = await getDocs(collection(db, 'downloads'));
  let updated: Date | null = null;
  days = snapshot.docs
    .map((doc) => {
      const data = doc.data() as { appStore?: number; googlePlay?: number; updatedAt?: Timestamp };
      const at = data.updatedAt?.toDate();
      if (at && (!updated || at > updated)) updated = at;
      if (data.appStore !== undefined && doc.id > (through.appStore ?? '')) through.appStore = doc.id;
      if (data.googlePlay !== undefined && doc.id > (through.googlePlay ?? '')) through.googlePlay = doc.id;
      return { day: doc.id, appStore: data.appStore ?? 0, googlePlay: data.googlePlay ?? 0 };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
  showDashboard(updated);
}

/** True for a day the store hasn't reported yet, as opposed to a day with no downloads. */
const pending = (store: 'appStore' | 'googlePlay', day: string) => day > (through[store] ?? '');

function showDashboard(updated: Date | null) {
  const sum = (list: Day[], pick: (d: Day) => number) => list.reduce((n, d) => n + pick(d), 0);
  const total = (d: Day) => d.appStore + d.googlePlay;
  $('total').textContent = number.format(sum(days, total));
  $('total-app-store').textContent = number.format(sum(days, (d) => d.appStore));
  $('total-google-play').textContent = number.format(sum(days, (d) => d.googlePlay));
  for (const [id, day] of [['through-app-store', through.appStore], ['through-google-play', through.googlePlay]] as const) {
    const line = $(id);
    line.replaceChildren(day ? 'Tall til og med ' : 'Ingen tall ennå');
    if (day) {
      const date = document.createElement('strong');
      date.textContent = shortDate.format(new Date(`${day}T00:00:00Z`));
      line.append(date);
    }
  }
  const first = days.find((d) => total(d) > 0);
  $('since').textContent = first ? `Siden ${longDate.format(new Date(`${first.day}T00:00:00Z`))}` : 'Ingen nedlastinger ennå';

  const last7 = sum(days.slice(-7), total);
  const before7 = sum(days.slice(-14, -7), total);
  $('last-7').textContent = number.format(last7);
  $('last-7-change').textContent =
    days.length >= 14 && before7 > 0 ? `${last7 >= before7 ? '+' : '−'}${number.format(Math.abs(last7 - before7))} fra uka før` : '';
  $('updated').textContent = updated ? `Sist oppdatert ${stamp.format(updated)}.` : '';

  const body = $('table-body');
  body.replaceChildren(
    ...[...days].reverse().map((d) => {
      const tr = document.createElement('tr');
      for (const text of [
        shortDate.format(new Date(`${d.day}T00:00:00Z`)),
        pending('appStore', d.day) ? '–' : d.appStore,
        pending('googlePlay', d.day) ? '–' : d.googlePlay,
        total(d),
      ]) {
        const td = document.createElement('td');
        td.textContent = typeof text === 'number' ? number.format(text) : text;
        tr.append(td);
      }
      return tr;
    }),
  );

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-range]')) {
    button.onclick = () => {
      range = button.dataset.range as Range;
      for (const b of document.querySelectorAll<HTMLButtonElement>('[data-range]')) b.setAttribute('aria-pressed', String(b === button));
      drawChart();
    };
  }
  show('dashboard');
  drawChart();
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>, parent: Element) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent.append(node);
  return node;
}

/** 1, 2 or 5 times a power of ten, so the gridlines fall on round numbers. */
function niceStep(max: number, lines: number) {
  const raw = Math.max(1, max / lines);
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
}

/** A bar with its top corners rounded, standing on the baseline. */
function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function drawChart() {
  const shown = range === 'all' ? days : days.slice(-Number(range));
  const chart = $('chart');
  const tooltip = $('tooltip');
  chart.replaceChildren();
  tooltip.hidden = true;
  if (shown.length === 0) {
    chart.textContent = 'Ingen tall ennå.';
    return;
  }

  const width = 800;
  const height = 260;
  const pad = { top: 12, right: 8, bottom: 26, left: 44 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...shown.map((d) => d.appStore + d.googlePlay));
  const step = niceStep(max, 4);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => pad.top + plotH - (v / top) * plotH;
  const slot = plotW / shown.length;
  const gap = Math.min(4, slot * 0.25);
  const barW = Math.max(1, slot - gap);

  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Nedlastinger per dag, App Store og Google Play' }, chart);
  for (let v = 0; v <= top; v += step) {
    el('line', { class: v === 0 ? 'baseline' : 'grid', x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v) }, svg);
    const label = el('text', { x: pad.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, svg);
    label.textContent = number.format(v);
  }

  // Days at the end that Google Play hasn't reported yet (its reports trail by several days) get a band, so
  // the shorter bars there don't read as a drop.
  const firstPending = through.googlePlay ? shown.findIndex((d) => pending('googlePlay', d.day)) : -1;
  if (firstPending >= 0) {
    const x = pad.left + firstPending * slot;
    el('rect', { class: 'pending', x, y: pad.top, width: width - pad.right - x, height: plotH }, svg);
    el('line', { class: 'pending-edge', x1: x, x2: x, y1: pad.top, y2: pad.top + plotH }, svg);
    const label = el('text', { class: 'pending-label', x: x - 6, y: pad.top + 11, 'text-anchor': 'end' }, svg);
    label.textContent = `Google Play til og med ${shortDate.format(new Date(`${through.googlePlay}T00:00:00Z`))}`;
  }

  // A few dates along the bottom: first, last and evenly between.
  const ticks = Math.min(shown.length, 6);
  const tickIndexes = new Set(Array.from({ length: ticks }, (_, i) => Math.round((i * (shown.length - 1)) / Math.max(1, ticks - 1))));
  shown.forEach((d, i) => {
    const x = pad.left + i * slot + gap / 2;
    if (tickIndexes.has(i)) {
      const label = el('text', { x: x + barW / 2, y: height - 8, 'text-anchor': i === 0 ? 'start' : i === shown.length - 1 ? 'end' : 'middle' }, svg);
      label.textContent = shortDate.format(new Date(`${d.day}T00:00:00Z`));
    }
    // A hit area the full height of the plot, wider than the bar, for the tooltip.
    const hit = el('rect', { class: 'hit', x: pad.left + i * slot, y: pad.top, width: slot, height: plotH }, svg);

    // App Store at the bottom, Google Play on top, 2 px of surface between them.
    // The bars ignore the pointer so hovering them reaches the hit area beneath.
    const base = y(0);
    const aH = base - y(d.appStore);
    const gH = base - y(d.googlePlay);
    const segGap = aH > 0 && gH > 0 ? 2 : 0;
    if (aH > 0) {
      if (gH > 0) el('rect', { class: 'app-store', 'pointer-events': 'none', x, y: base - aH, width: barW, height: aH }, svg);
      else el('path', { class: 'app-store', 'pointer-events': 'none', d: roundedTop(x, base - aH, barW, aH, 4) }, svg);
    }
    if (gH > 0) {
      const h = Math.max(1, gH - segGap);
      el('path', { class: 'google-play', 'pointer-events': 'none', d: roundedTop(x, base - aH - segGap - h, barW, h, 4) }, svg);
    }

    const showTip = () => {
      hit.classList.add('active');
      tooltip.innerHTML = '';
      const title = document.createElement('strong');
      title.textContent = longDate.format(new Date(`${d.day}T00:00:00Z`));
      tooltip.append(title);
      for (const [cls, name, value] of [
        ['app-store', 'App Store', pending('appStore', d.day) ? null : d.appStore],
        ['google-play', 'Google Play', pending('googlePlay', d.day) ? null : d.googlePlay],
        ['', 'Totalt', d.appStore + d.googlePlay],
      ] as const) {
        const line = document.createElement('span');
        line.className = 'line';
        if (cls) {
          const swatch = document.createElement('span');
          swatch.className = `swatch ${cls}`;
          line.append(swatch);
        }
        line.append(`${name}: ${value === null ? 'venter på tall' : number.format(value)}`);
        tooltip.append(line);
      }
      tooltip.hidden = false;
      const box = svg.getBoundingClientRect();
      const card = chart.parentElement!.getBoundingClientRect();
      const scale = box.width / width;
      const left = box.left - card.left + (x + barW / 2) * scale;
      const tipW = tooltip.offsetWidth;
      tooltip.style.left = `${Math.max(8, Math.min(card.width - tipW - 8, left - tipW / 2))}px`;
      tooltip.style.top = `${box.top - card.top + 4}px`;
    };
    const hideTip = () => {
      hit.classList.remove('active');
      tooltip.hidden = true;
    };
    hit.addEventListener('mouseenter', showTip);
    hit.addEventListener('mouseleave', hideTip);
    hit.addEventListener('touchstart', showTip, { passive: true });
  });
}

function demoDays(): Day[] {
  const result: Day[] = [];
  const start = Date.parse('2026-10-20T00:00:00Z');
  for (let i = 0; i < 50; i++) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    const android = day >= '2026-10-23' ? Math.round(40 + 160 * Math.exp(-(i - 6) / 8) + 15 * Math.sin(i)) : 0;
    const ios = day >= '2026-11-03' ? Math.round(30 + 120 * Math.exp(-(i - 14) / 6) + 10 * Math.cos(i)) : 0;
    result.push({ day, appStore: ios, googlePlay: android });
  }
  return result;
}

start().catch(() => {
  show('sign-in');
  signInError('Noe gikk galt. Last siden på nytt.');
});
