// Χτίζει το στατικό site στο dist/ από τα CSV του data/.
// SITE_URL: πλήρης διεύθυνση (για canonical/sitemap), SITE_BASE: διαδρομή βάσης (π.χ. /superleague-gr/ στο GitHub Pages).
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { grName, slugOf, genOf, ESPN_ID, SHOP_KEYS } from './src/teams.mjs';
import { POS, NAT, pSlug, ageAt, dateGr } from './src/players.mjs';
import { seasonCode, seasonLabel, seasonStart } from './src/season.mjs';
import { marketXG, fit, predict, devig } from './src/model.mjs';
import { oddsOf, bestOf, BOOKS } from './src/odds.mjs';
import { settle, pickLabel } from './src/tips.mjs';

const SITE_URL = (process.env.SITE_URL || 'https://kotetsi.github.io/superleague-gr').replace(/\/$/, '');
const BASE = process.env.SITE_BASE ?? '/superleague-gr/';
const OUT = 'dist';
const NAME = 'Στατιστικά Super League';
const CSSV = createHash('md5').update(await fs.readFile('src/style.css')).digest('hex').slice(0, 8);
const SHOPD = JSON.parse(await fs.readFile('data/shop.json', 'utf8').catch(() => '{"items":[]}'));
const TODAY = process.env.BUILD_DATE || new Date().toISOString().slice(0, 10);

// ---------- δεδομένα
function parseCSV(t) {
  const L = t.replace(/^﻿/, '').trim().split(/\r?\n/).map(l => l.split(','));
  const H = L[0];
  return L.slice(1).filter(r => r.length > 4).map(r => Object.fromEntries(H.map((h, i) => [h, r[i] ?? ''])));
}
const num = v => (v === '' || v == null ? null : +v);
const dateOf = d => { const [dd, mm, yy] = d.split('/'); return `${yy.length === 2 ? (+yy > 50 ? '19' : '20') + yy : yy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`; };
// Οι ώρες του football-data είναι ώρα Αγγλίας· η Ελλάδα είναι πάντα 2 ώρες μπροστά.
const toAth = (date, time) => { if (!time) return [date, '']; const d = new Date(`${date}T${time}:00Z`); d.setUTCHours(d.getUTCHours() + 2); return [d.toISOString().slice(0, 10), d.toISOString().slice(11, 16)]; };
const first = (r, ...k) => { for (const x of k) if (r[x] !== undefined && r[x] !== '') return num(r[x]); return null; };

