// Αποδόσεις Pinnacle (και άλλων) για τους επόμενους αγώνες από το The Odds API. 1 credit ανά κλήση (eu, h2h).
// Γράφει στιγμιότυπα στο data/odds-snapshots.json, για την κίνηση των «έξυπνων» χρημάτων πριν τη σέντρα.
// Χωρίς ODDS_API_KEY δεν κάνει τίποτα.
import fs from 'node:fs/promises';
import { slugOf } from '../src/teams.mjs';
const KEY = String(process.env.ODDS_API_KEY || '').trim();
if (!KEY) { console.log('Odds API: δεν έχει οριστεί ODDS_API_KEY, παράλειψη.'); process.exit(0); }
const URL = `https://api.the-odds-api.com/v4/sports/soccer_greece_super_league/odds?regions=eu&markets=h2h&oddsFormat=decimal&apiKey=${encodeURIComponent(KEY)}`;
// αντιστοίχιση ονομάτων (λέξεις-κλειδιά, πρώτη που ταιριάζει)
const KEYS = [['kifisia', 'Kifisia'], ['olympiak', 'Olympiakos'], ['olympiac', 'Olympiakos'], ['panathin', 'Panathinaikos'], ['panetol', 'Panetolikos'], ['panaitol', 'Panetolikos'], ['panserr', 'Panserraikos'], ['paok', 'PAOK'], ['aek', 'AEK'], ['aris', 'Aris'], ['ofi', 'OFI Crete'], ['iraklis', 'Iraklis'], ['heraklis', 'Iraklis'], ['atromit', 'Atromitos'], ['levad', 'Levadeiakos'], ['asteras', 'Asteras Tripolis'], ['kalamat', 'Kalamata'], ['volos', 'Volos NFC'], ['larisa', 'Larisa'], ['larissa', 'Larisa'], ['lamia', 'Lamia'], ['kallith', 'Athens Kallithea']];
const team = n => { const s = n.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); return KEYS.find(([k]) => (k === 'aek' || k === 'ofi' || k === 'aris') ? new RegExp(`\\b${k}\\b`).test(s) : s.includes(k))?.[1] || null; };
const r = await fetch(URL);
if (!r.ok) { console.log('Odds API: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200)); process.exit(0); }
console.log(`Odds API: credits που απομένουν ${r.headers.get('x-requests-remaining')}, χρησιμοποιήθηκαν ${r.headers.get('x-requests-used')}`);
const events = await r.json();
const SNAPF = 'data/odds-snapshots.json';
const SNAP = JSON.parse(await fs.readFile(SNAPF, 'utf8').catch(() => '{}'));
const now = new Date(), t = now.toISOString().slice(0, 16);
let n = 0, miss = [];
for (const e of events) {
  const start = new Date(e.commence_time); if (start <= now) continue;
  const h = team(e.home_team), a = team(e.away_team); if (!h || !a) { miss.push(`${e.home_team} – ${e.away_team}`); continue; }
  const price = b => { const o = b?.markets?.find(m => m.key === 'h2h')?.outcomes; if (!o) return null; const g = nm => o.find(x => x.name === nm)?.price; const v = [g(e.home_team), g('Draw'), g(e.away_team)]; return v.every(x => x > 1) ? v : null; };
  const pin = price(e.bookmakers.find(b => b.key === 'pinnacle')), bfe = price(e.bookmakers.find(b => b.key.startsWith('betfair_ex')));
  if (!pin && !bfe) continue;
  const date = start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Athens' }), k = `${date}-${slugOf(h)}-${slugOf(a)}`;
  const L = (SNAP[k] ||= []), last = L.filter(x => x.src === 'oddsapi').at(-1);
  if (last && JSON.stringify([last.pin, last.bfe]) === JSON.stringify([pin, bfe])) continue;
  L.push({ t, src: 'oddsapi', pin, bfe }); n++;
}
await fs.writeFile(SNAPF, JSON.stringify(SNAP));
console.log(`Odds API: ${events.length} αγώνες, ${n} νέα στιγμιότυπα${miss.length ? ' · χωρίς αντιστοίχιση: ' + miss.join(', ') : ''}`);