const cur = seasonCode(new Date(TODAY)), prevCode = seasonCode(new Date(new Date(TODAY).setFullYear(new Date(TODAY).getFullYear() - 1)));
async function loadSeason(code, file = `data/G1-${code}.csv`) {
  const t = await fs.readFile(file, 'utf8').catch(() => null);
  if (!t) return [];
  return parseCSV(t).filter(r => r.HomeTeam && r.FTHG !== '').map(r => {
    const m = {
      s: code, ...(([date, time]) => ({ date, time }))(toAth(dateOf(r.Date), r.Time || '')), h: r.HomeTeam, a: r.AwayTeam, hg: +r.FTHG, ag: +r.FTAG, hh: num(r.HTHG), ha: num(r.HTAG),
      hs: num(r.HS), as: num(r.AS), hst: num(r.HST), ast: num(r.AST), hc: num(r.HC), ac: num(r.AC), hy: num(r.HY), ay: num(r.AY), hr: num(r.HR), ar: num(r.AR), ref: r.Referee || '',
    };
    const o = [first(r, 'AvgCH', 'PSCH', 'AvgH', 'B365H'), first(r, 'AvgCD', 'PSCD', 'AvgD', 'B365D'), first(r, 'AvgCA', 'PSCA', 'AvgA', 'B365A')];
    m.odds = o.every(x => x > 1) ? o : null;
    m.o = oddsOf(r);
    m.ou = [first(r, 'AvgC>2.5', 'PC>2.5', 'Avg>2.5'), first(r, 'AvgC<2.5', 'PC<2.5', 'Avg<2.5')];
    m.mx = marketXG(m);
    return m;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}
const M = [...await loadSeason(prevCode), ...await loadSeason(cur)];
const CUR = M.filter(m => m.s === cur), PREV = M.filter(m => m.s === prevCode);
const fixRows = parseCSV(await fs.readFile('data/fixtures.csv', 'utf8').catch(() => 'Div\n'));
const F = fit(M, TODAY);
const ESPN = JSON.parse(await fs.readFile('data/espn.json', 'utf8').catch(() => '{"days":{}}'));
const athDate = iso => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Athens' });

// ---------- γεγονότα αγώνων (ESPN): λεπτά γκολ, σκόρερ, κάρτες
const EVK = {};
for (const e of Object.values(ESPN.days || {}).flat()) if (e.st === 'post') EVK[`${athDate(e.t)}|${e.h}|${e.a}`] = e;
// Αγώνες που έχουν τελειώσει στην ESPN αλλά δεν έχουν μπει ακόμα στο football-data: προσωρινά από την ESPN (χωρίς σουτ/κόρνερ).
{
  const have = new Set(CUR.map(m => m.h + '|' + m.a));
  for (const e of Object.values(ESPN.days || {}).flat()) {
    if (e.st !== 'post' || have.has(e.h + '|' + e.a) || seasonCode(new Date(e.t)) !== cur) continue;
    const [date, time] = (() => { const d = new Date(e.t); return [athDate(e.t), d.toLocaleTimeString('en-GB', { timeZone: 'Europe/Athens', hour: '2-digit', minute: '2-digit' })]; })();
    const fx = fixRows.find(r => r.HomeTeam === e.h && r.AwayTeam === e.a);
    const goals = e.ev.filter(x => ['g', 'pen', 'og'].includes(x.k));
    const side = (L, sd, k) => L.filter(x => x.side === sd && x.k === k).length;
    const m = { s: cur, date, time, h: e.h, a: e.a, hg: e.hs, ag: e.as, hh: goals.filter(x => x.m <= 45 && x.side === 'h').length, ha: goals.filter(x => x.m <= 45 && x.side === 'a').length,
      hs: null, as: null, hst: null, ast: null, hc: null, ac: null, hy: side(e.ev, 'h', 'y'), ay: side(e.ev, 'a', 'y'), hr: side(e.ev, 'h', 'r'), ar: side(e.ev, 'a', 'r'), ref: '', espnOnly: true };
    const o = fx ? [num(fx.AvgH), num(fx.AvgD), num(fx.AvgA)] : [];
    m.odds = o.length && o.every(x => x > 1) ? o : null; m.o = fx ? oddsOf(fx) : null; m.ou = fx ? [num(fx['Avg>2.5']), num(fx['Avg<2.5'])] : [null, null]; m.mx = marketXG(m);
    CUR.push(m); M.push(m); have.add(e.h + '|' + e.a);
    EVK[`${date}|${e.h}|${e.a}`] = e;
  }
  CUR.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}
for (const m of CUR) {
  const e = EVK[`${m.date}|${m.h}|${m.a}`] || [-1, 1].map(k => { const d = new Date(m.date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return EVK[`${d.toISOString().slice(0, 10)}|${m.h}|${m.a}`]; }).find(Boolean);
  if (!e || e.hs !== m.hg || e.as !== m.ag) continue;
  const goals = e.ev.filter(x => ['g', 'pen', 'og'].includes(x.k)).map(x => ({ ...x }));
  const cnt = gs => [gs.filter(x => x.side === 'h').length, gs.filter(x => x.side === 'a').length];
  let [ch, ca] = cnt(goals);
  if (ch !== m.hg || ca !== m.ag) { goals.forEach(x => { if (x.k === 'og') x.side = x.side === 'h' ? 'a' : 'h'; }); [ch, ca] = cnt(goals); }
  if (ch !== m.hg || ca !== m.ag) continue;
  m.ev = { goals: goals.sort((a, b) => a.m - b.m || a.x - b.x), cards: e.ev.filter(x => x.k === 'r' || x.k === 'y') };
}
const bucket = g => (g.m <= 15 ? 0 : g.m <= 30 ? 1 : g.m <= 45 ? 2 : g.m <= 60 ? 3 : g.m <= 75 ? 4 : 5);
const BUCKETS = ["1'-15'", "16'-30'", "31'-45'", "46'-60'", "61'-75'", "76'-90'"];
const minTxt = g => `${g.m}'${g.x ? '+' + g.x : ''}`;

const FIX = fixRows.filter(r => r.HomeTeam).map(r => {
  const [fd, ft] = toAth(dateOf(r.Date), r.Time || ''); const f = { date: fd, time: ft, h: r.HomeTeam, a: r.AwayTeam };
  const o = [num(r.AvgH), num(r.AvgD), num(r.AvgA)], ou = [num(r['Avg>2.5']), num(r['Avg<2.5'])];
  f.odds = o.every(x => x > 1) ? o : null;
  f.o = oddsOf(r);
  f.mkt = f.odds ? devig(...f.odds) : null;
  f.mo = ou[0] && ou[1] ? devig(...ou)[0] : null;
  f.pred = predict(F, f.h, f.a);
  f.p = f.mkt ?? [f.pred.h, f.pred.d, f.pred.a];
  f.o25 = f.mo ?? f.pred.o25;
  return f;
}).filter(f => f.date >= TODAY);
// επόμενοι αγώνες που έχει η ESPN αλλά όχι ακόμα το football-data (με αποδόσεις DraftKings, αν υπάρχουν)
for (const e of Object.values(ESPN.days || {}).flat()) {
  if (e.st !== 'pre' || athDate(e.t) < TODAY || FIX.some(f => f.h === e.h && f.a === e.a) || CUR.some(m => m.h === e.h && m.a === e.a)) continue;
  const f = { date: athDate(e.t), time: new Date(e.t).toLocaleTimeString('en-GB', { timeZone: 'Europe/Athens', hour: '2-digit', minute: '2-digit' }), h: e.h, a: e.a, espn: true };
  const dk = e.dk?.cur || e.dk?.open;
  f.odds = dk || null; f.o = dk ? { open: { DK: dk }, close: {}, ouO: {}, ouC: {}, avgO: dk } : null;
  f.mkt = dk ? devig(...dk) : null;
  f.mo = e.dk?.ou && e.dk.ou[0] === 2.5 && e.dk.ou[1] && e.dk.ou[2] ? devig(e.dk.ou[1], e.dk.ou[2])[0] : null;
  f.pred = predict(F, f.h, f.a); f.p = f.mkt ?? [f.pred.h, f.pred.d, f.pred.a]; f.o25 = f.mo ?? f.pred.o25;
  f.dk = e.dk; FIX.push(f);
}
FIX.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

// ---------- στατιστικά
function teamStats(t, L) {
  const s = { p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, games: [], home: [0, 0, 0], away: [0, 0, 0], o25: 0, btts: 0, cs: 0, fts: 0, shots: 0, sot: 0, corners: 0, cards: 0, shA: 0, sotA: 0, cornA: 0, yel: 0, red: 0, ht: [0, 0], nh: 0, htW: 0, htD: 0, htL: 0, htft: {}, comeW: 0, comeD: 0, behind: 0, ahead: 0, leadLost: 0, leadDrew: 0, g2: [0, 0], both: 0, o05h: 0, o15: 0, o35: 0, wtn: 0, w2: 0, l2: 0, c95: 0, c105: 0, crd45: 0, nc: 0, nk: 0, nodds: 0, pW: 0, pX: 0, pL: 0, nou: 0, pO: 0, pU: 0, favN: 0, favW: 0, dogN: 0, dogW: 0, dogNL: 0, mor2h: 0, mor1h: 0, ne: 0, bF: [0, 0, 0, 0, 0, 0], bA: [0, 0, 0, 0, 0, 0], first: 0, firstW: 0, concFirst: 0, concFirstPts: 0, noGoal: 0 };
  for (const m of L.filter(m => m.h === t || m.a === t)) {
    const home = m.h === t, gf = home ? m.hg : m.ag, ga = home ? m.ag : m.hg, r = gf > ga ? 'W' : gf === ga ? 'D' : 'L';
    s.p++; s.gf += gf; s.ga += ga; s[{ W: 'w', D: 'd', L: 'l' }[r]]++; s.pts += { W: 3, D: 1, L: 0 }[r];
    s.games.push({ m, r, home, opp: home ? m.a : m.h });
    (home ? s.home : s.away)[{ W: 0, D: 1, L: 2 }[r]]++;
    s.o25 += m.hg + m.ag > 2; s.btts += m.hg > 0 && m.ag > 0; s.cs += ga === 0; s.fts += gf === 0;
    const g = (a, b) => (home ? m[a] : m[b]) ?? 0;
    s.shots += g('hs', 'as'); s.sot += g('hst', 'ast'); s.corners += g('hc', 'ac'); s.cards += g('hy', 'ay') + 2 * g('hr', 'ar'); s.yel += g('hy', 'ay'); s.red += g('hr', 'ar');
    s.shA += g('as', 'hs'); s.sotA += g('ast', 'hst'); s.cornA += g('ac', 'hc');
    const T = m.hg + m.ag; s.o15 += T > 1; s.o35 += T > 3; s.wtn += r === 'W' && ga === 0; s.w2 += gf - ga >= 2; s.l2 += ga - gf >= 2;
    if (m.hh != null && m.ha != null) {
      const hf = home ? m.hh : m.ha, ha = home ? m.ha : m.hh, hr = hf > ha ? 'W' : hf === ha ? 'D' : 'L';
      s.nh++; s['ht' + hr]++; const k = { W: '1', D: 'X', L: '2' }[hr] + '/' + { W: '1', D: 'X', L: '2' }[r]; s.htft[k] = (s.htft[k] || 0) + 1;
      if (hr === 'L') { s.behind++; s.comeW += r === 'W'; s.comeD += r === 'D'; }
      if (hr === 'W') { s.ahead++; s.leadLost += r === 'L'; s.leadDrew += r === 'D'; }
      s.g2[0] += gf - hf; s.g2[1] += ga - ha; s.both += hf > 0 && gf - hf > 0; s.o05h += m.hh + m.ha > 0;
      const h1 = m.hh + m.ha, h2 = T - h1; s.mor2h += h2 > h1; s.mor1h += h1 > h2;
    }
    if (m.hc != null && m.ac != null) { s.nc++; s.c95 += m.hc + m.ac > 9.5; s.c105 += m.hc + m.ac > 10.5; }
    if (m.hy != null && m.ay != null) { s.nk++; s.crd45 += m.hy + m.ay + (m.hr ?? 0) + (m.ar ?? 0) > 4.5; }
    if (m.odds) {
      const [oh, od, oa] = m.odds, ow = home ? oh : oa, ol = home ? oa : oh;
      s.nodds++; s.pW += r === 'W' ? ow - 1 : -1; s.pX += r === 'D' ? od - 1 : -1; s.pL += r === 'L' ? ol - 1 : -1;
      if (ow < ol) { s.favN++; s.favW += r === 'W'; } else { s.dogN++; s.dogW += r === 'W'; s.dogNL += r !== 'L'; }
    }
    if (m.ou[0] > 1 && m.ou[1] > 1) { s.nou++; s.pO += T > 2 ? m.ou[0] - 1 : -1; s.pU += T < 3 ? m.ou[1] - 1 : -1; }
    if (m.ev) {
      const me = home ? 'h' : 'a'; s.ne++;
      for (const g of m.ev.goals) (g.side === me ? s.bF : s.bA)[bucket(g)]++;
      const f = m.ev.goals[0];
      if (!f) s.noGoal++; else if (f.side === me) { s.first++; s.firstW += r === 'W'; } else { s.concFirst++; s.concFirstPts += { W: 3, D: 1, L: 0 }[r]; }
    }
    s.ht[0] += (home ? m.hh : m.ha) ?? 0; s.ht[1] += (home ? m.ha : m.hh) ?? 0;
  }
  s.games.reverse();
  return s;
}
const TEAMS = [...new Set(CUR.flatMap(m => [m.h, m.a]).concat(FIX.flatMap(f => [f.h, f.a])))];
const ST = Object.fromEntries(TEAMS.map(t => [t, { cur: teamStats(t, CUR), prev: teamStats(t, PREV) }]));
const TABLE = TEAMS.map(t => ({ t, ...ST[t].cur })).sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || grName(a.t).localeCompare(grName(b.t)));
const LG = CUR.length ? { n: CUR.length, gpg: CUR.reduce((s, m) => s + m.hg + m.ag, 0) / CUR.length, home: CUR.filter(m => m.hg > m.ag).length / CUR.length, o25: CUR.filter(m => m.hg + m.ag > 2).length / CUR.length, btts: CUR.filter(m => m.hg && m.ag).length / CUR.length } : null;

// ---------- βοηθητικά HTML
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pc = x => Math.round(100 * x) + '%';
const f1 = x => (Number.isFinite(x) ? x.toFixed(1).replace('.', ',') : '–');
const per = (s, k) => (s.p ? f1(s[k] / s.p) : '–');
const DAYS = ['Κυριακή', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο'];
const MONTHS = ['Ιανουαρίου', 'Φεβρουαρίου', 'Μαρτίου', 'Απριλίου', 'Μαΐου', 'Ιουνίου', 'Ιουλίου', 'Αυγούστου', 'Σεπτεμβρίου', 'Οκτωβρίου', 'Νοεμβρίου', 'Δεκεμβρίου'];
const dObj = s => new Date(s + 'T12:00:00Z');
const dShort = s => { const d = dObj(s); return `${DAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`; };
const dLong = s => { const d = dObj(s); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const U = p => BASE + p;
const teamUrl = t => U(`omades/${slugOf(t)}/`);
const matchPath = m => `agones/${m.date}-${slugOf(m.h)}-${slugOf(m.a)}/`;
const tlink = t => `<a href="${teamUrl(t)}">${esc(grName(t))}</a>`;
const formHtml = L => `<span class="form" aria-label="Φόρμα">${L.map(r => `<i class="${r}" title="${{ W: 'Νίκη', D: 'Ισοπαλία', L: 'Ήττα' }[r]}">${{ W: 'Ν', D: 'Ι', L: 'Η' }[r]}</i>`).join('')}</span>`;
const strip = p => `<div class="strip" role="img" aria-label="1: ${pc(p[0])}, Χ: ${pc(p[1])}, 2: ${pc(p[2])}">${['ph', 'pd', 'pa'].map((c, i) => `<i class="${c}" style="width:${(100 * p[i]).toFixed(1)}%">${p[i] > 0.12 ? pc(p[i]) : ''}</i>`).join('')}</div>`;

const pages = [];
function page(p, { title, desc, body, ld = [], crumbs = [] }) {
  const url = SITE_URL + '/' + p;
  const bc = crumbs.length ? [{ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [['Αρχική', ''], ...crumbs].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: SITE_URL + '/' + u })) }] : [];
  const html = `<!DOCTYPE html>
<html lang="el"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${url}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${url}"><meta property="og:type" content="website"><meta property="og:locale" content="el_GR">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fira+Sans+Condensed:wght@600;800&family=Fira+Sans:wght@400;500;600&display=swap">
<link rel="stylesheet" href="${U('assets/style.css')}?v=${CSSV}">
${[...bc, ...ld].map(j => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join('\n')}
</head><body>
<header class="top"><div class="wrap"><a class="brand" href="${U('')}">Στατιστικά <b>Super League</b></a>
<nav aria-label="Κύριο μενού"><a href="${U('')}">Αγωνιστική</a><a href="${U('vathmologia/')}">Βαθμολογία</a><a href="${U('programma/')}">Πρόγραμμα</a><a href="${U('apotelesmata/')}">Αποτελέσματα</a><a href="${U('agonistiki/')}">Αγωνιστικές</a><a href="${U('omades/')}">Ομάδες</a><a href="${U('paiktes/')}">Παίκτες</a><a href="${U('statistika/')}">Στατιστικά</a><a href="${U('montelo/')}">Ευκαιρίες</a><a href="${U('tipsters/')}">Tips</a>${SHOPD.items.length ? `<a href="${U('eshop/')}">Eshop</a>` : ''}<a href="${U('paixnidi/')}">Παιχνίδι</a><a href="${U('kouiz/')}">Κουίζ</a></nav></div></header>
<main>${crumbs.length ? body.replace('<!--crumbs-->', `<div class="crumbs"><a href="${U('')}">Αρχική</a>${crumbs.map(([n, u], i) => i === crumbs.length - 1 ? ` › ${esc(n)}` : ` › <a href="${U(u)}">${esc(n)}</a>`).join('')}</div>`) : body}</main>
<footer class="band"><div class="wrap"><p>${NAME} · Super League ${seasonLabel(cur)} · ενημέρωση ${dLong(TODAY)}.</p>
<p>Δεδομένα: football-data.co.uk. Τα ποσοστά 1-Χ-2 και over/under είναι οι μέσες αποδόσεις της αγοράς χωρίς γκανιότα· τα αναμενόμενα γκολ και τα πιθανότερα σκορ βγαίνουν από μοντέλο γκολ (Dixon-Coles). Δεν αποτελούν συμβουλή στοιχήματος. 21+ · Παίξε υπεύθυνα.</p></div></footer>
</body></html>`;
  pages.push([p, html]);
}


// ---------- κατατάξεις στατιστικών ομάδων
const PG = k => s => (s.p ? s[k] / s.p : null), PCT = k => s => (s.p ? s[k] / s.p : null);
const STATS = [
  { g: 'Γκολ', slug: 'gkol', name: 'Γκολ ανά αγώνα', h: 'Επιθέσεις: γκολ ανά αγώνα', v: PG('gf'), d: 2, tot: s => `${s.gf} γκολ`, about: 'Πόσα γκολ σκοράρει κατά μέσο όρο κάθε ομάδα σε έναν αγώνα πρωταθλήματος.' },
  { g: 'Γκολ', slug: 'gkol-kata', name: 'Γκολ που δέχεται', h: 'Άμυνες: γκολ που δέχεται ανά αγώνα', v: PG('ga'), d: 2, asc: true, tot: s => `${s.ga} γκολ`, about: 'Πόσα γκολ δέχεται κατά μέσο όρο κάθε ομάδα. Η καλύτερη άμυνα είναι πρώτη.' },
  { g: 'Γκολ', slug: 'anepafi-estia', name: 'Ανέπαφη εστία', h: 'Αγώνες με ανέπαφη εστία', v: PCT('cs'), d: 0, tot: s => `${s.cs} ${s.cs === 1 ? 'αγώνας' : 'αγώνες'}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα δεν δέχτηκε γκολ (clean sheets).' },
  { g: 'Γκολ', slug: 'over-2-5', name: 'Over 2,5', h: 'Over 2,5 γκολ ανά ομάδα', v: PCT('o25'), d: 0, tot: s => `${s.o25}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας μπήκαν 3 ή περισσότερα γκολ.' },
  { g: 'Γκολ', slug: 'goal-goal', name: 'Γκολ-γκολ', h: 'Γκολ-γκολ: σκόραραν και οι δύο ομάδες', v: PCT('btts'), d: 0, tot: s => `${s.btts}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας σκόραραν και οι δύο αντίπαλοι (Γκολ-Γκολ / BTTS).' },
  { g: 'Ημίχρονα', slug: 'gkol-imixrono', name: 'Γκολ στο 1ο ημίχρονο', h: 'Γκολ στο πρώτο ημίχρονο', v: s => (s.p ? s.ht[0] / s.p : null), d: 2, tot: s => `${s.ht[0]} γκολ (δέχτηκε ${s.ht[1]})`, about: 'Πόσα γκολ σκοράρει κάθε ομάδα στο πρώτο ημίχρονο ανά αγώνα.' },
  { g: 'Σουτ', slug: 'sout', name: 'Σουτ ανά αγώνα', h: 'Σουτ ανά αγώνα', v: PG('shots'), d: 1, tot: s => `${s.shots} σουτ`, about: 'Πόσα σουτ επιχειρεί κάθε ομάδα κατά μέσο όρο σε έναν αγώνα.' },
  { g: 'Σουτ', slug: 'sout-estia', name: 'Σουτ στην εστία', h: 'Σουτ στην εστία ανά αγώνα', v: PG('sot'), d: 1, tot: s => `${s.sot} σουτ στην εστία`, about: 'Πόσα σουτ στο τέρμα (εντός εστίας) έχει κάθε ομάδα ανά αγώνα.' },
  { g: 'Σουτ', slug: 'eustoxia', name: 'Ευστοχία σουτ', h: 'Ευστοχία: σουτ στην εστία προς σύνολο σουτ', v: s => (s.shots ? s.sot / s.shots : null), d: 0, tot: s => `${s.sot}/${s.shots}`, about: 'Τι ποσοστό των σουτ κάθε ομάδας βρίσκει τον στόχο.' },
  { g: 'Σουτ', slug: 'sout-antipalon', name: 'Σουτ που δέχεται', h: 'Σουτ που επιτρέπει στους αντιπάλους', v: PG('shA'), d: 1, asc: true, tot: s => `${s.shA} σουτ`, about: 'Πόσα σουτ αφήνει κάθε ομάδα να κάνουν οι αντίπαλοί της ανά αγώνα. Πρώτη η ομάδα που επιτρέπει τα λιγότερα.' },
  { g: 'Κόρνερ', slug: 'korner', name: 'Κόρνερ ανά αγώνα', h: 'Κόρνερ ανά αγώνα', v: PG('corners'), d: 1, tot: s => `${s.corners} κόρνερ`, about: 'Πόσα κόρνερ κερδίζει κάθε ομάδα κατά μέσο όρο σε έναν αγώνα.' },
  { g: 'Κόρνερ', slug: 'korner-kata', name: 'Κόρνερ που δέχεται', h: 'Κόρνερ που δίνει στους αντιπάλους', v: PG('cornA'), d: 1, asc: true, tot: s => `${s.cornA} κόρνερ`, about: 'Πόσα κόρνερ παραχωρεί κάθε ομάδα ανά αγώνα. Πρώτη η ομάδα που δίνει τα λιγότερα.' },
  { g: 'Κόρνερ', slug: 'synolika-korner', name: 'Συνολικά κόρνερ αγώνα', h: 'Συνολικά κόρνερ στους αγώνες κάθε ομάδας', v: s => (s.p ? (s.corners + s.cornA) / s.p : null), d: 1, tot: s => `${s.corners + s.cornA} κόρνερ`, about: 'Πόσα κόρνερ (και των δύο ομάδων) γίνονται κατά μέσο όρο στους αγώνες κάθε ομάδας. Χρήσιμο για τις αγορές συνόλου κόρνερ.' },
  { g: 'Κάρτες', slug: 'kitrines', name: 'Κίτρινες κάρτες', h: 'Κίτρινες κάρτες ανά αγώνα', v: PG('yel'), d: 1, tot: s => `${s.yel} κίτρινες`, about: 'Πόσες κίτρινες κάρτες δέχεται κάθε ομάδα κατά μέσο όρο ανά αγώνα.' },
  { g: 'Κάρτες', slug: 'kokkines', name: 'Κόκκινες κάρτες', h: 'Κόκκινες κάρτες', v: s => (s.p ? s.red : null), d: 0, int: true, tot: s => `σε ${s.p} αγώνες`, about: 'Πόσες κόκκινες κάρτες (και δεύτερες κίτρινες) έχει δεχτεί κάθε ομάδα στη σεζόν.' },
  { g: 'Βαθμοί', slug: 'edra', name: 'Βαθμοί εντός έδρας', h: 'Βαθμοί ανά αγώνα εντός έδρας', v: s => { const n = s.home[0] + s.home[1] + s.home[2]; return n ? (3 * s.home[0] + s.home[1]) / n : null; }, d: 2, tot: s => `${s.home.join('-')} (Ν-Ι-Η)`, about: 'Πόσους βαθμούς παίρνει κάθε ομάδα ανά αγώνα στο γήπεδό της.' },
  { g: 'Βαθμοί', slug: 'ektos-edras', name: 'Βαθμοί εκτός έδρας', h: 'Βαθμοί ανά αγώνα εκτός έδρας', v: s => { const n = s.away[0] + s.away[1] + s.away[2]; return n ? (3 * s.away[0] + s.away[1]) / n : null; }, d: 2, tot: s => `${s.away.join('-')} (Ν-Ι-Η)`, about: 'Πόσους βαθμούς παίρνει κάθε ομάδα ανά αγώνα μακριά από την έδρα της.' },
  { g: 'Βαθμοί', slug: 'forma', name: 'Φόρμα 5 αγώνων', h: 'Φόρμα: βαθμοί στους 5 τελευταίους αγώνες', v: s => (s.p ? s.games.slice(0, 5).reduce((a, g) => a + { W: 3, D: 1, L: 0 }[g.r], 0) : null), d: 0, int: true, tot: s => formHtml(s.games.slice(0, 5).map(g => g.r)), raw: true, about: 'Πόσους βαθμούς μάζεψε κάθε ομάδα στους πέντε πιο πρόσφατους αγώνες της (μέγιστο 15).' },
  { g: 'Ημίχρονα', slug: 'niki-imixrono', name: 'Νίκη στο ημίχρονο', h: 'Προηγείται στο ημίχρονο', v: s => (s.nh ? s.htW / s.nh : null), d: 0, tot: s => `${s.htW}/${s.nh}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα προηγείται στο τέλος του πρώτου ημιχρόνου (αγορά «Ημίχρονο: 1/2»).' },
  { g: 'Ημίχρονα', slug: 'isopalia-imixrono', name: 'Ισοπαλία στο ημίχρονο', h: 'Ισοπαλία στο ημίχρονο', v: s => (s.nh ? s.htD / s.nh : null), d: 0, tot: s => `${s.htD}/${s.nh}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας το πρώτο ημίχρονο λήγει ισόπαλο (αγορά «Ημίχρονο: Χ»).' },
  { g: 'Ημίχρονα', slug: 'gkol-2o-imixrono', name: 'Γκολ στο 2ο ημίχρονο', h: 'Γκολ στο δεύτερο ημίχρονο', v: s => (s.nh ? s.g2[0] / s.nh : null), d: 2, tot: s => `${s.g2[0]} γκολ (δέχτηκε ${s.g2[1]})`, about: 'Πόσα γκολ σκοράρει κάθε ομάδα στο δεύτερο ημίχρονο ανά αγώνα.' },
  { g: 'Ημίχρονα', slug: 'over-0-5-imixrono', name: 'Over 0,5 στο ημίχρονο', h: 'Γκολ στο πρώτο ημίχρονο (Over 0,5 ημιχρόνου)', v: s => (s.nh ? s.o05h / s.nh : null), d: 0, tot: s => `${s.o05h}/${s.nh}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας μπήκε τουλάχιστον ένα γκολ στο πρώτο ημίχρονο.' },
  { g: 'Ημίχρονα', slug: 'perissotera-gkol-2o', name: 'Περισσότερα γκολ στο 2ο', h: 'Ημίχρονο με τα περισσότερα γκολ: το δεύτερο', v: s => (s.nh ? s.mor2h / s.nh : null), d: 0, tot: s => `${s.mor2h}/${s.nh} (1ο: ${s.mor1h})`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας το δεύτερο ημίχρονο είχε περισσότερα γκολ από το πρώτο (αγορά «Ημίχρονο με τα περισσότερα γκολ»).' },
  { g: 'Ημίχρονα', slug: 'skorarei-kai-sta-dyo', name: 'Σκοράρει και στα 2 ημίχρονα', h: 'Σκοράρει και στα δύο ημίχρονα', v: s => (s.nh ? s.both / s.nh : null), d: 0, tot: s => `${s.both}/${s.nh}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα σκόραρε και στο πρώτο και στο δεύτερο ημίχρονο.' },
  { g: 'Ανατροπές', slug: 'anatropes', name: 'Ανατροπές', h: 'Ανατροπές: από χαμένη στο ημίχρονο σε νίκη', v: s => (s.nh ? s.comeW : null), d: 0, int: true, tot: s => `${s.comeW} ${s.comeW === 1 ? 'νίκη' : 'νίκες'}, ${s.comeD} ${s.comeD === 1 ? 'ισοπαλία' : 'ισοπαλίες'} σε ${s.behind} αγώνες που έχανε στο ημίχρονο`, about: 'Πόσες φορές κάθε ομάδα έχανε στο ημίχρονο και τελικά κέρδισε (αγορά Ημίχρονο/Τελικό 2/1 ή 1/2).' },
  { g: 'Ανατροπές', slug: 'vathmoi-apo-meion', name: 'Βαθμοί από μειονέκτημα', h: 'Βαθμοί όταν έχανε στο ημίχρονο', v: s => (s.behind ? (3 * s.comeW + s.comeD) / s.behind : null), d: 2, tot: s => `${s.comeW}-${s.comeD}-${s.behind - s.comeW - s.comeD} σε ${s.behind}`, about: 'Πόσους βαθμούς ανά αγώνα παίρνει κάθε ομάδα όταν πηγαίνει στα αποδυτήρια χάνοντας. Δείχνει ποιες ομάδες «γυρίζουν» τα ματς.' },
  { g: 'Ανατροπές', slug: 'xamena-provadismata', name: 'Χαμένα προβαδίσματα', h: 'Χαμένα προβαδίσματα: προηγούνταν στο ημίχρονο αλλά δεν κέρδισαν', v: s => (s.nh ? s.leadLost + s.leadDrew : null), d: 0, int: true, tot: s => `${s.leadDrew} ${s.leadDrew === 1 ? 'ισοπαλία' : 'ισοπαλίες'}, ${s.leadLost} ${s.leadLost === 1 ? 'ήττα' : 'ήττες'} σε ${s.ahead} αγώνες που προηγούνταν`, about: 'Πόσες φορές κάθε ομάδα προηγούνταν στο ημίχρονο αλλά δεν κράτησε τη νίκη.' },
  { g: 'Ανατροπές', slug: 'kratame-provadisma', name: 'Κρατάει το προβάδισμα', h: 'Νίκες όταν προηγείται στο ημίχρονο', v: s => (s.ahead ? (s.ahead - s.leadLost - s.leadDrew) / s.ahead : null), d: 0, tot: s => `${s.ahead - s.leadLost - s.leadDrew}/${s.ahead}`, about: 'Τι ποσοστό των αγώνων στους οποίους προηγείται στο ημίχρονο καταλήγει σε νίκη για κάθε ομάδα (Ημίχρονο/Τελικό 1/1 ή 2/2).' },
  { g: 'Γκολ', slug: 'over-1-5', name: 'Over 1,5', h: 'Over 1,5 γκολ ανά ομάδα', v: PCT('o15'), d: 0, tot: s => `${s.o15}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας μπήκαν 2 ή περισσότερα γκολ.' },
  { g: 'Γκολ', slug: 'over-3-5', name: 'Over 3,5', h: 'Over 3,5 γκολ ανά ομάδα', v: PCT('o35'), d: 0, tot: s => `${s.o35}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας μπήκαν 4 ή περισσότερα γκολ.' },
  { g: 'Γκολ', slug: 'niki-xoris-gkol-kata', name: 'Νίκη χωρίς παθητικό', h: 'Νίκη χωρίς να δεχτεί γκολ (win to nil)', v: PCT('wtn'), d: 0, tot: s => `${s.wtn}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα κέρδισε χωρίς να δεχτεί γκολ.' },
  { g: 'Γκολ', slug: 'niki-me-2', name: 'Νίκη με 2+ γκολ διαφορά', h: 'Νίκες με διαφορά 2 ή περισσότερων γκολ (χάντικαπ -1,5)', v: PCT('w2'), d: 0, tot: s => `${s.w2}/${s.p}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα κέρδισε με τουλάχιστον δύο γκολ διαφορά. Αντιστοιχεί στο ασιατικό χάντικαπ -1,5.' },
  { g: 'Κόρνερ', slug: 'over-9-5-korner', name: 'Over 9,5 κόρνερ', h: 'Αγώνες με 10+ κόρνερ', v: s => (s.nc ? s.c95 / s.nc : null), d: 0, tot: s => `${s.c95}/${s.nc}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας έγιναν συνολικά 10 ή περισσότερα κόρνερ.' },
  { g: 'Κάρτες', slug: 'over-4-5-kartes', name: 'Over 4,5 κάρτες', h: 'Αγώνες με 5+ κάρτες', v: s => (s.nk ? s.crd45 / s.nk : null), d: 0, tot: s => `${s.crd45}/${s.nk}`, about: 'Σε τι ποσοστό των αγώνων κάθε ομάδας δόθηκαν συνολικά 5 ή περισσότερες κάρτες (κίτρινες και κόκκινες, και των δύο ομάδων).' },
  { g: 'Κέρδος', slug: 'kerdos-niki', name: 'Κέρδος: νίκη ομάδας', h: 'Κέρδος αν πόνταρες 1 € στη νίκη της σε κάθε αγώνα', v: s => (s.nodds ? s.pW : null), d: 2, eur: true, tot: s => `σε ${s.nodds} αγώνες · ROI ${s.nodds ? (s.pW > 0 ? '+' : '') + pc(s.pW / s.nodds) : '–'}`, about: 'Πόσα ευρώ θα είχες κερδίσει ή χάσει αν πόνταρες 1 € στη νίκη κάθε ομάδας σε κάθε αγώνα της, στις μέσες αποδόσεις κλεισίματος. Θετικό σημαίνει ότι η αγορά υποτίμησε την ομάδα.' },
  { g: 'Κέρδος', slug: 'kerdos-isopalia', name: 'Κέρδος: ισοπαλία', h: 'Κέρδος αν πόνταρες 1 € στην ισοπαλία σε κάθε αγώνα της', v: s => (s.nodds ? s.pX : null), d: 2, eur: true, tot: s => `${s.d} ισοπαλίες σε ${s.nodds} αγώνες`, about: 'Πόσα ευρώ θα είχες κερδίσει ή χάσει πονταροντας 1 € στην ισοπαλία σε κάθε αγώνα της ομάδας, στις μέσες αποδόσεις κλεισίματος.' },
  { g: 'Κέρδος', slug: 'kerdos-over', name: 'Κέρδος: Over 2,5', h: 'Κέρδος αν πόνταρες 1 € στο Over 2,5 σε κάθε αγώνα της', v: s => (s.nou ? s.pO : null), d: 2, eur: true, tot: s => `σε ${s.nou} αγώνες`, about: 'Πόσα ευρώ θα είχες κερδίσει ή χάσει πονταροντας 1 € στο Over 2,5 σε κάθε αγώνα της ομάδας, στις μέσες αποδόσεις κλεισίματος.' },
  { g: 'Κέρδος', slug: 'kerdos-under', name: 'Κέρδος: Under 2,5', h: 'Κέρδος αν πόνταρες 1 € στο Under 2,5 σε κάθε αγώνα της', v: s => (s.nou ? s.pU : null), d: 2, eur: true, tot: s => `σε ${s.nou} αγώνες`, about: 'Πόσα ευρώ θα είχες κερδίσει ή χάσει πονταροντας 1 € στο Under 2,5 σε κάθε αγώνα της ομάδας, στις μέσες αποδόσεις κλεισίματος.' },
  { g: 'Κέρδος', slug: 'favori', name: 'Νίκες ως φαβορί', h: 'Πόσο συχνά κερδίζει όταν είναι φαβορί', v: s => (s.favN ? s.favW / s.favN : null), d: 0, tot: s => `${s.favW}/${s.favN}`, about: 'Σε τι ποσοστό των αγώνων όπου η αγορά την είχε φαβορί κέρδισε κάθε ομάδα.' },
  { g: 'Κέρδος', slug: 'aoutsaider', name: 'Αήττητη ως αουτσάιντερ', h: 'Αποτελέσματα όταν δεν είναι φαβορί (διπλή ευκαιρία)', v: s => (s.dogN ? s.dogNL / s.dogN : null), d: 0, tot: s => `${s.dogW} νίκες, ${s.dogNL - s.dogW} ισοπαλίες σε ${s.dogN}`, about: 'Σε τι ποσοστό των αγώνων όπου η αγορά δεν την είχε φαβορί κάθε ομάδα απέφυγε την ήττα.' },
  { g: 'Λεπτά γκολ', slug: 'gkol-meta-to-75', name: "Γκολ μετά το 75'", h: "Γκολ μετά το 75ο λεπτό", v: s => (s.ne ? s.bF[5] / s.ne : null), d: 2, tot: s => `${s.bF[5]} γκολ σε ${s.ne} αγώνες`, about: 'Πόσα γκολ σκοράρει κάθε ομάδα ανά αγώνα στο τελευταίο τέταρτο (76\' και καθυστερήσεις).' },
  { g: 'Λεπτά γκολ', slug: 'dexetai-meta-to-75', name: "Δέχεται μετά το 75'", h: "Γκολ που δέχεται μετά το 75ο λεπτό", v: s => (s.ne ? s.bA[5] / s.ne : null), d: 2, tot: s => `${s.bA[5]} γκολ σε ${s.ne} αγώνες`, about: 'Πόσα γκολ δέχεται κάθε ομάδα ανά αγώνα στο τελευταίο τέταρτο. Πρώτη η ομάδα που «χάνει» τα περισσότερα στο φινάλε.' },
  { g: 'Λεπτά γκολ', slug: 'gkol-proto-15lepto', name: "Γκολ στο 1ο 15λεπτο", h: "Γκολ στα πρώτα 15 λεπτά", v: s => (s.ne ? (s.bF[0] + s.bA[0]) / s.ne : null), d: 2, tot: s => `${s.bF[0]} υπέρ, ${s.bA[0]} κατά`, about: 'Πόσα γκολ (και των δύο ομάδων) μπαίνουν ανά αγώνα στα πρώτα 15 λεπτά των αγώνων κάθε ομάδας.' },
  { g: 'Λεπτά γκολ', slug: 'skorarei-proti', name: 'Σκοράρει πρώτη', h: 'Πόσο συχνά σκοράρει πρώτη', v: s => (s.ne ? s.first / s.ne : null), d: 0, tot: s => `${s.first}/${s.ne}`, about: 'Σε τι ποσοστό των αγώνων της κάθε ομάδα άνοιξε πρώτη το σκορ (αγορά «Πρώτο γκολ»).' },
  { g: 'Λεπτά γκολ', slug: 'niki-otan-skorarei-proti', name: 'Νίκη όταν σκοράρει πρώτη', h: 'Νίκες όταν ανοίγει πρώτη το σκορ', v: s => (s.first ? s.firstW / s.first : null), d: 0, tot: s => `${s.firstW}/${s.first}`, about: 'Τι ποσοστό των αγώνων στους οποίους σκόραρε πρώτη κατέληξε σε νίκη για κάθε ομάδα.' },
  { g: 'Λεπτά γκολ', slug: 'vathmoi-otan-dexetai-proti', name: 'Βαθμοί όταν δέχεται πρώτη', h: 'Βαθμοί ανά αγώνα όταν δέχεται πρώτη γκολ', v: s => (s.concFirst ? s.concFirstPts / s.concFirst : null), d: 2, tot: s => `${s.concFirstPts} βαθμοί σε ${s.concFirst} αγώνες`, about: 'Πόσους βαθμούς ανά αγώνα παίρνει κάθε ομάδα όταν ο αντίπαλος σκοράρει πρώτος. Δείχνει ποιες ομάδες αντιδρούν.' },
];
const sval = (st, v) => (v == null ? '–' : st.eur ? (v > 0 ? '+' : '') + v.toFixed(2).replace('.', ',') + ' €' : st.int ? String(v) : st.d === 0 && !st.int ? pc(v) : v.toFixed(st.d).replace('.', ','));
const RANK = Object.fromEntries(STATS.map(st => {
  const L = TEAMS.map(t => ({ t, s: ST[t].cur, v: st.v(ST[t].cur) })).filter(r => r.v != null).sort((a, b) => (st.asc ? a.v - b.v : b.v - a.v) || grName(a.t).localeCompare(grName(b.t)));
  L.forEach((r, i) => { r.pos = i && L[i - 1].v === r.v ? L[i - 1].pos : i + 1; });
  return [st.slug, L];
}));
const GROUPS = ['Γκολ', 'Λεπτά γκολ', 'Ημίχρονα', 'Ανατροπές', 'Κέρδος', 'Κόρνερ', 'Κάρτες', 'Σουτ', 'Βαθμοί'];
const GDESC = { 'Λεπτά γκολ': 'Από τα λεπτά των γκολ κάθε αγώνα: πότε σκοράρει και πότε δέχεται κάθε ομάδα, ποια ανοίγει πρώτη το σκορ.', 'Κέρδος': 'Τι θα είχες κερδίσει ή χάσει πονταροντας 1 € σε κάθε αγώνα κάθε ομάδας, στις μέσες αποδόσεις κλεισίματος. Οι παλιές αποδόσεις δεν εγγυώνται το μέλλον.', 'Ανατροπές': 'Από το σκορ ημιχρόνου και το τελικό: ποιος γυρίζει τα ματς και ποιος χάνει προβαδίσματα.' };
const gid = g => ({ 'Γκολ': 'gkol', 'Λεπτά γκολ': 'lepta-gkol', 'Ημίχρονα': 'imixrona', 'Ανατροπές': 'anatropes', 'Κέρδος': 'kerdos', 'Κόρνερ': 'korner', 'Κάρτες': 'kartes', 'Σουτ': 'sout', 'Βαθμοί': 'vathmoi' }[g]);
const statUrl = st => U(`statistika/${st.slug}/`);
const statBars = (st, L) => { const mx = Math.max(...L.map(r => Math.abs(r.v))) || 1; return `<div class="rows">${L.map(r => `<div class="row"><span>${r.pos}. ${tlink(r.t)}</span><div class="bar"><i style="width:${(100 * Math.abs(r.v) / mx).toFixed(0)}%${r.v < 0 ? ';background:#c8402f' : ''}"></i></div><span class="v">${sval(st, r.v)}</span></div>`).join('')}</div>`; };

// ---------- έλεγχος μοντέλου (walk-forward) και ευκαιρίες
// Για κάθε αγώνα: μοντέλο εκπαιδευμένο μόνο σε προηγούμενους αγώνες, σύγκριση με τις αποδόσεις πριν τον αγώνα (άνοιγμα) και στο κλείσιμο.
const mkey = m => `${m.date}-${slugOf(m.h)}-${slugOf(m.a)}`;
const EV_TH = 0.05, MOVE_TH = 0.01, MAX_PRICE = 4, WF_FROM = '2018-08-01';
const LOADED_FULL = {};
for (const f of fsSync.existsSync('data/full') ? fsSync.readdirSync('data/full') : []) { const c = f.slice(3, 7); if (/^G1-\d{4}\.csv$/.test(f)) LOADED_FULL[c] = await loadSeason(c, 'data/full/' + f); }
const WF = (() => {
  const OLD = [];
  for (const f of (fsSync.existsSync('data/full') ? fsSync.readdirSync('data/full') : []).filter(f => /^G1-\d{4}\.csv$/.test(f))) { const c = f.slice(3, 7); if (c !== cur && c !== prevCode) OLD.push(...LOADED_FULL[c]); }
  const MF = [...OLD, ...M].sort((a, b) => a.date.localeCompare(b.date));
  const L = MF.filter(m => m.o?.avgO && m.o?.avgC && m.date >= WF_FROM), cache = {}, rows = [];
  for (const m of L) {
    const Fm = (cache[m.date] ||= fit(MF, m.date)), p = predict(Fm, m.h, m.a), pm = [p.h, p.d, p.a], r = m.hg > m.ag ? 0 : m.hg === m.ag ? 1 : 2;
    const best = bestOf(m.o.open), bestC = bestOf(m.o.close), pc = devig(...m.o.avgC);
    const sel = i => best[i] && pm[i] * best[i][0] - 1 > EV_TH && best[i][0] < MAX_PRICE, out = [0, 1, 2].filter(i => best[i] && pm[i] * best[i][0] - 1 > EV_TH && best[i][0] >= MAX_PRICE).map(i => ({ i, price: best[i][0], won: r === i }));
    const bets = [0, 1, 2].filter(sel).map(i => ({ i, price: best[i][0], book: best[i][1], ev: pm[i] * best[i][0] - 1, won: r === i, clv: best[i][0] * pc[i] - 1, move: bestC[i] ? best[i][0] / bestC[i][0] - 1 : null }));
    const mvs = m.o.shO && m.o.shC ? [0, 1, 2].map(i => devig(...m.o.shC)[i] - devig(...m.o.shO)[i]) : null;
    const bestCl = bestOf(m.o.close), sig = mvs ? [0, 1, 2].filter(i => bestCl[i] && bestCl[i][0] < MAX_PRICE && pm[i] * bestCl[i][0] - 1 > EV_TH && mvs[i] > MOVE_TH).map(i => ({ i, price: bestCl[i][0], won: r === i, avgPrice: m.o.avgC[i] })) : [];
    rows.push({ m, pm, po: devig(...m.o.avgO), pc, r, bets: bets.map(b => ({ ...b, mv: mvs ? mvs[b.i] : null })), out, sig });
  }
  const ll = k => -rows.reduce((s, x) => s + Math.log(x[k][x.r]), 0) / rows.length;
  const B = rows.flatMap(x => x.bets.map(b => ({ ...b, m: x.m, pm: x.pm[b.i] }))), O = rows.flatMap(x => x.out);
  const seasons = {}; for (const b of B) { const y = +b.m.date.slice(0, 4) - (b.m.date.slice(5, 7) < '07'); const g = seasons[y] ||= { n: 0, pr: 0 }; g.n++; g.pr += b.won ? b.price - 1 : -1; }
  const outP = O.reduce((s, b) => s + (b.won ? b.price - 1 : -1), 0);
  const base = rows.flatMap(x => [0, 1, 2].map(i => { const b = bestOf(x.m.o.open)[i]; return b ? b[0] * x.pc[i] - 1 : null; }).filter(v => v != null));
  const SG = rows.flatMap(x => x.sig.map(b => ({ ...b, m: x.m }))), grp = L => ({ n: L.length, roi: L.reduce((s, b) => s + (b.won ? b.price - 1 : -1), 0) / (L.length || 1) });
  const sharp = { with: grp(B.filter(b => b.mv != null && b.mv > MOVE_TH)), against: grp(B.filter(b => b.mv != null && b.mv < -MOVE_TH)), sig: grp(SG), sigAvg: { n: SG.length, roi: SG.reduce((s, b) => s + (b.won ? b.avgPrice - 1 : -1), 0) / (SG.length || 1) }, sigSeasons: (() => { const o = {}; for (const b of SG) { const y = +b.m.date.slice(0, 4) - (b.m.date.slice(5, 7) < '07'); const g = o[y] ||= { n: 0, pr: 0 }; g.n++; g.pr += b.won ? b.price - 1 : -1; } return o; })() };
  return { sharp, rows, seasons, outN: O.length, outRoi: outP / (O.length || 1), n: rows.length, from: rows[0]?.m.date, ll: { model: ll('pm'), open: ll('po'), close: ll('pc') }, B, profit: B.reduce((s, b) => s + (b.won ? b.price - 1 : -1), 0), clv: B.reduce((s, b) => s + b.clv, 0) / (B.length || 1), baseClv: base.reduce((s, v) => s + v, 0) / (base.length || 1), move: B.filter(b => b.move != null).reduce((s, b) => s + b.move, 0) / (B.filter(b => b.move != null).length || 1) };
})();
// στιγμιότυπα αποδόσεων των επόμενων αγώνων: από αυτά βγαίνει η κίνηση των «έξυπνων» χρημάτων (Betfair Exchange) πριν τη σέντρα
const SNAPF = 'data/odds-snapshots.json';
const SNAP = JSON.parse(await fs.readFile(SNAPF, 'utf8').catch(() => '{}'));
const kickAt = x => new Date(`${x.date}T${x.time || '12:00'}:00+02:00`).getTime();
for (const f of FIX) { if (!f.o?.bfeO || kickAt(f) <= Date.now()) continue; const k = mkey(f), L = (SNAP[k] ||= []), last = L.at(-1);
  const lastB = L.filter(x => x.bfe && x.src !== 'oddsapi').at(-1); if (!lastB || lastB.bfe.join() !== f.o.bfeO.join() || lastB.avg?.join() !== f.o.avgO?.join()) L.push({ t: new Date().toISOString().slice(0, 16), bfe: f.o.bfeO, avg: f.o.avgO }); }
for (const k of Object.keys(SNAP)) if (k.slice(0, 10) < new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)) delete SNAP[k];
await fs.writeFile(SNAPF, JSON.stringify(SNAP));
const moveOf = f => { const all = (SNAP[mkey(f)] || []).filter(x => new Date(x.t + 'Z').getTime() < kickAt(f));
  for (const [fld, name] of [['pin', 'Pinnacle'], ['bfe', 'Betfair Exchange']]) { const L = all.filter(x => x[fld]); if (L.length < 2) continue; const a = devig(...L[0][fld]), b = devig(...L.at(-1)[fld]); return { mv: [0, 1, 2].map(i => b[i] - a[i]), from: { t: L[0].t, bfe: L[0][fld] }, to: { t: L.at(-1).t, bfe: L.at(-1)[fld] }, src: name }; }
  if (f.dk?.open && f.dk?.cur && f.dk.open.join() !== f.dk.cur.join()) { const a = devig(...f.dk.open), b = devig(...f.dk.cur); return { mv: [0, 1, 2].map(i => b[i] - a[i]), from: { t: 'άνοιγμα', bfe: f.dk.open }, to: { t: 'τώρα', bfe: f.dk.cur }, src: 'DraftKings' }; }
  return null; };
const mvTag = mv => (mv == null ? '<span class="mvt n">χωρίς κίνηση ακόμα</span>' : mv > MOVE_TH ? '<span class="mvt up">▲ τα χρήματα πάνε εδώ</span>' : mv < -MOVE_TH ? '<span class="mvt dn">▼ τα χρήματα πάνε αλλού</span>' : '<span class="mvt n">σταθερή</span>');

const OPP = FIX.filter(f => f.o && Object.keys(f.o.open).length).flatMap(f => { const pm = [f.pred.h, f.pred.d, f.pred.a], best = bestOf(f.o.open), pmk = f.o.avgO ? devig(...f.o.avgO) : f.mkt; return [0, 1, 2].filter(i => best[i] && pm[i] * best[i][0] - 1 > EV_TH && best[i][0] < MAX_PRICE).map(i => ({ f, i, pm: pm[i], pmk: pmk?.[i], price: best[i][0], book: best[i][1], ev: pm[i] * best[i][0] - 1, mv: moveOf(f)?.mv[i] ?? null })); }).map(o => ({ ...o, strong: o.mv != null && o.mv > MOVE_TH })).sort((a, b) => b.strong - a.strong || b.ev - a.ev);
// καταγραφή των ευκαιριών τη στιγμή που εμφανίζονται (για έλεγχο χωρίς εκ των υστέρων επιλογή)
const VLED = 'data/value-ledger.json';
const vled = JSON.parse(await fs.readFile(VLED, 'utf8').catch(() => '{}'));
for (const o of OPP) { const id = `${mkey(o.f)}|${'1X2'[o.i]}`; if (!vled[id] && o.f.date >= TODAY) vled[id] = { at: TODAY, date: o.f.date, h: o.f.h, a: o.f.a, pick: '1X2'[o.i], pm: +o.pm.toFixed(4), price: o.price, book: o.book }; if (o.strong && !vled[id].strong) Object.assign(vled[id], { strong: TODAY, sprice: o.price, sbook: o.book }); }
await fs.writeFile(VLED, JSON.stringify(vled, null, 1));
const VL = Object.entries(vled).map(([id, v]) => { const m = CUR.find(x => mkey(x) === id.split('|')[0]); const r = m ? (m.hg > m.ag ? '1' : m.hg === m.ag ? 'X' : '2') : null; const pc = m?.o?.avgC ? devig(...m.o.avgC)['1X2'.indexOf(v.pick)] : null; return { ...v, id, m, res: m ? `${m.hg}-${m.ag}` : null, won: r ? r === v.pick : null, clv: pc ? v.price * pc - 1 : null }; }).sort((a, b) => b.date.localeCompare(a.date));
const pickName = (f, i) => [grName(f.h), 'Ισοπαλία', grName(f.a)][i];
const pp = x => (x > 0 ? '+' : '') + (100 * x).toFixed(1).replace('.', ',') + '%';

// ---------- ζωντανά σκορ (ο browser του επισκέπτη διαβάζει τη ροή της ESPN την ημέρα των αγώνων)
const LIVE_MAP = Object.fromEntries(Object.entries(ESPN_ID).map(([id, t]) => [id, [slugOf(t), grName(t)]]));
const liveJs = `(()=>{const E=[...document.querySelectorAll('[data-live]')];const day=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Athens'});if(!E.some(e=>e.dataset.day===day))return;
const MAP=${JSON.stringify(LIVE_MAP)};const sl=t=>(MAP[t.id]||[t.displayName.toLowerCase().replace(/[^a-z0-9]+/g,'-')])[0];const nm=t=>(MAP[t.id]||[0,t.shortDisplayName])[1];
async function tick(){let j;try{j=await (await fetch('https://site.api.espn.com/apis/site/v2/sports/soccer/gre.1/scoreboard?dates='+day.replace(/-/g,''))).json()}catch(e){return setTimeout(tick,120000)}
let again=false;for(const ev of j.events||[]){const c=ev.competitions[0],H=c.competitors.find(x=>x.homeAway==='home'),A=c.competitors.find(x=>x.homeAway==='away');const key=sl(H.team)+'-'+sl(A.team);const st=ev.status.type.state;
 const soon=st==='pre'&&new Date(ev.date)-Date.now()<20*60000;if(st==='in'||soon)again=true;
 for(const el of document.querySelectorAll('[data-live="'+key+'"]')){if(st==='pre'){el.hidden=true;continue}el.hidden=false;
  const sc=H.score+' - '+A.score,lab=st==='in'?'<b class="lv">LIVE '+(ev.status.type.shortDetail||'')+'</b>':'<b>Τελικό</b>';
  if(el.dataset.full){const g=(c.details||[]).filter(d=>d.scoringPlay||d.redCard).map(d=>'<li class="'+(d.team.id===H.team.id?'h':'a')+'"><b>'+d.clock.displayValue+'</b> '+(d.redCard?'<i class="rc"></i>':'⚽')+' '+((d.athletesInvolved||[])[0]||{}).displayName+(d.penaltyKick?' (πέν.)':d.ownGoal?' (αυτ.)':'')+'</li>').join('');
   el.innerHTML=lab+'<div class="lsc">'+nm(H.team)+' <b>'+sc+'</b> '+nm(A.team)+'</div>'+(g?'<ul class="tl">'+g+'</ul>':'')+'<small>Αυτόματη ενημέρωση κάθε λεπτό · πηγή ESPN</small>'}
  else el.innerHTML=lab+' <b>'+sc+'</b>'}}
if(again)setTimeout(tick,60000)}tick()})();`;

// ---------- σελίδες
const fxRow = f => `<a class="fx" href="${U(matchPath(f))}"><div class="when"><b>${dShort(f.date)}</b>${esc(f.time)}</div><div class="teams"><span>${esc(grName(f.h))}</span><span>${esc(grName(f.a))}</span></div><div class="prob">${strip(f.p)}<div class="legend"><span>1</span><span>X</span><span>2</span></div></div><div class="score">${pc(f.o25)}<small>over 2,5</small><span class="livetag" data-live="${slugOf(f.h)}-${slugOf(f.a)}" data-day="${f.date}" hidden></span></div></a>`;
function tableHtml() {
  return `<div class="scroll"><table><thead><tr><th></th><th class="l">Ομάδα</th><th>Αγ</th><th class="hide-s">Ν</th><th class="hide-s">Ι</th><th class="hide-s">Η</th><th>Γκολ</th><th>Β</th><th class="l hide-s">Φόρμα</th></tr></thead><tbody>${TABLE.map((r, i) => `<tr class="${i < 4 ? 'cl' : ''}"><td class="pos">${i + 1}</td><td class="l team">${tlink(r.t)}</td><td>${r.p}</td><td class="hide-s">${r.w}</td><td class="hide-s">${r.d}</td><td class="hide-s">${r.l}</td><td>${r.gf}:${r.ga}</td><td><b>${r.pts}</b></td><td class="l hide-s">${formHtml(r.games.slice(0, 5).map(g => g.r))}</td></tr>`).join('')}</tbody></table></div><p class="note">Κανονική περίοδος ${seasonLabel(cur)}. Φόρμα: οι 5 τελευταίοι αγώνες, ο πιο πρόσφατος αριστερά.</p>`;
}
// ---------- αγωνιστικές: ομαδοποίηση αγώνων ανά ημερομηνία (καμία ομάδα δεν παίζει δύο φορές στην ίδια αγωνιστική)
const playedKeys = new Set(CUR.map(m => m.h + '|' + m.a));
const ALLM = [...CUR.map(m => ({ m, played: true })), ...FIX.filter(f => !playedKeys.has(f.h + '|' + f.a)).map(f => ({ m: f, played: false }))].sort((a, b) => a.m.date.localeCompare(b.m.date) || a.m.time.localeCompare(b.m.time));
const clusters = [];
for (const x of ALLM) {
  const c = clusters.at(-1);
  if (c && !c.teams.has(x.m.h) && !c.teams.has(x.m.a) && dObj(x.m.date) - dObj(c.last) <= 3 * 864e5) { c.items.push(x); c.teams.add(x.m.h); c.teams.add(x.m.a); c.last = x.m.date; }
  else clusters.push({ items: [x], teams: new Set([x.m.h, x.m.a]), last: x.m.date });
}
const ROUNDS = []; const ROUND_OF = {};
const BIG = c => c.items.length >= Math.max(3, Math.floor(TEAMS.length / 2) - 3);
for (let ci = 0; ci < clusters.length; ci++) {
  const c = clusters[ci];
  if (BIG(c) || !ROUNDS.length) { ROUNDS.push({ n: ROUNDS.length + 1, items: [...c.items], extra: [] }); continue; }
  // μικρή ομάδα αγώνων: κάθε αγώνας πάει στην πλησιέστερη χρονικά αγωνιστική (προηγούμενη ή επόμενη)
  const nxt = clusters.slice(ci + 1).find(BIG);
  for (const x of c.items) {
    const dPrev = dObj(x.m.date) - dObj(ROUNDS.at(-1).items.at(-1).m.date), dNext = nxt ? dObj(nxt.items[0].m.date) - dObj(x.m.date) : Infinity;
    if (dNext < dPrev && !nxt.teams.has(x.m.h) && !nxt.teams.has(x.m.a)) { nxt.items.unshift(x); nxt.teams.add(x.m.h); nxt.teams.add(x.m.a); } else ROUNDS.at(-1).extra.push(x);
  }
}
for (const R of ROUNDS) { for (const x of [...R.items, ...R.extra]) ROUND_OF[mkey(x.m)] = R.n; R.first = R.items[0].m.date; R.last = R.items.at(-1).m.date; R.done = R.items.every(x => x.played); }
const curRound = ROUNDS.find(R => !R.done) || ROUNDS.at(-1);
const nextRound = curRound && !curRound.done ? curRound.items.filter(x => !x.played).map(x => x.m) : [];
const roundNo = curRound?.n || 1;
const roundUrl = n => U(`agonistiki/${n}/`);
if (process.env.DEBUG_ROUNDS) for (const R of ROUNDS) console.log(R.n, R.first, R.last, R.items.length, R.extra.length, R.done);

page('', {
  title: `Super League ${seasonLabel(cur)}: στατιστικά, βαθμολογία, προγνωστικά | ${NAME}`,
  desc: `Στατιστικά της Super League ${seasonLabel(cur)}: βαθμολογία, φόρμα, πιθανότητες για κάθε αγώνα της ${roundNo}ης αγωνιστικής, γκολ, κόρνερ και κάρτες ομάδων.`,
  body: `<section class="hero band"><div class="wrap"><h1>${nextRound.length ? `${roundNo}η αγωνιστική: τι λένε τα νούμερα` : `Super League ${seasonLabel(cur)}`}</h1>
<p class="sub">Πιθανότητες για κάθε αγώνα, φόρμα και στατιστικά ομάδων. Πάτα έναν αγώνα για την ανάλυση. <a href="${roundUrl(roundNo)}" style="color:var(--card)">Όλη η ${roundNo}η αγωνιστική →</a></p>
<div class="board">${nextRound.map(fxRow).join('') || '<p>Δεν υπάρχουν προγραμματισμένοι αγώνες αυτή τη στιγμή.</p>'}</div>
<p class="note">Πράσινο: γηπεδούχος · γκρι: ισοπαλία · μπλε: φιλοξενούμενος.</p><script>${liveJs}</script>${nextRound.length ? `<p><a class="btn" href="${U('paixnidi/')}">Νομίζεις ότι ξέρεις καλύτερα; Νίκησε το μοντέλο →</a></p>` : ''}</div></section>
<section class="band"><div class="wrap cols"><div><h2>Βαθμολογία</h2>${tableHtml()}</div><div><h2>Η σεζόν σε αριθμούς</h2>
${LG ? `<div class="figs" style="margin-top:0"><div class="fig1"><b>${f1(LG.gpg)}</b><span>γκολ ανά αγώνα</span></div><div class="fig1"><b>${pc(LG.home)}</b><span>νίκες γηπεδούχων</span></div><div class="fig1"><b>${pc(LG.o25)}</b><span>αγώνες με 3+ γκολ</span></div><div class="fig1"><b>${pc(LG.btts)}</b><span>σκόραραν και οι δύο</span></div></div>
<h3>Over 2,5 ανά ομάδα</h3><div class="rows">${TEAMS.map(t => [t, ST[t].cur.p ? ST[t].cur.o25 / ST[t].cur.p : 0]).sort((a, b) => b[1] - a[1]).map(([t, v]) => `<div class="row">${tlink(t)}<div class="bar"><i style="width:${(100 * v).toFixed(0)}%"></i></div><span class="v">${pc(v)}</span></div>`).join('')}</div><p class="note">${LG.n} αγώνες.</p>` : ''}
</div></div></section>`,
});

page('vathmologia/', {
  title: `Βαθμολογία Super League ${seasonLabel(cur)} | ${NAME}`,
  desc: `Η βαθμολογία της Super League ${seasonLabel(cur)} με νίκες, ισοπαλίες, ήττες, γκολ και φόρμα κάθε ομάδας.`,
  crumbs: [['Βαθμολογία', 'vathmologia/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Βαθμολογία Super League ${seasonLabel(cur)}</h1><p class="sub">Μετά από ${CUR.length} αγώνες. Ενημέρωση ${dLong(TODAY)}.</p></div></section><section class="band"><div class="wrap">${tableHtml()}</div></section>`,
});

page('programma/', {
  title: `Πρόγραμμα Super League: επόμενοι αγώνες και πιθανότητες | ${NAME}`,
  desc: 'Το πρόγραμμα των επόμενων αγώνων της Super League με ημέρα, ώρα και πιθανότητες 1-Χ-2.',
  crumbs: [['Πρόγραμμα', 'programma/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Πρόγραμμα Super League</h1><div class="board">${FIX.map(fxRow).join('') || '<p>Δεν έχει ανακοινωθεί πρόγραμμα.</p>'}</div><script>${liveJs}</script></div></section>`,
});

const resTable = L => `<div class="scroll"><table><thead><tr><th class="l">Ημ/νία</th><th class="l">Γηπεδούχος</th><th>Σκορ</th><th class="l">Φιλοξενούμενος</th><th class="hide-s">Σουτ</th><th class="hide-s">Κόρνερ</th><th class="hide-s">Κάρτες</th></tr></thead><tbody>${L.map(m => `<tr><td class="l">${dShort(m.date)}</td><td class="l team">${tlink(m.h)}</td><td class="sc"><a href="${U(matchPath(m))}">${m.hg}-${m.ag}</a></td><td class="l team">${tlink(m.a)}</td><td class="hide-s">${m.hs ?? '–'}-${m.as ?? '–'}</td><td class="hide-s">${m.hc ?? '–'}-${m.ac ?? '–'}</td><td class="hide-s">${(m.hy ?? 0) + 2 * (m.hr ?? 0)}-${(m.ay ?? 0) + 2 * (m.ar ?? 0)}</td></tr>`).join('')}</tbody></table></div>`;
page('apotelesmata/', {
  title: `Αποτελέσματα Super League ${seasonLabel(cur)} | ${NAME}`,
  desc: `Όλα τα αποτελέσματα της Super League ${seasonLabel(cur)} με σουτ, κόρνερ και κάρτες ανά αγώνα.`,
  crumbs: [['Αποτελέσματα', 'apotelesmata/']],
  body: `<section class="band"><div class="wrap"><!--crumbs--><h1>Αποτελέσματα Super League ${seasonLabel(cur)}</h1><p class="sub">Πάτα το σκορ για τα στατιστικά του αγώνα.</p>${resTable([...CUR].reverse())}</div></section>`.replace('<!--crumbs-->', '<!--crumbs-->'),
});

page('omades/', {
  title: `Ομάδες Super League ${seasonLabel(cur)}: στατιστικά και φόρμα | ${NAME}`,
  desc: `Οι ${TEAMS.length} ομάδες της Super League ${seasonLabel(cur)}: φόρμα, εντός και εκτός έδρας, γκολ, σουτ, κόρνερ και κάρτες.`,
  crumbs: [['Ομάδες', 'omades/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Ομάδες Super League ${seasonLabel(cur)}</h1><div class="tgrid">${TABLE.map((r, i) => `<a href="${teamUrl(r.t)}"><span>${i + 1}. ${esc(grName(r.t))}</span><span>${r.pts} β.</span></a>`).join('')}</div></div></section>`,
});

// ---------- παίκτες (Wikipedia/Wikidata)
const PLD = JSON.parse(await fs.readFile('data/players.json', 'utf8').catch(() => '{"teams":{}}'));
const PLAYERS = [], ROSTER = {}, usedSlug = new Set();
const nrm = x => String(x || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ø/g, 'o').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
const PS = {};
for (const m of CUR) if (m.ev) for (const x of [...m.ev.goals, ...m.ev.cards]) {
  if (!x.p || x.k === 'og') continue;
  const t = x.side === 'h' ? m.h : m.a, k = t + '|' + nrm(x.p);
  const o = PS[k] ||= { t, name: x.p, g: 0, pen: 0, y: 0, r: 0 };
  if (x.k === 'g' || x.k === 'pen') { o.g++; o.pen += x.k === 'pen'; } else if (x.k === 'y') o.y++; else if (x.k === 'r') o.r++;
}
for (const P of PLAYERS) {
  let o = PS[P.t + '|' + nrm(P.name)];
  if (!o) { const last = nrm(P.name).split(' ').pop(); const c = Object.values(PS).filter(x => x.t === P.t && nrm(x.name).split(' ').pop() === last); if (c.length === 1 && !PLAYERS.some(Q => Q !== P && Q.t === P.t && nrm(Q.name).split(' ').pop() === last)) o = c[0]; }
  if (o) { P.ss = o; o.P = P; }
}
const scorerRow = (o, i) => `<tr><td class="pos">${i + 1}</td><td class="l team">${o.P ? `<a href="${playerUrl(o.P)}">${esc(o.P.dn)}</a>` : esc(o.name)}</td><td class="l">${tlink(o.t)}</td><td><b>${o.g}</b></td><td class="hide-s">${o.pen || ''}</td></tr>`;
const TOPS = Object.values(PS).filter(o => o.g).sort((a, b) => b.g - a.g || a.pen - b.pen).slice(0, 20);
const TOPC = Object.values(PS).filter(o => o.y + o.r).sort((a, b) => (b.y + 2 * b.r) - (a.y + 2 * a.r)).slice(0, 15);

// ---------- ιστορικό αναμετρήσεων (όλες οι σεζόν από το 1994)
const ALIAS = { OFI: 'OFI Crete', Levadiakos: 'Levadeiakos', Heracles: 'Iraklis', Veria: 'Veroia', Doxa: 'Doxa Dramas', Kallithea: 'Athens Kallithea' };
const HIST = JSON.parse(await fs.readFile('data/history.json', 'utf8').catch(() => '{"seasons":{}}'));
const ALLH = [...Object.entries(HIST.seasons).filter(([c]) => c !== cur).flatMap(([c, L]) => L.map(r => ({ s: c, date: dateOf(r[0]), h: ALIAS[r[1]] || r[1], a: ALIAS[r[2]] || r[2], hg: r[3], ag: r[4] }))), ...CUR.map(m => ({ s: cur, date: m.date, h: m.h, a: m.a, hg: m.hg, ag: m.ag, live: m }))].sort((a, b) => a.date.localeCompare(b.date));
const MISSING = Object.entries(HIST.seasons).filter(([, L]) => !L.length).map(([c]) => c).sort((a, b) => seasonStart(a) - seasonStart(b));
const FIRST_SEASON = Object.keys(HIST.seasons).filter(c => HIST.seasons[c].length).sort((a, b) => seasonStart(a) - seasonStart(b))[0] || cur;
const pairSlug = (a, b) => [slugOf(a), slugOf(b)].sort().join('-');
const pairUrl = (a, b) => U(`anametriseis/${pairSlug(a, b)}/`);
const PAIRS = [];
for (let i = 0; i < TEAMS.length; i++) for (let j = i + 1; j < TEAMS.length; j++) {
  const [A, B] = [TEAMS[i], TEAMS[j]].sort((x, y) => slugOf(x).localeCompare(slugOf(y)));
  const L = ALLH.filter(m => (m.h === A && m.a === B) || (m.h === B && m.a === A));
  if (L.length) PAIRS.push({ A, B, L });
}
const PAIR_OF = new Set(PAIRS.map(p => pairSlug(p.A, p.B)));
const h2hLink = (a, b) => (PAIR_OF.has(pairSlug(a, b)) ? `<p><a href="${pairUrl(a, b)}">Όλο το ιστορικό ${esc(grName(a))} – ${esc(grName(b))} από το ${seasonStart(FIRST_SEASON)} →</a></p>` : '');
for (const { A, B, L } of PAIRS) {
  const nA = grName(A), nB = grName(B), res = m => (m.hg === m.ag ? 'D' : (m.hg > m.ag) === (m.h === A) ? 'A' : 'B');
  const c = { A: 0, D: 0, B: 0 }; let gA = 0, gB = 0;
  for (const m of L) { c[res(m)]++; gA += m.h === A ? m.hg : m.ag; gB += m.h === A ? m.ag : m.hg; }
  const homeRec = t => { const H = L.filter(m => m.h === t); return [H.filter(m => m.hg > m.ag).length, H.filter(m => m.hg === m.ag).length, H.filter(m => m.hg < m.ag).length]; };
  const big = side => L.filter(m => res(m) === side).sort((x, y) => Math.abs(y.hg - y.ag) - Math.abs(x.hg - x.ag) || (y.hg + y.ag) - (x.hg + x.ag))[0];
  const o25 = L.filter(m => m.hg + m.ag > 2).length, btts = L.filter(m => m.hg && m.ag).length, nil = L.filter(m => !m.hg && !m.ag).length;
  const last = [...L].reverse(), recent = last.slice(0, 10);
  let streak = 0, sk = res(last[0]); for (const m of last) { if (res(m) === sk) streak++; else break; }
  const unb = side => { let n = 0; for (const m of last) { if (res(m) !== (side === 'A' ? 'B' : 'A')) n++; else break; } return n; };
  const next = FIX.find(f => (f.h === A && f.a === B) || (f.h === B && f.a === A));
  const lbl = { A: nA, B: nB };
  const seasons = [...new Set(L.map(m => m.s))].sort((x, y) => seasonStart(y) - seasonStart(x));
  const scoreCell = m => (m.live ? `<a href="${U(matchPath(m.live))}">${m.hg}-${m.ag}</a>` : `${m.hg}-${m.ag}`);
  const bA = big('A'), bB = big('B');
  const prose = `Σε ${L.length} αναμετρήσεις στη Super League από το ${seasonStart(L[0].s)}, ${c.A > c.B ? `υπερτερεί ${nA === 'ΑΕΚ' || nA === 'ΑΕΛ' ? 'η' : 'ο'} ${nA}` : c.B > c.A ? `υπερτερεί ${nB === 'ΑΕΚ' || nB === 'ΑΕΛ' ? 'η' : 'ο'} ${nB}` : 'υπάρχει απόλυτη ισορροπία'} με ${Math.max(c.A, c.B)} νίκες έναντι ${Math.min(c.A, c.B)}, ενώ ${c.D} αγώνες έληξαν ισόπαλοι. Μπήκαν κατά μέσο όρο ${f1((gA + gB) / L.length)} γκολ ανά αγώνα· over 2,5 σε ${pc(o25 / L.length)} και γκολ-γκολ σε ${pc(btts / L.length)} των αναμετρήσεων. ${streak > 1 ? (sk === 'D' ? `Οι τελευταίες ${streak} έληξαν ισόπαλες.` : `${lbl[sk]}: ${streak} συνεχόμενες νίκες στις τελευταίες αναμετρήσεις.`) : ''}`;
  page(`anametriseis/${pairSlug(A, B)}/`, {
    title: `${nA} – ${nB}: ιστορικό αναμετρήσεων, νίκες, σκορ (${seasonStart(L[0].s)}–${seasonStart(cur) + 1}) | ${NAME}`,
    desc: `${nA} – ${nB} στη Super League: ${L.length} αγώνες, ${c.A} νίκες ${nA}, ${c.D} ισοπαλίες, ${c.B} νίκες ${nB}. Γκολ ${gA}:${gB}, over/under, γκολ-γκολ, μεγαλύτερες νίκες και όλα τα αποτελέσματα.`,
    crumbs: [['Αναμετρήσεις', 'anametriseis/'], [`${nA} – ${nB}`, `anametriseis/${pairSlug(A, B)}/`]],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${esc(nA)} – ${esc(nB)}: όλες οι αναμετρήσεις</h1><p class="sub">Super League, ${seasonLabel(L[0].s)} έως σήμερα · ${L.length} αγώνες</p>
<div style="max-width:760px;margin-top:18px">${strip([c.A / L.length, c.D / L.length, c.B / L.length])}<div class="legend"><span>${esc(nA)} ${c.A}</span><span>Ισοπαλίες ${c.D}</span><span>${esc(nB)} ${c.B}</span></div></div>
<div class="figs" style="max-width:760px"><div class="fig1"><b>${gA}:${gB}</b><span>γκολ</span></div><div class="fig1"><b>${pc(o25 / L.length)}</b><span>over 2,5</span></div><div class="fig1"><b>${pc(btts / L.length)}</b><span>γκολ-γκολ</span></div><div class="fig1"><b>${nil}</b><span>λευκές ισοπαλίες</span></div></div>
${next ? `<p class="note" style="font-size:15px">Επόμενη αναμέτρηση: <a href="${U(matchPath(next))}" style="color:var(--card)">${esc(grName(next.h))} – ${esc(grName(next.a))}, ${dShort(next.date)} ${esc(next.time)}</a></p>` : ''}</div></section>
<section class="band"><div class="wrap duo"><div><p class="prose">${esc(prose)}</p>
<h2>Εντός έδρας</h2><div class="scroll"><table><thead><tr><th class="l">Γηπεδούχος</th><th>Ν</th><th>Ι</th><th>Η</th></tr></thead><tbody>${[A, B].map(t => `<tr><td class="l team">${tlink(t)}</td>${homeRec(t).map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
<h3>Μεγαλύτερες νίκες</h3><ul>${[bA, bB].filter(Boolean).map(m => `<li>${esc(grName(m.h))} – ${esc(grName(m.a))} <b>${m.hg}-${m.ag}</b> (${seasonLabel(m.s)})</li>`).join('')}</ul>
${[['A', nA], ['B', nB]].filter(([k]) => unb(k) > 1).map(([k, n]) => `<h3>Σερί</h3><p>${esc(n)}: αήττητος στις τελευταίες ${unb(k)} αναμετρήσεις.</p>`).join('')}
<h2>Τελευταίες ${recent.length}</h2><div class="scroll"><table><tbody>${recent.map(m => `<tr><td class="l">${m.date.slice(8)}/${m.date.slice(5, 7)}/${m.date.slice(0, 4)}</td><td class="l">${esc(grName(m.h))}</td><td class="sc">${scoreCell(m)}</td><td class="l">${esc(grName(m.a))}</td></tr>`).join('')}</tbody></table></div></div>
<div><h2>Ανά σεζόν</h2><div class="scroll"><table><thead><tr><th class="l">Σεζόν</th><th class="l">Αποτελέσματα</th></tr></thead><tbody>${seasons.map(se => `<tr><td class="l">${seasonLabel(se)}</td><td class="l">${L.filter(m => m.s === se).map(m => `${esc(grName(m.h))} ${scoreCell(m)}`).join(' · ')}</td></tr>`).join('')}</tbody></table></div>
<p class="note">Αγώνες πρωταθλήματος της Α΄ Εθνικής / Super League. Δεδομένα: football-data.co.uk${MISSING.length ? `, όπου λείπουν οι σεζόν ${seasonLabel(MISSING[0])} έως ${seasonLabel(MISSING.at(-1))}` : ''}.</p></div></div></section>`,
  });
}
page('anametriseis/', {
  title: `Ιστορικό αναμετρήσεων ομάδων Super League από το ${seasonStart(FIRST_SEASON)} | ${NAME}`,
  desc: `Όλες οι αναμετρήσεις μεταξύ των ομάδων της Super League από το ${seasonStart(FIRST_SEASON)}: νίκες, ισοπαλίες, γκολ, over/under και μεγαλύτερα σκορ για κάθε ζευγάρι.`,
  crumbs: [['Αναμετρήσεις', 'anametriseis/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Ιστορικό αναμετρήσεων</h1><p class="sub">${PAIRS.length} ζευγάρια ομάδων, ${ALLH.length} αγώνες από το ${seasonStart(FIRST_SEASON)}.</p></div></section>
<section class="band"><div class="wrap scards">${TABLE.map(r => `<div class="scard"><h2>${tlink(r.t)}</h2><ul class="plist">${PAIRS.filter(p => p.A === r.t || p.B === r.t).map(p => { const o = p.A === r.t ? p.B : p.A; return `<li><a href="${pairUrl(r.t, o)}">απέναντι ${esc(o === 'AEK' || o === 'Larisa' ? 'στην ' : 'στον ')}${esc(grName(o))}</a> <small>${p.L.length}</small></li>`; }).join('')}</ul></div>`).join('')}</div></section>`,
});
// ---------- eshop (sportarena.gr): προϊόντα ανά ομάδα από το XML feed
const SHOP_URL = 'https://sportarena.gr', utm = (u, c) => u + (u.includes('?') ? '&' : '?') + `utm_source=superleague-gr&utm_medium=referral&utm_campaign=${c}`;
const plain = x => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase() + ' ';
const shopFor = t => (SHOP_KEYS[t] ? SHOPD.items.filter(p => SHOP_KEYS[t].some(k => plain(p.name + ' ' + p.cat).includes(k))) : []);
const prodCard = (p, c) => `<a class="prod" href="${esc(utm(p.link, c))}" rel="sponsored noopener" target="_blank">${p.img ? `<img src="${esc(p.img)}" alt="${esc(p.name)}" loading="lazy">` : ''}<span>${esc(p.name)}</span>${p.price ? `<b>${p.price.toFixed(2).replace('.', ',')} €</b>` : ''}</a>`;
const shopBox = (t, n = 4) => { const L = shopFor(t).slice(0, n); return L.length ? `<h2>Από το Sport Arena</h2><div class="prods">${L.map(p => prodCard(p, slugOf(t))).join('')}</div><p><a href="${utm(SHOP_URL, slugOf(t))}" rel="sponsored noopener" target="_blank">Όλα τα προϊόντα στο sportarena.gr →</a></p>` : ''; };

for (const t of TEAMS) {
  const T = PLD.teams[t]; if (!T) continue;
  ROSTER[t] = [];
  for (const p of T.players) {
    if (!p.name) continue;
    let sl = pSlug(p.name) || 'paiktis'; if (usedSlug.has(sl)) sl += '-' + slugOf(t); usedSlug.add(sl);
    const gr = p.el && /[Α-Ωα-ω]/.test(p.el) ? p.el.replace(/\s*\(.*\)$/, '') : null;
    const P = { ...p, t, slug: sl, dn: gr || p.name, age: ageAt(p.birth, TODAY), natN: NAT[p.nat] || p.nat || null, posN: POS[p.pos]?.[0] || null, src: T.source };
    PLAYERS.push(P); ROSTER[t].push(P);
  }
}
const playerUrl = P => U(`paiktes/${P.slug}/`);
const rosterHtml = t => { const R = ROSTER[t]; if (!R?.length) return ''; return `<h2>Ρόστερ</h2>${['GK', 'DF', 'MF', 'FW', ''].map(pos => { const L = R.filter(p => (POS[p.pos] ? p.pos : '') === pos).sort((a, b) => (+a.no || 99) - (+b.no || 99)); return L.length ? `<h3>${POS[pos]?.[1] || 'Άλλοι'}</h3><div class="scroll"><table class="roster"><tbody>${L.map(p => `<tr><td class="pos">${esc(p.no)}</td><td class="l team"><a href="${playerUrl(p)}">${esc(p.dn)}</a>${p.loan ? ' <small>δανεικός</small>' : ''}</td><td class="l hide-s">${esc(p.natN || '')}</td><td>${p.age != null ? p.age + ' ετ.' : ''}</td><td>${p.ss?.g ? '⚽ ' + p.ss.g : ''}</td></tr>`).join('')}</tbody></table></div>` : ''; }).join('')}<p class="note">Ρόστερ από τη <a href="${esc(PLD.teams[t].source)}" rel="nofollow">Wikipedia</a>, βιογραφικά από το Wikidata (CC BY-SA). Ενημέρωση ${dLong(PLD.updated || TODAY)}.</p>`; };

for (const t of TEAMS) {
  const s = ST[t].cur, pv = ST[t].prev, pos = TABLE.findIndex(r => r.t === t) + 1, n = grName(t);
  const next = FIX.find(f => f.h === t || f.a === t);
  const keys = [['Γκολ υπέρ', 'gf'], ['Γκολ κατά', 'ga'], ['Σουτ', 'shots'], ['Σουτ στην εστία', 'sot'], ['Σουτ αντιπάλων', 'shA'], ['Κόρνερ', 'corners'], ['Κόρνερ αντιπάλων', 'cornA'], ['Κάρτες', 'cards']];
  const pcts = [['Over 2,5', s.o25], ['Σκόραραν και οι δύο', s.btts], ['Ανέπαφη εστία', s.cs], ['Χωρίς γκολ', s.fts]];
  const summary = s.p ? `${n}: ${pos}η θέση στη βαθμολογία με ${s.pts} βαθμούς σε ${s.p} αγώνες (${s.w} ${s.w === 1 ? 'νίκη' : 'νίκες'}, ${s.d} ${s.d === 1 ? 'ισοπαλία' : 'ισοπαλίες'}, ${s.l} ${s.l === 1 ? 'ήττα' : 'ήττες'}) και γκολ ${s.gf}:${s.ga}. Εντός έδρας ${s.home.join('-')}, εκτός ${s.away.join('-')}. Αγώνες με 3+ γκολ: ${pc(s.o25 / s.p)}. Ανέπαφη εστία: ${s.cs} ${s.cs === 1 ? 'αγώνας' : 'αγώνες'}.` : `${n}: χωρίς αγώνα ακόμα στη σεζόν.`;
  page(`omades/${slugOf(t)}/`, {
    title: `${n}: στατιστικά, φόρμα, αποτελέσματα ${seasonLabel(cur)} | ${NAME}`,
    desc: `${n} στη Super League ${seasonLabel(cur)}: ${pos}η θέση, ${s.pts} βαθμοί, φόρμα, γκολ, σουτ, κόρνερ, κάρτες και όλα τα αποτελέσματα.`,
    crumbs: [['Ομάδες', 'omades/'], [n, `omades/${slugOf(t)}/`]],
    ld: [{ '@context': 'https://schema.org', '@type': 'SportsTeam', name: n, alternateName: t, sport: 'Soccer', memberOf: { '@type': 'SportsOrganization', name: 'Super League Greece' }, url: SITE_URL + '/omades/' + slugOf(t) + '/' }],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${esc(n)}</h1><p class="sub">${pos}η θέση · ${s.pts} βαθμοί σε ${s.p} αγώνες · ${s.w}-${s.d}-${s.l} · γκολ ${s.gf}:${s.ga}</p>
<div class="figs"><div class="fig1"><b>${s.home.join('-')}</b><span>εντός (Ν-Ι-Η)</span></div><div class="fig1"><b>${s.away.join('-')}</b><span>εκτός (Ν-Ι-Η)</span></div><div class="fig1"><b>${per(s, 'gf')}</b><span>γκολ ανά αγώνα</span></div><div class="fig1"><b>${formHtml(s.games.slice(0, 5).map(g => g.r))}</b><span>φόρμα</span></div></div>
${next ? `<p class="note" style="font-size:15px">Επόμενος αγώνας: <a href="${U(matchPath(next))}" style="color:var(--card)">${esc(grName(next.h))} – ${esc(grName(next.a))}, ${dShort(next.date)} ${esc(next.time)}</a></p>` : ''}</div></section>
<section class="band"><div class="wrap duo"><div><p class="prose">${esc(summary)}</p><h2>Ανά αγώνα</h2><div class="scroll"><table><thead><tr><th class="l"></th><th>${seasonLabel(cur)}</th><th>${seasonLabel(prevCode)}</th></tr></thead><tbody>${keys.map(([l, k]) => `<tr><td class="l">${l}</td><td><b>${per(s, k)}</b></td><td>${pv.p ? per(pv, k) : '–'}</td></tr>`).join('')}</tbody></table></div>
<h3>Συχνότητες</h3><div class="rows">${pcts.map(([l, v]) => `<div class="row"><span>${l}</span><div class="bar"><i style="width:${s.p ? (100 * v / s.p).toFixed(0) : 0}%"></i></div><span class="v">${s.p ? pc(v / s.p) : '–'}</span></div>`).join('')}</div>
<p class="note">Πρώτο ημίχρονο: ${s.ht[0]}:${s.ht[1]} γκολ.</p>
${s.ne ? `<h3>Πότε σκοράρει και πότε δέχεται</h3><div class="scroll"><table class="buck"><thead><tr><th class="l">Λεπτά</th><th>Υπέρ</th><th>Κατά</th></tr></thead><tbody>${BUCKETS.map((b, i) => `<tr><td class="l">${b}</td><td><span class="mbar f" style="width:${s.bF[i] * 8}px"></span>${s.bF[i]}</td><td><span class="mbar a" style="width:${s.bA[i] * 8}px"></span>${s.bA[i]}</td></tr>`).join('')}</tbody></table></div><p class="note">Σκόραρε πρώτη σε ${s.first} από ${s.ne} αγώνες και κέρδισε τους ${s.firstW}.</p>` : ''}
<h3>Ημίχρονο / Τελικό</h3>${s.nh ? `<div class="scroll"><table class="htft"><thead><tr><th class="l">Ημίχρονο ↓ Τελικό →</th><th>1</th><th>Χ</th><th>2</th></tr></thead><tbody>${['1', 'X', '2'].map(a => `<tr><td class="l">${{ 1: 'Προηγείται', X: 'Ισοπαλία', 2: 'Χάνει' }[a]}</td>${['1', 'X', '2'].map(b => `<td>${s.htft[a + '/' + b] || 0}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="note">1 = νίκη της ομάδας, 2 = νίκη του αντιπάλου, από τη σκοπιά της ομάδας. Ανατροπές: ${s.comeW} · χαμένα προβαδίσματα: ${s.leadLost + s.leadDrew}.</p>` : ''}
${s.nodds ? `<h3>Αν πόνταρες 1 € σε κάθε αγώνα</h3><div class="scroll"><table><tbody>${[['Νίκη της', s.pW, s.nodds], ['Ισοπαλία', s.pX, s.nodds], ['Ήττα της', s.pL, s.nodds], ['Over 2,5', s.pO, s.nou], ['Under 2,5', s.pU, s.nou]].map(([l, v, k]) => `<tr><td class="l">${l}</td><td class="${v >= 0 ? 'pos-v' : 'neg-v'}"><b>${v > 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')} €</b></td><td>${k} αγ.</td></tr>`).join('')}</tbody></table></div><p class="note">Μέσες αποδόσεις κλεισίματος. Φαβορί σε ${s.favN} αγώνες, κέρδισε ${s.favW}.</p>` : ''}
<h3>Θέση στα στατιστικά της λίγκας</h3><div class="scroll"><table><tbody>${STATS.map(st => { const r = RANK[st.slug].find(x => x.t === t); return r ? `<tr><td class="l"><a href="${statUrl(st)}">${st.name}</a></td><td>${sval(st, r.v)}</td><td>${r.pos}η</td></tr>` : ''; }).join('')}</tbody></table></div></div>
<div><h2>Αγώνες σεζόν</h2><div class="scroll"><table><thead><tr><th class="l">Ημ/νία</th><th class="l">Αντίπαλος</th><th></th><th>Σκορ</th></tr></thead><tbody>${s.games.map(g => `<tr><td class="l">${dShort(g.m.date)}</td><td class="l team">${tlink(g.opp)}</td><td class="l">${g.home ? 'εντός' : 'εκτός'}</td><td class="sc ${g.r}"><a href="${U(matchPath(g.m))}">${g.m.hg}-${g.m.ag}</a></td></tr>`).join('')}</tbody></table></div>${shopBox(t)}${rosterHtml(t)}${PAIRS.some(p => p.A === t || p.B === t) ? `<h2>Ιστορικό απέναντι σε κάθε αντίπαλο</h2><div class="chips light">${PAIRS.filter(p => p.A === t || p.B === t).map(p => { const o = p.A === t ? p.B : p.A; return `<a href="${pairUrl(t, o)}">${esc(grName(o))}</a>`; }).join('')}</div>` : ''}</div></div></section>`,
  });
}

// ---------- σελίδες παικτών
for (const P of PLAYERS) {
  const t = P.t, s = ST[t].cur, pos = TABLE.findIndex(r => r.t === t) + 1, next = FIX.find(f => f.h === t || f.a === t);
  const prevClubs = (P.clubs || []).map(c => ({ ...c, n: String(c.n || c.en || '').replace(/\s*\([^)]*\)/g, '') })).filter(c => c.to).sort((a, b) => (b.to || '').localeCompare(a.to || '') || (b.from || '').localeCompare(a.from || '')).slice(0, 8);
  const bio = [
    `Ο ${P.dn} είναι ${(P.posN || 'ποδοσφαιριστής').toLowerCase()} ${genOf(t)}${P.no ? `, με τη φανέλα με το νούμερο ${P.no}` : ''}${P.loan ? ', όπου αγωνίζεται ως δανεικός' : ''}.`,
    P.birth ? `Γεννήθηκε ${P.birth.length === 10 ? 'στις ' + dateGr(P.birth) : 'το ' + P.birth}${P.age != null ? ` και είναι ${P.age} ετών` : ''}.` : '',
    P.natN ? `Εθνικότητα: ${P.natN}${P.intl ? ' (έχει αγωνιστεί με την εθνική ομάδα)' : ''}.` : '',
    P.ss?.g ? `Στη Super League ${seasonLabel(cur)} έχει ${P.ss.g} ${P.ss.g === 1 ? 'γκολ' : 'γκολ'}${P.ss.pen ? `, ${P.ss.pen} από πέναλτι` : ''}.` : '',
    prevClubs.length ? `Προηγούμενες ομάδες: ${prevClubs.slice(0, 4).map(c => c.n).join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  const facts = [['Ομάδα', tlink(t)], ['Θέση', esc(P.posN || '–')], ['Αριθμός', esc(P.no || '–')], ['Ηλικία', P.age != null ? P.age + ' ετών' : '–'], ['Γέννηση', esc([dateGr(P.birth), P.place].filter(Boolean).join(', ') || '–')], ['Εθνικότητα', esc(P.natN || '–')], ['Ύψος', P.height ? (P.height / 100).toFixed(2).replace('.', ',') + ' μ.' : '–'], ['Γκολ σεζόν', P.ss ? `${P.ss.g}${P.ss.pen ? ` (${P.ss.pen} πέν.)` : ''}` : '0'], ['Κάρτες σεζόν', P.ss ? `${P.ss.y} κίτρινες${P.ss.r ? `, ${P.ss.r} κόκκινες` : ''}` : '0']];
  const mates = ROSTER[t].filter(x => x !== P && x.pos === P.pos).slice(0, 8);
  page(`paiktes/${P.slug}/`, {
    title: `${P.dn}: βιογραφικό, ηλικία, θέση – ${grName(t)} | ${NAME}`,
    desc: `${P.dn}${P.posN ? ', ' + P.posN.toLowerCase() : ''} ${genOf(t)}${P.age != null ? `, ${P.age} ετών` : ''}${P.natN ? `, εθνικότητα ${P.natN}` : ''}. Βιογραφικό, προηγούμενες ομάδες και τα στατιστικά ${genOf(t)} στη Super League ${seasonLabel(cur)}.`,
    crumbs: [['Παίκτες', 'paiktes/'], [grName(t), `omades/${slugOf(t)}/`], [P.dn, `paiktes/${P.slug}/`]],
    ld: [{ '@context': 'https://schema.org', '@type': 'Person', name: P.dn, alternateName: P.name !== P.dn ? P.name : undefined, birthDate: P.birth?.length === 10 ? P.birth : undefined, height: P.height ? { '@type': 'QuantitativeValue', value: P.height, unitCode: 'CMT' } : undefined, nationality: P.natN ? { '@type': 'Country', name: P.natN } : undefined, jobTitle: 'Ποδοσφαιριστής', memberOf: { '@type': 'SportsTeam', name: grName(t), url: SITE_URL + '/omades/' + slugOf(t) + '/' }, sameAs: [P.wiki ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(P.wiki.replace(/ /g, '_')) : null, P.q ? 'https://www.wikidata.org/wiki/' + P.q : null].filter(Boolean) }],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><div class="phead"><span class="avatar">${esc(P.no || P.dn.split(/\s+/).map(w => w[0]).join('').slice(0, 2))}</span><div><h1>${esc(P.dn)}</h1><p class="sub">${esc(P.posN || 'Ποδοσφαιριστής')} · ${esc(grName(t))}${P.age != null ? ' · ' + P.age + ' ετών' : ''}${P.natN ? ' · ' + esc(P.natN) : ''}</p></div></div></div></section>
<section class="band"><div class="wrap duo"><div><p class="prose">${esc(bio)}</p>
<div class="scroll"><table><tbody>${facts.map(([l, v]) => `<tr><td class="l">${l}</td><td class="l"><b>${v}</b></td></tr>`).join('')}</tbody></table></div>
${prevClubs.length ? `<h2>Καριέρα</h2><div class="scroll"><table><tbody>${prevClubs.map(c => `<tr><td class="l">${esc(c.from || '')}${c.to ? '–' + esc(c.to) : ''}</td><td class="l">${esc(c.n)}${c.loan ? ' <small>(δανεικός)</small>' : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
<p class="note">Πηγές: <a href="${esc(P.src)}" rel="nofollow">Wikipedia</a>${P.q ? `, <a href="https://www.wikidata.org/wiki/${P.q}" rel="nofollow">Wikidata</a>` : ''} (CC BY-SA). Γκολ και κάρτες: ESPN.</p></div>
<div><h2>${esc(grName(t))} στη Super League</h2><p>${pos}η θέση · ${s.pts} βαθμοί σε ${s.p} αγώνες · γκολ ${s.gf}:${s.ga}</p><p>${formHtml(s.games.slice(0, 5).map(g => g.r))}</p>
${next ? `<p>Επόμενος αγώνας: <a href="${U(matchPath(next))}">${esc(grName(next.h))} – ${esc(grName(next.a))}</a>, ${dShort(next.date)} ${esc(next.time)}</p>` : ''}
<p><a href="${teamUrl(t)}">Στατιστικά και ρόστερ ${esc(genOf(t))} →</a></p>
${mates.length ? `<h3>Άλλοι ${POS[P.pos]?.[1].toLowerCase() || 'παίκτες'} ${esc(genOf(t))}</h3><div class="chips light">${mates.map(x => `<a href="${playerUrl(x)}">${esc(x.dn)}</a>`).join('')}</div>` : ''}</div></div></section>`,
  });
}
if (PLAYERS.length) page('paiktes/', {
  title: `Παίκτες Super League ${seasonLabel(cur)}: σκόρερ, κάρτες, ρόστερ | ${NAME}`,
  desc: `Όλοι οι ${PLAYERS.length} παίκτες της Super League ${seasonLabel(cur)} ανά ομάδα και θέση, με ηλικία, εθνικότητα και βιογραφικό.`,
  crumbs: [['Παίκτες', 'paiktes/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Παίκτες Super League ${seasonLabel(cur)}</h1><p class="sub">${PLAYERS.length} παίκτες σε ${Object.keys(ROSTER).length} ομάδες.</p>
<input id="q" class="search" type="search" placeholder="Αναζήτηση παίκτη…" aria-label="Αναζήτηση παίκτη"><nav class="chips">${TABLE.filter(r => ROSTER[r.t]).map(r => `<a href="#${slugOf(r.t)}">${esc(grName(r.t))}</a>`).join('')}</nav></div></section>
${TOPS.length ? `<section class="band"><div class="wrap duo"><div><h2>Σκόρερ</h2><div class="scroll"><table><thead><tr><th></th><th class="l">Παίκτης</th><th class="l">Ομάδα</th><th>Γκολ</th><th class="hide-s">Πέν.</th></tr></thead><tbody>${TOPS.map(scorerRow).join('')}</tbody></table></div></div><div><h2>Κάρτες</h2><div class="scroll"><table><thead><tr><th></th><th class="l">Παίκτης</th><th class="l">Ομάδα</th><th>Κίτρ.</th><th>Κόκκ.</th></tr></thead><tbody>${TOPC.map((o, i) => `<tr><td class="pos">${i + 1}</td><td class="l team">${o.P ? `<a href="${playerUrl(o.P)}">${esc(o.P.dn)}</a>` : esc(o.name)}</td><td class="l">${tlink(o.t)}</td><td>${o.y}</td><td>${o.r}</td></tr>`).join('')}</tbody></table></div></div></div></section>` : ''}
<section class="band"><div class="wrap scards" id="plist">${TABLE.filter(r => ROSTER[r.t]).map(r => `<div class="scard" id="${slugOf(r.t)}"><h2><a href="${teamUrl(r.t)}">${esc(grName(r.t))}</a></h2><ul class="plist">${['GK', 'DF', 'MF', 'FW'].flatMap(pos => ROSTER[r.t].filter(p => p.pos === pos)).concat(ROSTER[r.t].filter(p => !POS[p.pos])).map(p => `<li data-n="${esc((p.dn + ' ' + p.name).toLowerCase())}"><a href="${playerUrl(p)}">${esc(p.dn)}</a> <small>${esc(p.posN || '')}${p.age != null ? ', ' + p.age : ''}</small></li>`).join('')}</ul></div>`).join('')}</div>
<p class="wrap note">Ρόστερ από τη Wikipedia, βιογραφικά από το Wikidata (CC BY-SA).</p></section>
<script>const n=s=>s.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'');document.getElementById('q').addEventListener('input',e=>{const v=n(e.target.value);document.querySelectorAll('#plist li').forEach(li=>li.hidden=v&&!n(li.dataset.n).includes(v));document.querySelectorAll('#plist .scard').forEach(c=>c.hidden=v&&!c.querySelector('li:not([hidden])'))});</script>`,
});

const h2h = (a, b) => M.filter(m => (m.h === a && m.a === b) || (m.h === b && m.a === a)).slice(-6).reverse();
const h2hHtml = (a, b) => { const H = h2h(a, b); return H.length ? `<div class="scroll"><table><tbody>${H.map(m => `<tr><td class="l">${m.date.slice(8)}/${m.date.slice(5, 7)}/${m.date.slice(2, 4)}</td><td class="l">${esc(grName(m.h))}</td><td class="sc">${m.hg}-${m.ag}</td><td class="l">${esc(grName(m.a))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="note">Δεν έχουν αναμετρηθεί τις δύο τελευταίες σεζόν.</p>'; };
const eventLd = (m, extra = {}) => ({ '@context': 'https://schema.org', '@type': 'SportsEvent', name: `${grName(m.h)} – ${grName(m.a)}`, sport: 'Soccer', startDate: m.time ? `${m.date}T${m.time}:00+02:00` : m.date, homeTeam: { '@type': 'SportsTeam', name: grName(m.h) }, awayTeam: { '@type': 'SportsTeam', name: grName(m.a) }, superEvent: { '@type': 'SportsEvent', name: `Super League ${seasonLabel(cur)}` }, eventStatus: 'https://schema.org/EventScheduled', ...extra });

// ---------- στήλη tipsters
const TIPD = JSON.parse(await fs.readFile('data/tips.json', 'utf8').catch(() => '{"tips":[]}'));
const TIPS = (TIPD.tips || []).map((t, i) => {
  const m = CUR.find(x => x.h === t.h && x.a === t.a && Math.abs(dObj(x.date) - dObj(t.date)) < 3 * 864e5);
  const f = FIX.find(x => x.h === t.h && x.a === t.a);
  const res = settle(t, m), st = +t.stake || 1;
  return { ...t, i, m, f, res, st, pl: res === 'won' ? st * (t.odds - 1) : res === 'lost' ? -st : 0 };
}).sort((a, b) => b.date.localeCompare(a.date));
const tipsDone = TIPS.filter(t => t.res && t.res !== 'void');
const TIPREC = { n: tipsDone.length, w: tipsDone.filter(t => t.res === 'won').length, pl: tipsDone.reduce((s, t) => s + t.pl, 0), staked: tipsDone.reduce((s, t) => s + t.st, 0) };
const tipCard = t => { const hn = grName(t.h), an = grName(t.a), url = t.m ? U(matchPath(t.m)) : t.f ? U(matchPath(t.f)) : null;
  return `<article class="tip ${t.res || 'open'}"><header><span>${dShort(t.date)}</span>${url ? `<a href="${url}">${esc(hn)} – ${esc(an)}</a>` : `<b>${esc(hn)} – ${esc(an)}</b>`}${t.m ? `<span class="fin">${t.m.hg}-${t.m.ag}</span>` : ''}</header>
<div class="pick"><b>${esc(pickLabel(t.pick, hn, an))}</b> @ <b>${(+t.odds).toFixed(2)}</b> <small>${t.st} ${t.st === 1 ? 'μονάδα' : 'μονάδες'}${t.book ? ' · ' + esc(t.book) : ''}</small>${t.res ? `<span class="res">${{ won: '✔ Κέρδισε', lost: '✘ Έχασε', void: 'Επιστροφή' }[t.res]}${t.res !== 'void' ? ` (${t.pl > 0 ? '+' : ''}${t.pl.toFixed(2).replace('.', ',')})` : ''}</span>` : ''}</div>
${t.text ? `<p>${esc(t.text)}</p>` : ''}</article>`; };
for (const f of FIX) {
  const A = ST[f.h]?.cur, B = ST[f.a]?.cur, nh = grName(f.h), na = grName(f.a);
  const cmp = A?.p && B?.p ? [['Βαθμοί/αγώνα', A.pts / A.p, B.pts / B.p, 2], ['Γκολ υπέρ', A.gf / A.p, B.gf / B.p, 1], ['Γκολ κατά', A.ga / A.p, B.ga / B.p, 1], ['Σουτ στην εστία', A.sot / A.p, B.sot / B.p, 1], ['Κόρνερ', A.corners / A.p, B.corners / B.p, 1], ['Κάρτες', A.cards / A.p, B.cards / B.p, 1], ['Over 1,5', A.o15 / A.p, B.o15 / B.p, 0], ['Over 2,5', A.o25 / A.p, B.o25 / B.p, 0], ['Γκολ-γκολ', A.btts / A.p, B.btts / B.p, 0], ['Ανέπαφη εστία', A.cs / A.p, B.cs / B.p, 0], ['Προηγείται στο ημίχρονο', A.nh ? A.htW / A.nh : 0, B.nh ? B.htW / B.nh : 0, 0], ['Ισοπαλία στο ημίχρονο', A.nh ? A.htD / A.nh : 0, B.nh ? B.htD / B.nh : 0, 0], ['Συνολικά κόρνερ αγώνα', (A.corners + A.cornA) / A.p, (B.corners + B.cornA) / B.p, 1], ['Over 4,5 κάρτες', A.nk ? A.crd45 / A.nk : 0, B.nk ? B.crd45 / B.nk : 0, 0]] : [];
  const fmt = (v, d) => (d === 0 ? pc(v) : v.toFixed(d).replace('.', ','));
  const fav = f.p[0] > f.p[2] ? nh : na;
  page(matchPath(f), {
    title: `${nh} – ${na}: προγνωστικά, πιθανότητες, στατιστικά (${dShort(f.date)}) | ${NAME}`,
    desc: `${nh} – ${na}, ${dLong(f.date)} ${f.time}: πιθανότητες 1-Χ-2, αναμενόμενα γκολ, over/under, φόρμα και μεταξύ τους αναμετρήσεις.`,
    crumbs: [['Αγωνιστικές', 'agonistiki/'], [`${ROUND_OF[mkey(f)] || ''}η αγωνιστική`, `agonistiki/${ROUND_OF[mkey(f)]}/`], [`${nh} – ${na}`, matchPath(f)]],
    ld: [eventLd(f)],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${esc(nh)} – ${esc(na)}</h1><p class="sub">${dLong(f.date)}, ${esc(f.time)} · Super League ${seasonLabel(cur)}</p><div class="livebox" data-live="${slugOf(f.h)}-${slugOf(f.a)}" data-day="${f.date}" data-full="1" hidden></div><script>${liveJs}</script>
<div style="max-width:760px;margin-top:20px">${strip(f.p)}<div class="legend"><span>${esc(nh)} ${pc(f.p[0])}</span><span>Ισοπαλία ${pc(f.p[1])}</span><span>${esc(na)} ${pc(f.p[2])}</span></div></div>
<div class="figs" style="max-width:760px"><div class="fig1"><b>${f1(f.pred.lam)} – ${f1(f.pred.mu)}</b><span>αναμενόμενα γκολ</span></div><div class="fig1"><b>${pc(f.o25)}</b><span>over 2,5 ${f.mo ? `(αγορά· μοντέλο ${pc(f.pred.o25)})` : '(μοντέλο)'}</span></div><div class="fig1"><b>${pc(f.pred.btts)}</b><span>σκοράρουν και οι δύο</span></div><div class="fig1"><b>${f.pred.top.map(x => x[0]).join(' · ')}</b><span>πιθανότερα ακριβή σκορ (${f.pred.top.map(x => pc(x[1])).join(' · ')})</span></div></div></div></section>
<section class="band"><div class="wrap duo"><div><p class="prose">${f.p[0] === f.p[2] ? 'Χωρίς φαβορί.' : `Φαβορί: ${esc(fav)} (${pc(Math.max(f.p[0], f.p[2]))}).`} Ισοπαλία: ${pc(f.p[1])}. Η αγορά δίνει over 2,5 ${pc(f.o25)} και το μοντέλο ${pc(f.pred.o25)}, με ${f1(f.pred.lam + f.pred.mu)} αναμενόμενα γκολ. Το πιθανότερο ακριβές σκορ (${f.pred.top[0][0]}) έχει μόνο ${pc(f.pred.top[0][1])}: επειδή τα σκορ με 3+ γκολ είναι πολλά και το καθένα σπάνιο, το πιθανότερο ακριβές σκορ είναι σχεδόν πάντα χαμηλό, ακόμα κι όταν το over είναι πιθανότερο.</p>
${cmp.length ? `<h2>Σύγκριση σεζόν</h2><div class="cmp" style="font-weight:600"><span></span><span style="text-align:right">${esc(nh)}</span><span></span><span>${esc(na)}</span><span></span></div>${cmp.map(([l, x, y, d]) => { const mx = Math.max(x, y) || 1; return `<div class="cmp"><span class="n1">${fmt(x, d)}</span><span class="bl"><i style="width:${(100 * x / mx).toFixed(0)}%"></i></span><span class="lb">${l}</span><span class="br"><i style="width:${(100 * y / mx).toFixed(0)}%"></i></span><span>${fmt(y, d)}</span></div>`; }).join('')}
<h3>Φόρμα</h3><p>${tlink(f.h)} ${formHtml(A.games.slice(0, 5).map(g => g.r))}</p><p>${tlink(f.a)} ${formHtml(B.games.slice(0, 5).map(g => g.r))}</p>` : ''}</div>
<div>${TIPS.filter(t => t.f === f).length ? `<h2>Tip</h2>${TIPS.filter(t => t.f === f).map(tipCard).join('')}<p><a href="${U('tipsters/')}">Όλα τα tips →</a></p>` : ''}<h2>Αποδόσεις και πιθανότητες</h2>${f.odds ? `<div class="scroll"><table><thead><tr><th class="l"></th><th>1</th><th>X</th><th>2</th></tr></thead><tbody><tr><td class="l">${f.espn ? 'Απόδοση DraftKings' : 'Μέση απόδοση'}</td>${f.odds.map(o => `<td>${o.toFixed(2)}</td>`).join('')}</tr><tr><td class="l"><b>Αγορά χωρίς γκανιότα</b></td>${f.mkt.map(p => `<td><b>${pc(p)}</b></td>`).join('')}</tr><tr><td class="l">Μοντέλο γκολ</td>${[f.pred.h, f.pred.d, f.pred.a].map(p => `<td>${pc(p)}</td>`).join('')}</tr></tbody></table></div>${(() => { const mo = moveOf(f); return mo ? `<p class="mvline"><b>Κίνηση στην ${mo.src}</b> (${mo.from.t.length > 10 ? mo.from.t.slice(8, 10) + '/' + mo.from.t.slice(5, 7) : mo.from.t} → ${mo.to.t.length > 10 ? mo.to.t.slice(8, 10) + '/' + mo.to.t.slice(5, 7) : mo.to.t}): ${[0, 1, 2].map(i => `${'1X2'[i]} ${mo.from.bfe[i].toFixed(2)} → <b>${mo.to.bfe[i].toFixed(2)}</b> ${mvTag(mo.mv[i])}`).join(' · ')}</p>` : (f.o?.bfeO ? `<p class="note">Betfair Exchange τώρα: ${f.o.bfeO.map((x, i) => '1X2'[i] + ' ' + x.toFixed(2)).join(' · ')}. Η κίνηση θα φανεί στην επόμενη ενημέρωση.</p>` : ''); })()}<p class="note">Σε έλεγχο 1.727 αγώνων (2018–2026) η αγορά ήταν πιο ακριβής από το μοντέλο, γι' αυτό τα ποσοστά της σελίδας είναι της αγοράς. Όπου το μοντέλο διαφωνεί πολύ, αξίζει να ψάξεις απουσίες και νέα.</p>` : '<p class="note">Δεν υπάρχουν ακόμα αποδόσεις· τα ποσοστά είναι του μοντέλου.</p>'}
<h3>Τελευταίες μεταξύ τους</h3>${h2hHtml(f.h, f.a)}${h2hLink(f.h, f.a)}</div></div></section>`,
  });
}

for (const m of CUR) {
  const nh = grName(m.h), na = grName(m.a);
  const rows = [['Ημίχρονο', m.hh, m.ha], ['Σουτ', m.hs, m.as], ['Σουτ στην εστία', m.hst, m.ast], ['Κόρνερ', m.hc, m.ac], ['Κίτρινες', m.hy, m.ay], ['Κόκκινες', m.hr, m.ar]];
  const mk = m.odds ? devig(...m.odds) : null;
  page(matchPath(m), {
    title: `${nh} – ${na} ${m.hg}-${m.ag} (${dShort(m.date)}): στατιστικά αγώνα | ${NAME}`,
    desc: `${nh} – ${na} ${m.hg}-${m.ag}, ${dLong(m.date)}, Super League ${seasonLabel(cur)}: σουτ, κόρνερ, κάρτες και μεταξύ τους αναμετρήσεις.`,
    crumbs: [['Αγωνιστικές', 'agonistiki/'], [`${ROUND_OF[mkey(m)] || ''}η αγωνιστική`, `agonistiki/${ROUND_OF[mkey(m)]}/`], [`${nh} – ${na}`, matchPath(m)]],
    ld: [eventLd(m, { eventStatus: 'https://schema.org/EventCompleted' })],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${esc(nh)} ${m.hg}-${m.ag} ${esc(na)}</h1><p class="sub">${dLong(m.date)}${m.time ? ', ' + esc(m.time) : ''} · Super League ${seasonLabel(cur)}${m.ref ? ' · Διαιτητής: ' + esc(m.ref) : ''}</p></div></section>
<section class="band"><div class="wrap duo"><div><h2>Στατιστικά αγώνα</h2><div class="scroll"><table><thead><tr><th class="l"></th><th>${esc(nh)}</th><th>${esc(na)}</th></tr></thead><tbody>${rows.map(([l, a, b]) => `<tr><td class="l">${l}</td><td>${a ?? '–'}</td><td>${b ?? '–'}</td></tr>`).join('')}</tbody></table></div>
${mk ? `<p class="note">Πριν τον αγώνα η αγορά έδινε ${esc(nh)} ${pc(mk[0])}, ισοπαλία ${pc(mk[1])}, ${esc(na)} ${pc(mk[2])}.</p>` : ''}
${m.ev ? `<h2>Γκολ και κάρτες</h2><ul class="tl">${[...m.ev.goals.map(g => ({ ...g, c: 0 })), ...m.ev.cards.filter(c => c.k === 'r').map(c => ({ ...c, c: 1 }))].sort((a, b) => a.m - b.m || a.x - b.x).map(g => `<li class="${g.side}"><b>${minTxt(g)}</b> ${g.c ? '<i class="rc" title="Κόκκινη κάρτα"></i>' : '⚽'} ${esc(g.p || '')}${g.k === 'pen' ? ' (πέν.)' : g.k === 'og' ? ' (αυτ.)' : ''} <small>${esc(grName(g.side === 'h' ? m.h : m.a))}</small></li>`).join('')}</ul>` : ''}
<p>${tlink(m.h)} · ${tlink(m.a)}</p></div><div><h2>Μεταξύ τους</h2>${h2hHtml(m.h, m.a)}${h2hLink(m.h, m.a)}</div></div></section>`,
  });
}


// ---------- παιχνίδι «Νίκησε το μοντέλο»: οι προβλέψεις του μοντέλου κλειδώνουν από την ημέρα του αγώνα
const LEDGER = 'data/predictions.json';
const led = JSON.parse(await fs.readFile(LEDGER, 'utf8').catch(() => '{}'));
const mid = m => `${m.date}-${slugOf(m.h)}-${slugOf(m.a)}`;
for (const f of nextRound) {
  const id = mid(f);
  if (f.date <= TODAY && led[id]) continue;
  const o = f.p.indexOf(Math.max(...f.p));
  const sc = f.pred.top.map(x => x[0]).find(x => { const [a, b] = x.split('-').map(Number); return (a > b ? 0 : a === b ? 1 : 2) === o; }) || f.pred.top[0][0];
  led[id] = { r: roundNo, date: f.date, time: f.time, h: f.h, a: f.a, pick: '1X2'[o], score: sc };
}
await fs.writeFile(LEDGER, JSON.stringify(led, null, 1));
const resOf = Object.fromEntries(CUR.map(m => [mid(m), `${m.hg}-${m.ag}`]));
const GAME = Object.entries(led).map(([id, e]) => ({ id, ...e, hn: grName(e.h), an: grName(e.a), res: resOf[id] || null, url: U(`agones/${id}/`) })).sort((a, b) => b.r - a.r || a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
const gameJs = `
const G=${JSON.stringify(GAME).replace(/</g, '\\u003c')};
const KEY='slgr-predictions';let P={};try{P=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(P))}catch(e){}};
const out=s=>{const[a,b]=s.split('-').map(Number);return a>b?'1':a===b?'X':'2'};
const pts=(p,r)=>!p||!r?0:p===r?3:out(p)===out(r)?1:0;
const locked=g=>new Date(g.date+'T'+(g.time||'00:00')+':00+02:00')<=new Date();
function render(){
 const rounds=[...new Set(G.map(g=>g.r))];let me=0,mo=0,n=0;
 document.getElementById('game').innerHTML=rounds.map(r=>{const L=G.filter(g=>g.r===r);const done=L.every(g=>g.res);let a=0,b=0;
  const rows=L.map(g=>{const p=P[g.id],lk=locked(g),pm=pts(p,g.res),pb=pts(g.score,g.res);if(g.res){a+=pm;b+=pb;if(p){me+=pm;mo+=pb;n++}}
   const [x,y]=(p||'-').split('-');
   const inp=lk?'<b>'+(p||'–')+'</b>':'<input inputmode="numeric" maxlength="2" aria-label="Γκολ '+g.hn+'" data-id="'+g.id+'" data-s="0" value="'+(x||'')+'"> - <input inputmode="numeric" maxlength="2" aria-label="Γκολ '+g.an+'" data-id="'+g.id+'" data-s="1" value="'+(y||'')+'">';
   return '<tr><td class="l"><a href="'+g.url+'">'+g.hn+' – '+g.an+'</a><small>'+g.date.slice(8)+'/'+g.date.slice(5,7)+' '+g.time+'</small></td><td class="pick">'+inp+'</td><td>'+(lk||g.res?g.score:'<span class="hid" title="Φαίνεται μετά τη σέντρα">?</span>')+'</td><td>'+(g.res?'<b>'+g.res+'</b>':'–')+'</td><td>'+(g.res?(p?'<b class="p'+pm+'">'+pm+'</b>':'–')+' / '+pb:'')+'</td></tr>'}).join('');
  return '<h2>'+r+'η αγωνιστική'+(done?' · εσύ '+a+' – μοντέλο '+b:'')+'</h2><div class="scroll"><table class="gt"><thead><tr><th class="l">Αγώνας</th><th>Η πρόβλεψή σου</th><th>Μοντέλο</th><th>Τελικό</th><th>Πόντοι (εσύ / μοντ.)</th></tr></thead><tbody>'+rows+'</tbody></table></div>'}).join('');
 document.getElementById('score').innerHTML=n?'<div class="fig1"><b>'+me+'</b><span>οι πόντοι σου</span></div><div class="fig1"><b>'+mo+'</b><span>πόντοι μοντέλου στους ίδιους αγώνες</span></div><div class="fig1"><b>'+(me>mo?'Νικάς!':me===mo?'Ισοπαλία':'Χάνεις')+'</b><span>σε '+n+' αγώνες</span></div>':'<p class="note" style="font-size:15px">Βάλε σκορ στους αγώνες και γύρνα μετά την αγωνιστική να δεις αν νίκησες το μοντέλο.</p>';
 document.getElementById('share').hidden=!n;document.getElementById('share').dataset.t='Στη Super League έκανα '+me+' πόντους και το μοντέλο '+mo+'. Νίκησέ το κι εσύ: '+location.href;
}
document.addEventListener('input',e=>{const t=e.target;if(!t.dataset.id)return;t.value=t.value.replace(/\\D/g,'').slice(0,2);const I=document.querySelectorAll('input[data-id="'+t.dataset.id+'"]');const v=[I[0].value,I[1].value];if(v[0]!==''&&v[1]!=='')P[t.dataset.id]=(+v[0])+'-'+(+v[1]);else delete P[t.dataset.id];save();document.getElementById('saved').textContent='Αποθηκεύτηκε ✓';});
document.getElementById('share').onclick=async e=>{const t=e.target.dataset.t;try{if(navigator.share)await navigator.share({text:t});else{await navigator.clipboard.writeText(t);e.target.textContent='Αντιγράφηκε ✓'}}catch(x){}};
render();`;
page('paixnidi/', {
  title: `Νίκησε το μοντέλο: προβλέψεις Super League ${roundNo}ης αγωνιστικής | ${NAME}`,
  desc: `Δωρεάν παιχνίδι προβλέψεων για τη Super League: βάλε σκορ στους αγώνες της ${roundNo}ης αγωνιστικής και δες αν νικάς το μοντέλο μας.`,
  crumbs: [['Νίκησε το μοντέλο', 'paixnidi/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Νίκησε το μοντέλο</h1><p class="sub">Βάλε σκορ σε κάθε αγώνα της αγωνιστικής πριν τη σέντρα. Ακριβές σκορ: 3 πόντοι · σωστό 1-Χ-2: 1 πόντος. Το ίδιο παίρνει και το μοντέλο μας.</p><div class="figs" id="score"></div><p><button id="share" class="btn" hidden>Μοιράσου το σκορ σου</button></p></div></section>
<section class="band"><div class="wrap"><p class="note" id="saved" aria-live="polite">Οι προβλέψεις σου αποθηκεύονται μόνο σε αυτή τη συσκευή.</p><div id="game"><p>Φόρτωση…</p></div>
<p><a href="${U('kouiz/')}">Παίξε και το καθημερινό κουίζ «Ποια ομάδα είναι;» →</a></p>
<p class="note">Η πρόβλεψη του μοντέλου φαίνεται μόλις ξεκινήσει ο αγώνας, για να μην επηρεάσει τη δική σου. Τα αποτελέσματα ενημερώνονται κάθε Δευτέρα και Πέμπτη. Παιχνίδι για διασκέδαση, χωρίς χρήματα.</p></div></section>
<script>${gameJs}</script>`,
});

// ---------- καθημερινό κουίζ «Ποια ομάδα είναι;»
const rk = (slug, t) => RANK[slug].find(r => r.t === t);
const ordn = n => n + 'η';
const QUIZ = TABLE.filter(r => r.p).map(r => {
  const t = r.t, s = ST[t].cur, R = k => rk(k, t), last = s.games[0];
  const c = [
    `Σουτ ανά αγώνα: ${sval(STATS.find(x => x.slug === 'sout'), R('sout')?.v)} (${ordn(R('sout')?.pos)} στη λίγκα).`,
    `Κόρνερ ανά αγώνα: ${f1(s.corners / s.p)} · κάρτες ανά αγώνα: ${f1(s.cards / s.p)}.`,
    `Over 2,5 σε ${pc(s.o25 / s.p)} των αγώνων της · γκολ-γκολ σε ${pc(s.btts / s.p)}.`,
    `Στο ημίχρονο προηγήθηκε σε ${s.htW} αγώνες · ανατροπές: ${s.comeW} · χαμένα προβαδίσματα: ${s.leadLost + s.leadDrew}.`,
    `Εντός έδρας ${s.home.join('-')}, εκτός ${s.away.join('-')} (νίκες-ισοπαλίες-ήττες).`,
    `${s.pts} βαθμοί σε ${s.p} αγώνες, γκολ ${s.gf}:${s.ga}.`,
    `Τελευταίος αγώνας: ${last.home ? 'εντός' : 'εκτός'} έδρας, αντίπαλος ${grName(last.opp)}, σκορ ${last.home ? last.m.hg + '-' + last.m.ag : last.m.ag + '-' + last.m.hg} (πρώτα τα δικά της γκολ).`,
  ];
  return { n: grName(t), url: teamUrl(t), c };
});
const quizJs = `
const Q=${JSON.stringify(QUIZ).replace(/</g, '\\u003c')};
const names=Q.map(q=>q.n).sort((a,b)=>a.localeCompare(b,'el'));
const day=()=>{const d=new Date(Date.now()+2*36e5);return d.toISOString().slice(0,10)};
const dnum=Math.floor(new Date(day()+'T00:00:00Z')/864e5);
let idx=((dnum*5+3)%Q.length+Q.length)%Q.length,practice=false;
const KEY='slgr-quiz';let S={};try{S=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}};
let st={shown:1,wrong:[],done:false,win:false};
if(S.day===day()&&S.st)st=S.st;
const $=id=>document.getElementById(id);
function render(){const q=Q[idx];
 $('clues').innerHTML=q.c.slice(0,st.shown).map((c,i)=>'<li><span>'+(i+1)+'</span>'+c+'</li>').join('');
 $('opts').innerHTML=st.done?'':names.map(n=>'<button class="opt'+(st.wrong.includes(n)?' no':'')+'"'+(st.wrong.includes(n)?' disabled':'')+'>'+n+'</button>').join('');
 $('more').hidden=st.done||st.shown>=q.c.length;
 $('res').innerHTML=st.done?(st.win?'<p class="big">Σωστά! Ήταν '+q.n+' με '+st.shown+(st.shown===1?' ένδειξη':' ενδείξεις')+'.</p>':'<p class="big">Ήταν '+q.n+'.</p>')+'<p><a href="'+q.url+'">Δες τα στατιστικά της →</a></p>':'';
 $('share').hidden=!st.done||practice;$('again').hidden=!st.done;
 $('streak').textContent=S.streak?'Σερί: '+S.streak+(S.streak===1?' μέρα':' μέρες'):'';
}
function finish(win){st.done=true;st.win=win;if(!practice){const y=new Date(new Date(day()+'T00:00:00Z')-864e5).toISOString().slice(0,10);S.streak=win?(S.last===y?(S.streak||0)+1:1):0;if(win)S.last=day();}}
document.addEventListener('click',e=>{const b=e.target;if(b.classList.contains('opt')&&!st.done){if(b.textContent===Q[idx].n)finish(true);else{st.wrong.push(b.textContent);if(st.shown<Q[idx].c.length)st.shown++;else finish(false)}if(!practice){S.day=day();S.st=st;save()}render()}});
$('more').onclick=()=>{st.shown++;if(!practice){S.day=day();S.st=st;save()}render()};
$('again').onclick=()=>{practice=true;idx=Math.floor(Math.random()*Q.length);st={shown:1,wrong:[],done:false,win:false};render()};
$('share').onclick=async e=>{const t='Ποια ομάδα είναι; '+day().slice(8)+'/'+day().slice(5,7)+' '+(st.win?'✅ με '+st.shown+'/7 ενδείξεις':'❌')+' '+'🟥'.repeat(st.wrong.length)+(st.win?'🟩':'')+' '+location.href;try{if(navigator.share)await navigator.share({text:t});else{await navigator.clipboard.writeText(t);e.target.textContent='Αντιγράφηκε ✓'}}catch(x){}};
render();`;
page('kouiz/', {
  title: `Ποια ομάδα είναι; Καθημερινό κουίζ Super League | ${NAME}`,
  desc: 'Καθημερινό κουίζ ποδοσφαίρου: μάντεψε την ομάδα της Super League από τα στατιστικά της, με όσο λιγότερες ενδείξεις μπορείς.',
  crumbs: [['Κουίζ', 'kouiz/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Ποια ομάδα είναι;</h1><p class="sub">Μια ομάδα της Super League κάθε μέρα. Μάντεψέ την από τα στατιστικά της. Κάθε λάθος απάντηση φέρνει νέα ένδειξη· έχεις 7.</p><p class="note" id="streak"></p></div></section>
<section class="band"><div class="wrap quiz"><ol id="clues" class="clues"></ol><p><button id="more" class="btn ghost">Δείξε άλλη ένδειξη</button></p><div id="opts" class="opts"></div><div id="res"></div><p><button id="share" class="btn" hidden>Μοιράσου το αποτέλεσμα</button> <button id="again" class="btn ghost" hidden>Εξάσκηση με τυχαία ομάδα</button></p>
<p class="note">Τα στατιστικά είναι της σεζόν ${seasonLabel(cur)} και ενημερώνονται κάθε Δευτέρα και Πέμπτη. Νέα ομάδα κάθε μέρα στις 00:00.</p>
<p><a href="${U('paixnidi/')}">Παίξε και το «Νίκησε το μοντέλο» →</a></p></div></section>
<script>${quizJs}</script>`,
});

// ---------- σελίδες αγωνιστικών
function standAt(L) {
  const T = {}; for (const t of TEAMS) T[t] = { t, p: 0, pts: 0, gf: 0, ga: 0 };
  for (const m of L) { for (const [t, gf, ga] of [[m.h, m.hg, m.ag], [m.a, m.ag, m.hg]]) { const r = T[t]; if (!r) continue; r.p++; r.gf += gf; r.ga += ga; r.pts += gf > ga ? 3 : gf === ga ? 1 : 0; } }
  return Object.values(T).sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf);
}
const resRow = m => `<div class="rr"><span class="t1">${tlink(m.h)}</span><a class="sc" href="${U(matchPath(m))}">${m.hg} - ${m.ag}</a><span class="t2">${tlink(m.a)}</span>${m.ev?.goals.length ? `<small class="sco">${m.ev.goals.map(g => `${esc(g.p || '')} ${minTxt(g)}${g.k === 'pen' ? ' (π)' : g.k === 'og' ? ' (αυτ.)' : ''}`).join(' · ')}</small>` : ''}</div>`;
for (const R of ROUNDS) {
  const all = [...R.items, ...R.extra], played = all.filter(x => x.played).map(x => x.m), up = all.filter(x => !x.played).map(x => x.m);
  const before = standAt(CUR.filter(m => m.date <= R.last)), prevSt = standAt(CUR.filter(m => m.date < R.first));
  const g = played.reduce((a, m) => a + m.hg + m.ag, 0);
  const dates = R.first === R.last ? dLong(R.first) : `${dShort(R.first)} – ${dShort(R.last)}`;
  const nav = `<p class="rnav">${R.n > 1 ? `<a href="${roundUrl(R.n - 1)}">← ${R.n - 1}η αγωνιστική</a>` : '<span></span>'}<a href="${U('agonistiki/')}">Όλες</a>${R.n < ROUNDS.length ? `<a href="${roundUrl(R.n + 1)}">${R.n + 1}η αγωνιστική →</a>` : '<span></span>'}</p>`;
  const top = played.flatMap(m => m.ev?.goals.filter(x => x.k !== 'og').map(x => x.p) || []).reduce((o, p) => (o[p] = (o[p] || 0) + 1, o), {});
  const multi = Object.entries(top).filter(([, n]) => n > 1);
  page(`agonistiki/${R.n}/`, {
    title: `${R.n}η αγωνιστική Super League ${seasonLabel(cur)}: ${R.done ? 'αποτελέσματα, σκόρερ, βαθμολογία' : 'πρόγραμμα, προγνωστικά, live σκορ'} | ${NAME}`,
    desc: `${R.n}η αγωνιστική της Super League ${seasonLabel(cur)} (${dates}): ${R.done ? `όλα τα αποτελέσματα, οι σκόρερ με τα λεπτά των γκολ και η βαθμολογία μετά την αγωνιστική. ${g} γκολ σε ${played.length} αγώνες.` : 'πρόγραμμα με ώρες, πιθανότητες για κάθε αγώνα, live σκορ και η βαθμολογία.'}`,
    crumbs: [['Αγωνιστικές', 'agonistiki/'], [`${R.n}η αγωνιστική`, `agonistiki/${R.n}/`]],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${R.n}η αγωνιστική Super League ${seasonLabel(cur)}</h1><p class="sub">${dates}${played.length ? ` · ${g} γκολ σε ${played.length} αγώνες (${f1(g / played.length)} ανά αγώνα)` : ''}</p>${nav}
${up.length ? `<div class="board">${up.map(fxRow).join('')}</div><script>${liveJs}</script>` : ''}</div></section>
<section class="band"><div class="wrap duo"><div>${played.length ? `<h2>Αποτελέσματα</h2><div class="results">${played.map(resRow).join('')}</div>` : ''}
${played.length ? `<h3>Η αγωνιστική σε αριθμούς</h3><div class="figs" style="margin-top:0"><div class="fig1"><b>${played.filter(m => m.hg > m.ag).length}-${played.filter(m => m.hg === m.ag).length}-${played.filter(m => m.hg < m.ag).length}</b><span>1-Χ-2</span></div><div class="fig1"><b>${played.filter(m => m.hg + m.ag > 2).length}/${played.length}</b><span>over 2,5</span></div><div class="fig1"><b>${played.filter(m => m.hg && m.ag).length}/${played.length}</b><span>γκολ-γκολ</span></div></div>${multi.length ? `<p class="note">Με πάνω από ένα γκολ: ${multi.map(([p, n]) => `${esc(p)} (${n})`).join(', ')}.</p>` : ''}` : ''}</div>
<div><h2>Βαθμολογία ${R.done ? 'μετά την αγωνιστική' : 'πριν την αγωνιστική'}</h2><div class="scroll"><table><thead><tr><th></th><th class="l">Ομάδα</th><th>Αγ</th><th>Γκολ</th><th>Β</th><th class="hide-s"></th></tr></thead><tbody>${(R.done ? before : prevSt).map((r, i) => { const pi = prevSt.findIndex(x => x.t === r.t), d = R.done && R.n > 1 ? pi - i : 0; return `<tr><td class="pos">${i + 1}</td><td class="l team">${tlink(r.t)}</td><td>${r.p}</td><td>${r.gf}:${r.ga}</td><td><b>${r.pts}</b></td><td class="hide-s mv">${d > 0 ? '<span class="up">▲' + d + '</span>' : d < 0 ? '<span class="dn">▼' + -d + '</span>' : ''}</td></tr>`; }).join('')}</tbody></table></div></div></div></section>`,
  });
}
page('agonistiki/', {
  title: `Αγωνιστικές Super League ${seasonLabel(cur)}: πρόγραμμα και αποτελέσματα | ${NAME}`,
  desc: `Όλες οι αγωνιστικές της Super League ${seasonLabel(cur)} με αποτελέσματα, σκόρερ, βαθμολογία και πρόγραμμα.`,
  crumbs: [['Αγωνιστικές', 'agonistiki/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Αγωνιστικές Super League ${seasonLabel(cur)}</h1><div class="tgrid">${[...ROUNDS].reverse().map(R => `<a href="${roundUrl(R.n)}"><span>${R.n}η αγωνιστική</span><span>${R.done ? dShort(R.first) : 'τώρα'}</span></a>`).join('')}</div></div></section>`,
});


{
  const W = WF, settled = VL.filter(v => v.won != null), vProfit = settled.reduce((s, v) => s + (v.won ? v.price - 1 : -1), 0);
  page('montelo/', {
    title: `Ευκαιρίες αξίας Super League και έλεγχος μοντέλου | ${NAME}`,
    desc: `Πού το μοντέλο μας βλέπει αξία στις αποδόσεις της Super League και πώς τα πήγε σε ${W.n} αγώνες: ακρίβεια, κέρδος και CLV, με όλα τα στοιχήματα.`,
    crumbs: [['Μοντέλο & ευκαιρίες', 'montelo/']],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Ευκαιρίες και έλεγχος μοντέλου</h1><p class="sub">Αγώνες όπου η καλύτερη απόδοση (κάτω από ${MAX_PRICE}) είναι μεγαλύτερη από τη «δίκαιη» τιμή του μοντέλου μας κατά ${Math.round(EV_TH * 100)}% και πάνω, και πώς τα πήγε αυτό από το 2018.</p></div></section>
<section class="band"><div class="wrap"><h2>Τρέχουσες ευκαιρίες</h2>${OPP.length ? `<div class="scroll"><table><thead><tr><th class="l">Αγώνας</th><th class="l">Επιλογή</th><th>Μοντέλο</th><th>Αγορά</th><th>Δίκαιη</th><th>Καλύτερη</th><th>Αξία</th><th class="l">Έξυπνα χρήματα</th></tr></thead><tbody>${OPP.map(o => `<tr${o.strong ? ' class="strong"' : ''}><td class="l"><a href="${U(matchPath(o.f))}">${esc(grName(o.f.h))} – ${esc(grName(o.f.a))}</a><small style="display:block;color:var(--mute)">${dShort(o.f.date)} ${esc(o.f.time)}</small></td><td class="l"><b>${'1X2'[o.i]}</b> ${esc(pickName(o.f, o.i))}</td><td>${pc(o.pm)}</td><td>${o.pmk ? pc(o.pmk) : '–'}</td><td>${(1 / o.pm).toFixed(2)}</td><td><b>${o.price.toFixed(2)}</b><small style="display:block;color:var(--mute)">${esc(BOOKS[o.book])}</small></td><td class="pos-v"><b>${pp(o.ev)}</b></td><td class="l">${o.strong ? '<b class="sig">Ισχυρό σήμα</b><br>' : ''}${mvTag(o.mv)}</td></tr>`).join('')}</tbody></table></div>` : '<p>Αυτή τη στιγμή δεν υπάρχει αγώνας όπου η καλύτερη απόδοση ξεπερνά τη δίκαιη τιμή του μοντέλου κατά ' + Math.round(EV_TH * 100) + '%.</p>'}
<p class="note">Αποδόσεις από το football-data.co.uk (${Object.values(BOOKS).filter(b => b !== 'DraftKings').join(', ')}) και την ESPN (DraftKings), όπως ήταν στην τελευταία ενημέρωση· μπορεί να έχουν αλλάξει. Δεν είναι οι τιμές των ελληνικών εταιρειών. «Αξία» = πιθανότητα μοντέλου × καλύτερη απόδοση − 1.</p></div></section>
<section class="band"><div class="wrap duo"><div><h2>Πώς τα πήγε το μοντέλο</h2><p class="prose">Έλεγχος σε ${W.n} αγώνες από ${dLong(W.from)}: για κάθε αγώνα το μοντέλο εκπαιδεύτηκε μόνο με όσους είχαν παιχτεί πριν, όπως θα συνέβαινε στην πράξη.</p>
<div class="scroll"><table><thead><tr><th class="l">Ακρίβεια 1-Χ-2 (log loss, μικρότερο = καλύτερο)</th><th></th></tr></thead><tbody><tr><td class="l">Μοντέλο μας</td><td><b>${W.ll.model.toFixed(3).replace('.', ',')}</b></td></tr><tr><td class="l">Αγορά πριν τον αγώνα (άνοιγμα)</td><td>${W.ll.open.toFixed(3).replace('.', ',')}</td></tr><tr><td class="l">Αγορά στο κλείσιμο</td><td>${W.ll.close.toFixed(3).replace('.', ',')}</td></tr></tbody></table></div>
<p class="prose">Οι αποδόσεις κλεισίματος είναι πιο ακριβείς γιατί ενσωματώνουν απουσίες, ενδεκάδες και τα χρήματα των επαγγελματιών.</p>
<h3>Τα στοιχήματα «αξίας» (> ${Math.round(EV_TH * 100)}%)</h3><div class="figs" style="margin-top:0"><div class="fig1"><b>${W.B.length}</b><span>στοιχήματα</span></div><div class="fig1"><b class="${W.profit >= 0 ? 'pos-v' : 'neg-v'}">${W.profit >= 0 ? '+' : ''}${W.profit.toFixed(1).replace('.', ',')} μον.</b><span>κέρδος (ROI ${pp(W.profit / (W.B.length || 1))})</span></div><div class="fig1"><b class="${W.clv >= 0 ? 'pos-v' : 'neg-v'}">${pp(W.clv)}</b><span>CLV</span></div></div>
<h3>Με την κίνηση των «έξυπνων» χρημάτων</h3><div class="scroll"><table><thead><tr><th class="l">Ευκαιρίες μοντέλου όπου τα χρήματα στην Pinnacle/Betfair…</th><th>Στοιχ.</th><th>ROI</th></tr></thead><tbody><tr><td class="l">πήγαν <b>προς</b> την επιλογή <small>(στοίχημα στο άνοιγμα· η κίνηση φαίνεται μετά)</small></td><td>${W.sharp.with.n}</td><td class="pos-v">${pp(W.sharp.with.roi)}</td></tr><tr><td class="l">πήγαν <b>αντίθετα</b></td><td>${W.sharp.against.n}</td><td class="neg-v">${pp(W.sharp.against.roi)}</td></tr><tr><td class="l"><b>Ισχυρό σήμα:</b> αξία και κίνηση υπέρ, στοίχημα στο κλείσιμο (καλύτερη απόδοση)</td><td>${W.sharp.sig.n}</td><td class="${W.sharp.sig.roi >= 0 ? 'pos-v' : 'neg-v'}"><b>${pp(W.sharp.sig.roi)}</b></td></tr><tr><td class="l">το ίδιο, με τη <b>μέση</b> απόδοση κλεισίματος</td><td>${W.sharp.sigAvg.n}</td><td>${pp(W.sharp.sigAvg.roi)}</td></tr></tbody></table></div>
<p class="note">Ισχυρό σήμα ανά σεζόν: ${Object.entries(W.sharp.sigSeasons).sort().map(([y, g]) => `${y}–${String(+y + 1).slice(2)}: ${g.n} (${pp(g.pr / g.n)})`).join(' · ')}. Λίγα στοιχήματα τον χρόνο, κυρίως ισοπαλίες, και αποτελέσματα που αλλάζουν πολύ από σεζόν σε σεζόν. Οι αποδόσεις «κλεισίματος» των εταιρειών δεν καταγράφονται όλες την ίδια στιγμή, οπότε μέρος του κέρδους μπορεί να μην ήταν διαθέσιμο στην πράξη. Η καταγραφή από τώρα θα δείξει αν ισχύει.</p>
<h3>Ανά σεζόν</h3><div class="scroll"><table><thead><tr><th class="l">Σεζόν</th><th>Στοιχήματα</th><th>ROI</th></tr></thead><tbody>${Object.entries(W.seasons).sort().map(([y, g]) => `<tr><td class="l">${y}–${String(+y + 1).slice(2)}</td><td>${g.n}</td><td class="${g.pr >= 0 ? 'pos-v' : 'neg-v'}">${pp(g.pr / g.n)}</td></tr>`).join('')}</tbody></table></div>
<p class="prose"><b>Τι σημαίνουν αυτά:</b> το μοντέλο είναι περίπου όσο καλό όσο οι αποδόσεις πριν τον αγώνα, όχι καλύτερο από το κλείσιμο. Οι «ευκαιρίες» με απόδοση κάτω από ${MAX_PRICE} έδωσαν ${pp(W.profit / (W.B.length || 1))} σε ${W.B.length} στοιχήματα, αλλά το αποτέλεσμα αλλάζει πολύ από σεζόν σε σεζόν και ο κανόνας βρέθηκε δοκιμάζοντας πολλούς, οπότε δεν είναι αποδεδειγμένο πλεονέκτημα. Στα αουτσάιντερ (απόδοση ${MAX_PRICE}+) το μοντέλο τα υπερεκτιμά: ${W.outN} τέτοια «ευκαιρίες» έδωσαν ${pp(W.outRoi)}, γι' αυτό δεν εμφανίζονται. Η πραγματική απόδειξη θα είναι η καταγραφή δίπλα, που ξεκίνησε στις 21/11/2026.</p></div>
<div><h2>Καταγεγραμμένες ευκαιρίες</h2><p class="note">Κάθε ευκαιρία καταγράφεται τη μέρα που εμφανίζεται και δεν αλλάζει. ${settled.length ? `Μέχρι τώρα: ${settled.length} κρίθηκαν, κέρδος ${vProfit >= 0 ? '+' : ''}${vProfit.toFixed(2).replace('.', ',')} μονάδες.` : 'Η καταγραφή ξεκίνησε στις ' + dLong(TODAY) + '.'}</p>${VL.length ? `<div class="scroll"><table><tbody>${VL.slice(0, 40).map(v => `<tr><td class="l">${v.date.slice(8)}/${v.date.slice(5, 7)}</td><td class="l">${esc(grName(v.h))} – ${esc(grName(v.a))}</td><td><b>${v.pick}</b> @ ${v.price.toFixed(2)}</td><td>${v.res ? `${v.res} ${v.won ? '<span class="pos-v">✔</span>' : '<span class="neg-v">✘</span>'}` : '–'}</td><td>${v.clv != null ? pp(v.clv) : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
<h3>Ιστορικό ελέγχου (τελευταία 30)</h3><div class="scroll"><table><tbody>${[...W.B].reverse().slice(0, 30).map(b => `<tr><td class="l">${b.m.date.slice(8)}/${b.m.date.slice(5, 7)}/${b.m.date.slice(2, 4)}</td><td class="l">${esc(grName(b.m.h))} – ${esc(grName(b.m.a))}</td><td><b>${'1X2'[b.i]}</b> @ ${b.price.toFixed(2)}</td><td>${b.m.hg}-${b.m.ag} ${b.won ? '<span class="pos-v">✔</span>' : '<span class="neg-v">✘</span>'}</td><td>${pp(b.clv)}</td></tr>`).join('')}</tbody></table></div></div></div></section>
<section class="band"><div class="wrap"><p class="note">Οι εκτιμήσεις είναι στατιστικές και δεν αποτελούν συμβουλή στοιχήματος. Μια μεγάλη διαφορά με την αγορά μπορεί να σημαίνει ότι η αγορά ξέρει κάτι (απουσία, ενδεκάδα) που το μοντέλο δεν ξέρει. 21+ · Παίξε υπεύθυνα.</p></div></section>`,
  });
}

page('tipsters/', {
  title: `Tips Super League: προγνωστικά αγωνιστικής με ανάλυση | ${NAME}`,
  desc: `Τα προγνωστικά της στήλης για τους αγώνες της Super League, με ανάλυση, απόδοση και καταγεγραμμένο ιστορικό${TIPREC.n ? `: ${TIPREC.w}/${TIPREC.n} επιτυχίες, ${TIPREC.pl >= 0 ? '+' : ''}${TIPREC.pl.toFixed(1)} μονάδες` : ''}.`,
  crumbs: [['Tipsters', 'tipsters/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Tips${TIPD.author ? ' του ' + esc(TIPD.author) : ''}</h1><p class="sub">Προγνωστικά για τη Super League με ανάλυση. Κάθε tip καταγράφεται πριν τον αγώνα και κρίνεται αυτόματα από το τελικό σκορ.</p>
${TIPREC.n ? `<div class="figs"><div class="fig1"><b>${TIPREC.w}/${TIPREC.n}</b><span>επιτυχίες</span></div><div class="fig1"><b class="${TIPREC.pl >= 0 ? '' : ''}">${TIPREC.pl >= 0 ? '+' : ''}${TIPREC.pl.toFixed(2).replace('.', ',')}</b><span>μονάδες κέρδος</span></div><div class="fig1"><b>${pp(TIPREC.pl / TIPREC.staked)}</b><span>ROI</span></div></div>` : ''}</div></section>
<section class="band"><div class="wrap duo"><div><h2>Ανοιχτά tips</h2>${TIPS.filter(t => !t.res).map(tipCard).join('') || '<p>Τα tips της επόμενης αγωνιστικής έρχονται σύντομα.</p>'}</div>
<div><h2>Ιστορικό</h2>${TIPS.filter(t => t.res).map(tipCard).join('') || '<p class="note">Δεν έχει κριθεί ακόμα κανένα tip.</p>'}</div></div></section>
<section class="band"><div class="wrap"><p class="note">Τα tips είναι προσωπική άποψη και δεν αποτελούν συμβουλή στοιχήματος. 21+ · Παίξε υπεύθυνα.</p></div></section>`,
});

page('statistika/', {
  title: `Στοιχηματικά στατιστικά Super League ${seasonLabel(cur)}: ημίχρονο, ανατροπές, over, κόρνερ | ${NAME}`,
  desc: `Στοιχηματικά στατιστικά ομάδων Super League ${seasonLabel(cur)}: over/under, γκολ-γκολ, ημίχρονο/τελικό, ανατροπές, κόρνερ, κάρτες και κέρδος ανά ομάδα.`,
  crumbs: [['Στατιστικά', 'statistika/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Στοιχηματικά στατιστικά Super League ${seasonLabel(cur)}</h1><p class="sub">${STATS.length} κατατάξεις μετά από ${CUR.length} αγώνες. Πάτα μια κατηγορία για τον πλήρη πίνακα.</p>
<nav class="chips" aria-label="Ομάδες κατηγοριών">${GROUPS.map(g => `<a href="#${gid(g)}">${g}</a>`).join('')}</nav></div></section>
${GROUPS.map(g => `<section class="band" id="${gid(g)}"><div class="wrap"><h2>${g}</h2>${GDESC[g] ? `<p class="note">${GDESC[g]}</p>` : ''}<div class="scards">${STATS.filter(st => st.g === g).map(st => `<div class="scard"><h3><a href="${statUrl(st)}">${st.name}</a></h3>${statBars(st, RANK[st.slug].slice(0, 5))}<a class="more" href="${statUrl(st)}">Όλες οι ομάδες →</a></div>`).join('')}</div></div></section>`).join('')}`,
});
for (const st of STATS) {
  const L = RANK[st.slug], top = L[0];
  const lead = top ? `Στην κορυφή${st.asc ? ' (χαμηλότερη τιμή)' : ''}: ${grName(top.t)} (${sval(st, top.v)})${L[1] ? `, ακολουθεί ${grName(L[1].t)} (${sval(st, L[1].v)})` : ''}.` : '';
  page(`statistika/${st.slug}/`, {
    title: `${st.h} – Super League ${seasonLabel(cur)} | ${NAME}`,
    desc: `${st.h} στη Super League ${seasonLabel(cur)}: πλήρης κατάταξη των ${L.length} ομάδων. ${lead}`.slice(0, 160),
    crumbs: [['Στατιστικά', 'statistika/'], [st.name, `statistika/${st.slug}/`]],
    body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>${esc(st.h)}</h1><p class="sub">Super League ${seasonLabel(cur)} · ${CUR.length} αγώνες · ενημέρωση ${dLong(TODAY)}</p></div></section>
<section class="band"><div class="wrap duo"><div><p class="prose">${esc(st.about)} ${esc(lead)}</p>
<div class="scroll"><table><thead><tr><th></th><th class="l">Ομάδα</th><th>Αγ</th><th>${esc(st.name)}</th><th class="l hide-s">Σύνολο</th></tr></thead><tbody>${L.map(r => `<tr><td class="pos">${r.pos}</td><td class="l team">${tlink(r.t)}</td><td>${r.s.p}</td><td><b>${sval(st, r.v)}</b></td><td class="l hide-s">${st.raw ? st.tot(r.s) : esc(st.tot(r.s))}</td></tr>`).join('')}</tbody></table></div></div>
<div><h2>Γράφημα</h2>${statBars(st, L)}<h3>Άλλα στατιστικά</h3><nav class="chips light">${STATS.filter(x => x !== st).map(x => `<a href="${statUrl(x)}">${x.name}</a>`).join('')}</nav></div></div></section>`,
  });
}

// ---------- αναρτήσεις Telegram: το build γράφει τις υποψήφιες, το scripts/telegram.mjs στέλνει όσες δεν έχουν σταλεί
{
  const now = Date.now(), kick = x => new Date(`${x.date}T${x.time || '12:00'}:00+02:00`).getTime();
  const tl = x => esc(x), RG = '<i>21+ | Παίζουμε υπεύθυνα. Δεν αποτελεί συμβουλή στοιχήματος.</i>', TG = [];
  for (const t of TIPS) { if (t.res || !t.f || kick(t.f) <= now) continue; const hn = grName(t.h), an = grName(t.a);
    TG.push({ key: `tip-${t.date}-${slugOf(t.h)}-${slugOf(t.a)}-${String(t.pick).toLowerCase().replace(/\s+/g, '')}`, text: `🎯 <b>Νέο tip</b>\n\n⚽ ${tl(hn)} – ${tl(an)}\n🕗 ${dShort(t.f.date)} ${t.f.time}\n\n👉 <b>${tl(pickLabel(t.pick, hn, an))}</b> @${(+t.odds).toFixed(2)}${t.text ? `\n\n📝 ${tl(t.text)}` : ''}\n\n📊 Όλα τα tips: ${SITE_URL}/tipsters/\n\n${RG}` }); }
  if (curRound && !curRound.done) { const up = curRound.items.filter(x => !x.played).map(x => x.m), first = Math.min(...up.map(kick));
    if (first - now < 36 * 3600e3 && first > now) TG.push({ key: `prev-${cur}-${curRound.n}`, text: `⚽ <b>Super League · ${curRound.n}η αγωνιστική</b>\n\n${up.map(f => `${dShort(f.date)} ${f.time} · ${tl(grName(f.h))} – ${tl(grName(f.a))}\n   1 ${pc(f.p[0])} · Χ ${pc(f.p[1])} · 2 ${pc(f.p[2])} · over ${pc(f.o25)}`).join('\n')}\n\n📊 Πιθανότητες, live σκορ και ανάλυση: ${SITE_URL}/agonistiki/${curRound.n}/\n🎮 Νίκησε το μοντέλο: ${SITE_URL}/paixnidi/\n\n${RG}` }); }
  const lastDone = [...ROUNDS].reverse().find(R => R.done);
  if (lastDone && lastDone.last >= new Date(now - 4 * 864e5).toISOString().slice(0, 10)) { const L = [...lastDone.items, ...lastDone.extra].filter(x => x.played).map(x => x.m);
    TG.push({ key: `res-${cur}-${lastDone.n}`, text: `🏁 <b>Super League · Αποτελέσματα ${lastDone.n}ης αγωνιστικής</b>\n\n${L.map(m => `${m.hg > m.ag ? '<b>' + tl(grName(m.h)) + '</b>' : tl(grName(m.h))} ${m.hg}-${m.ag} ${m.ag > m.hg ? '<b>' + tl(grName(m.a)) + '</b>' : tl(grName(m.a))}`).join('\n')}\n\n📊 Σκόρερ, βαθμολογία, στατιστικά: ${SITE_URL}/agonistiki/${lastDone.n}/` }); }
  await fs.writeFile('telegram-queue.json', JSON.stringify(TG, null, 1));
}

if (SHOPD.items.length) page('eshop/', {
  title: `Φανέλες και είδη ομάδων Super League | ${NAME}`,
  desc: 'Φανέλες, κασκόλ και είδη οπαδών για τις ομάδες της Super League από το Sport Arena (sportarena.gr).',
  crumbs: [['Eshop', 'eshop/']],
  body: `<section class="hero band"><div class="wrap"><!--crumbs--><h1>Eshop</h1><p class="sub">Είδη για τις ομάδες της Super League από το <a href="${utm(SHOP_URL, 'eshop')}" rel="sponsored noopener" target="_blank" style="color:var(--card)">Sport Arena</a>.</p></div></section>
${TEAMS.filter(t => shopFor(t).length).map(t => `<section class="band"><div class="wrap"><h2>${tlink(t)}</h2><div class="prods">${shopFor(t).slice(0, 8).map(p => prodCard(p, 'eshop-' + slugOf(t))).join('')}</div></div></section>`).join('')}`,
});

page('404.html', { title: `Η σελίδα δεν βρέθηκε | ${NAME}`, desc: 'Η σελίδα δεν βρέθηκε.', body: `<section class="band"><div class="wrap"><h1>Η σελίδα δεν βρέθηκε</h1><p><a href="${U('')}">Επιστροφή στην αρχική</a></p></div></section>` });

// ---------- εγγραφή
await fs.rm(OUT, { recursive: true, force: true });
for (const [p, html] of pages) {
  const file = p.endsWith('.html') ? path.join(OUT, p) : path.join(OUT, p, 'index.html');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, html);
}
await fs.mkdir(path.join(OUT, 'assets'), { recursive: true });
await fs.copyFile('src/style.css', path.join(OUT, 'assets/style.css'));
const sm = pages.filter(([p]) => !p.endsWith('.html')).map(([p]) => `<url><loc>${SITE_URL}/${p}</loc><lastmod>${TODAY}</lastmod></url>`).join('');
await fs.writeFile(path.join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sm}</urlset>`);
await fs.writeFile(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
if (process.env.CNAME) await fs.writeFile(path.join(OUT, 'CNAME'), process.env.CNAME + '\n');
console.log(`${pages.length} σελίδες · ${CUR.length} αγώνες ${seasonLabel(cur)} · ${FIX.length} επόμενοι · ${TEAMS.length} ομάδες`);
