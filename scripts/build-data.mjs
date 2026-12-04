// Rebuilds public/usl-comp-data.json for the USL Total Compensation Estimation Calculator.
//
// Sources
//   American Soccer Analysis (app.americansocceranalysis.com/api/v1): matches, per-match player
//     minutes, xG and xA, team xG, every shot with its minute and xG, and half lengths.
//   ESPN's public match feed (site.api.espn.com): starting lineups, substitution and red-card minutes.
//   ESPN players are fuzzy-matched to ASA players by name within each team and match, checked against minutes.
//
// Node 18+, from the repo root:
//   node scripts/build-data.mjs            -> the two most recent seasons with matches
//   node scripts/build-data.mjs 2025 2026  -> exactly these seasons
// The file is only rewritten when the data changed. It also runs in a browser as an ES module (for testing).

const ASA = 'https://app.americansocceranalysis.com/api/v1/';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const LEAGUES = {uslc: 'usa.usl.1', usl1: 'usa.usl.l1'};
const AL = [];
for (let c = 35; c <= 126; c++) if (c !== 92) AL.push(String.fromCharCode(c)); // minutes 0-90 as one character each
const r2 = x => Math.round(x * 100) / 100;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, required) {
  for (let t = 0; t < 5; t++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
      if (r.status === 400 || r.status === 404) break;
    } catch {}
    await sleep(800 * 2 ** t);
  }
  if (required) throw new Error('Request failed: ' + url);
  return null;
}
const asa = p => getJSON(ASA + p, true);
const espn = (lg, p) => getJSON(ESPN + LEAGUES[lg] + '/' + p, false); // ESPN gaps fall back to ASA-only inference

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---------- fuzzy names ----------
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function jw(s, t) {
  if (s === t) return 1;
  const n = s.length, m = t.length;
  if (!n || !m) return 0;
  const w = Math.max(0, Math.floor(Math.max(n, m) / 2) - 1), ms = new Array(n).fill(false), mt = new Array(m).fill(false);
  let c = 0;
  for (let i = 0; i < n; i++) for (let j = Math.max(0, i - w); j < Math.min(m, i + w + 1); j++) if (!mt[j] && s[i] === t[j]) { ms[i] = mt[j] = true; c++; break; }
  if (!c) return 0;
  let k = 0, tr = 0;
  for (let i = 0; i < n; i++) if (ms[i]) { while (!mt[k]) k++; if (s[i] !== t[k]) tr++; k++; }
  const j = (c / n + c / m + (c - tr / 2) / c) / 3;
  let l = 0;
  while (l < 4 && l < n && l < m && s[l] === t[l]) l++;
  return j + l * 0.1 * (1 - j);
}
export function nameSim(a, b) {
  const A = norm(a), Bn = norm(b);
  if (!A || !Bn) return 0;
  if (A === Bn) return 1;
  const ta = A.split(' '), tb = Bn.split(' ');
  const tok = Math.max(...ta.filter(x => x.length > 2).flatMap(x => tb.filter(y => y.length > 2).map(y => jw(x, y))), 0);
  const last = jw(ta.at(-1), tb.at(-1));
  const contain = A.includes(Bn) || Bn.includes(A) ? 0.9 : 0;
  return Math.max(contain, 0.45 * jw(A, Bn) + 0.35 * Math.max(last, tok) + 0.2 * (ta[0][0] === tb[0][0] ? 1 : 0));
}

// ---------- match clock ----------
// ESPN clock text ("75'", "45'+2'", "90'+4'") to ASA's expanded minute (counts stoppage time) using ASA's half lengths.
function clockToExp(c, P, L) {
  const s = c?.displayValue || '', base = parseInt(s);
  if (!isFinite(base)) return null;
  const add = +(s.match(/\+\s*(\d+)/)?.[1] || 0);
  const per = base < 45 || (base === 45 && add > 0) ? 1 : 2, p = P[per];
  if (!p) return Math.min(L, base + add);
  const gm = per === 2 && base === 45 && add === 0 ? p.min_game_minute : base + add; // a "45'" substitution happens at half time
  return Math.min(p.max_expanded_minute, Math.max(p.min_expanded_minute, p.min_expanded_minute + gm - p.min_game_minute));
}
function interval(p, P, L) {
  const plays = p.plays || [], subs = plays.filter(x => x.substitution), red = plays.find(x => x.redCard);
  let s = 0, e = L;
  if (p.subbedIn) { s = clockToExp(subs[0]?.clock, P, L) ?? 0; if (p.subbedOut && subs[1]) e = clockToExp(subs[1].clock, P, L) ?? L; }
  else if (p.subbedOut && subs[0]) e = clockToExp(subs[0].clock, P, L) ?? L;
  if (red) { const r = clockToExp(red.clock, P, L); if (r != null) e = Math.min(e, r); }
  return [s, Math.max(s, e)];
}

// seeded random numbers so the uncertainty ranges are identical on every rebuild
function rng(str) {
  let a = 0;
  for (const ch of str) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0;
  return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
// 95% range of the on-minus-off xG difference per 90, resampling the club's matches
function gapRange(per, seed) {
  const r = rng(seed), n = per.length, out = [];
  for (let b = 0; b < 1000; b++) {
    let on = 0, off = 0, fOn = 0, aOn = 0, fOff = 0, aOff = 0;
    for (let i = 0; i < n; i++) { const x = per[Math.floor(r() * n)]; on += x[0]; off += x[1]; fOn += x[2]; aOn += x[3]; fOff += x[4]; aOff += x[5]; }
    if (on > 0 && off > 0) out.push((fOn - aOn) / on * 90 - (fOff - aOff) / off * 90);
  }
  out.sort((a, b) => a - b);
  return out.length ? [out[Math.floor(out.length * 0.025)], out[Math.floor(out.length * 0.975)]] : [0, 0];
}

async function season(lg, yr, list, tm, pn, log) {
  const gxList = await asa(`${lg}/games/xgoals?season_name=${yr}`);
  const gx = Object.fromEntries(gxList.map(g => [g.game_id, g]));
  const games = list.filter(g => gx[g.game_id]).sort((a, b) => a.date_time_utc.localeCompare(b.date_time_utc));
  const ids = new Set(games.map(g => g.game_id));
  const tids = [...new Set(games.flatMap(g => [g.home_team_id, g.away_team_id]))].sort((a, b) => tm[a].team_name.localeCompare(tm[b].team_name));
  const ti = Object.fromEntries(tids.map((t, i) => [t, i]));
  const tOf = g => Date.parse(g.date_time_utc.replace(' UTC', 'Z').replace(' ', 'T'));
  const md = g => new Date(tOf(g) - 7 * 3600e3).toISOString().slice(5, 10);
  const G = games.map(g => { const x = gx[g.game_id]; return [md(g), ti[g.home_team_id], ti[g.away_team_id], g.home_score, g.away_score, r2(x.home_team_xgoals), r2(x.away_team_xgoals)]; });
  const gi = Object.fromEntries(games.map((g, i) => [g.game_id, i]));
  const em = Object.fromEntries(games.map(g => [g.game_id, Math.max(90, g.expanded_minutes || 90)]));
  const tg = tids.map(t => games.map((g, i) => (g.home_team_id === t || g.away_team_id === t) ? i : -1).filter(i => i >= 0));

  // per-match player stats, one request per club (keeps each response under the API's 10,000-row cap)
  const perTeam = await pool(tids, 4, t => asa(`${lg}/players/xgoals?season_name=${yr}&split_by_games=true&team_id=${t}`));
  const rows = perTeam.flatMap((r, i) => r.filter(x => ids.has(x.game_id) && x.team_id === tids[i]));
  log(`${lg} ${yr}: ${games.length} matches, ${rows.length} player-match rows`);

  // shot times and half lengths
  const detail = await pool(games, 6, async g => {
    const [shots, periods] = await Promise.all([asa(`${lg}/games/shots?game_id=${g.game_id}`), asa(`${lg}/games/periods?game_id=${g.game_id}`)]);
    return {shots: (shots || []).filter(s => !s.own_goal), periods: periods || []};
  });
  log(`${lg} ${yr}: shots and half lengths loaded`);

  // ESPN events, matched to ASA matches by kickoff time and team names
  const day = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
  const dates = [...new Set(games.flatMap(g => [day(tOf(g) - 8 * 3600e3), day(tOf(g) - 4 * 3600e3)]))];
  const boards = await pool(dates, 6, d => espn(lg, `scoreboard?dates=${d}`));
  const evs = new Map();
  for (const b of boards) for (const e of b?.events || []) {
    const c = e.competitions?.[0]?.competitors || [], h = c.find(x => x.homeAway === 'home'), a = c.find(x => x.homeAway === 'away');
    if (h && a) evs.set(e.id, {id: e.id, t: Date.parse(e.date), h: h.team, a: a.team});
  }
  const teamSim = (T, E) => Math.max(nameSim(T.team_name, E.displayName), nameSim(T.team_short_name, E.shortDisplayName || E.location),
    T.team_abbreviation && E.abbreviation && T.team_abbreviation.toLowerCase() === E.abbreviation.toLowerCase() ? 0.9 : 0);
  const usedEv = new Set();
  const evOf = games.map(g => {
    let best = null, bs = 0;
    for (const e of evs.values()) {
      if (usedEv.has(e.id) || Math.abs(e.t - tOf(g)) > 12 * 3600e3) continue;
      const s1 = teamSim(tm[g.home_team_id], e.h) + teamSim(tm[g.away_team_id], e.a), s2 = teamSim(tm[g.home_team_id], e.a) + teamSim(tm[g.away_team_id], e.h);
      if (Math.max(s1, s2) > bs) { bs = Math.max(s1, s2); best = {e, flip: s2 > s1}; }
    }
    if (best && bs >= 1.3) { usedEv.add(best.e.id); return best; }
    return null;
  });
  const sums = await pool(evOf, 6, x => x ? espn(lg, 'summary?event=' + x.e.id) : null);
  log(`${lg} ${yr}: ${evOf.filter(Boolean).length} of ${games.length} matches found on ESPN`);

  // who was on the pitch when, per player and match
  const byGT = new Map();
  for (const r of rows) if ((r.minutes_played || 0) > 0) { const k = r.game_id + '|' + r.team_id; if (!byGT.has(k)) byGT.set(k, []); byGT.get(k).push(r); }
  const IV = new Map(), Lg = [];
  const qa = {matches: games.length, espnMatches: 0, appearances: 0, matched: 0, fallback: 0, minutesWithin3: 0, unmatched: []};
  games.forEach((g, k) => {
    const {periods} = detail[k], P = Object.fromEntries(periods.map(q => [q.period_id, q]));
    const L = periods.length ? Math.max(...periods.map(q => q.max_expanded_minute)) : em[g.game_id];
    Lg[k] = L;
    const sum = sums[k], ev = evOf[k];
    if (sum) qa.espnMatches++;
    for (const side of ['home', 'away']) {
      const team = side === 'home' ? g.home_team_id : g.away_team_id, asaRows = byGT.get(g.game_id + '|' + team) || [];
      let ros = [];
      if (sum && ev) {
        const es = ev.flip ? (side === 'home' ? 'away' : 'home') : side, et = ev.e[es === 'home' ? 'h' : 'a'];
        const R = (sum.rosters || []).find(x => x.team?.id === et.id) || (sum.rosters || []).find(x => x.homeAway === es);
        ros = (R?.roster || []).filter(p => p.starter || p.subbedIn).map(p => ({name: p.athlete?.displayName || '', starter: !!p.starter, iv: interval(p, P, L)}));
      }
      const pairs = [];
      asaRows.forEach((r, i) => ros.forEach((e, j) => {
        const s = nameSim(pn[r.player_id] || '', e.name), dm = Math.abs((e.iv[1] - e.iv[0]) - r.minutes_played);
        if (s >= 0.85 || (s >= 0.6 && dm <= 4)) pairs.push([s - (dm > 6 ? 0.1 : 0), i, j, dm]);
      }));
      pairs.sort((a, b) => b[0] - a[0]);
      const ui = new Set(), uj = new Set(), hit = [];
      for (const [, i, j, dm] of pairs) { if (ui.has(i) || uj.has(j)) continue; ui.add(i); uj.add(j); hit[i] = {iv: ros[j].iv, st: ros[j].starter, dm}; }
      // nicknames ("Quimi" vs "Arquímides"): pair a leftover ASA player with the only leftover ESPN player whose minutes agree
      asaRows.forEach((r, i) => {
        if (hit[i]) return;
        const c = ros.map((e, j) => [j, Math.abs((e.iv[1] - e.iv[0]) - r.minutes_played)]).filter(([j, dm]) => !uj.has(j) && dm <= 2);
        if (c.length === 1 && nameSim(pn[r.player_id] || '', ros[c[0][0]].name) >= 0.45) { uj.add(c[0][0]); hit[i] = {iv: ros[c[0][0]].iv, st: ros[c[0][0]].starter, dm: c[0][1]}; }
      });
      asaRows.forEach((r, i) => {
        qa.appearances++;
        let x = hit[i];
        if (x) { qa.matched++; if (x.dm <= 3) qa.minutesWithin3++; }
        else {
          qa.fallback++;
          if (ros.length && qa.unmatched.length < 25) qa.unmatched.push(`${pn[r.player_id]} (${tm[team].team_abbreviation} ${md(g)})`);
          const m = r.minutes_played;
          x = {iv: m >= L - 1 ? [0, L] : m > L / 2 ? [0, m] : [L - m, L], st: m > L / 2};
        }
        IV.set(r.player_id + '|' + team + '|' + g.game_id, x);
      });
    }
  });
  log(`${lg} ${yr}: ${qa.matched} of ${qa.appearances} appearances matched to ESPN, ${qa.fallback} inferred from minutes`);

  // player records
  const groups = {};
  for (const r of rows) { const k = r.player_id + '|' + r.team_id; (groups[k] = groups[k] || {id: r.player_id, t: r.team_id, rows: []}).rows.push(r); }
  const PL = Object.values(groups).map(p => {
    const t = ti[p.t], list = tg[t], m = new Array(list.length).fill(0), st = new Array(list.length).fill(0), pos = {};
    let xg = 0, xa = 0, g = 0, a = 0, sh = 0, kp = 0;
    for (const r of p.rows) {
      const k = list.indexOf(gi[r.game_id]);
      if (k < 0) continue;
      const mm = r.minutes_played || 0;
      m[k] = mm > 0 ? Math.min(90, Math.max(1, Math.round(mm * 90 / em[r.game_id]))) : 0;
      xg += r.xgoals || 0; xa += r.xassists || 0; g += r.goals || 0; a += r.primary_assists || 0; sh += r.shots || 0; kp += r.key_passes || 0;
      pos[r.general_position] = (pos[r.general_position] || 0) + mm;
    }
    // on/off: team xG for and against while he was on the pitch vs off it, from shot minutes
    const per = list.map((gk, k) => {
      const game = games[gk], L = Lg[gk], x = m[k] > 0 ? IV.get(p.id + '|' + p.t + '|' + game.game_id) : null, iv = x ? x.iv : [0, 0];
      if (x && x.st) st[k] = 1;
      const on = (iv[1] - iv[0]) * 90 / L;
      let fOn = 0, aOn = 0, fOff = 0, aOff = 0;
      for (const s of detail[gk].shots) {
        const inside = s.expanded_minute >= iv[0] && s.expanded_minute < iv[1], mine = s.team_id === p.t;
        if (mine) inside ? fOn += s.shot_xg : fOff += s.shot_xg; else inside ? aOn += s.shot_xg : aOff += s.shot_xg;
      }
      return [on, 90 - on, fOn, aOn, fOff, aOff];
    });
    const tot = per.reduce((s, x) => s.map((v, i) => v + x[i]), [0, 0, 0, 0, 0, 0]);
    // shown only with at least three full matches' worth of minutes both on and off
    const [lo, hi] = gapRange(per, `${lg}${yr}${p.id}${p.t}`);
    const oo = tot[0] >= 270 && tot[1] >= 270 ? [r2(tot[0] / 90), r2(tot[1] / 90), r2(tot[2]), r2(tot[3]), r2(tot[4]), r2(tot[5]), r2(lo), r2(hi)] : 0;
    let hex = '';
    for (let k = 0; k < st.length; k += 4) hex += (st[k] | st[k + 1] << 1 | st[k + 2] << 2 | st[k + 3] << 3).toString(16);
    const ps = Object.entries(pos).sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    return [pn[p.id] || 'Unknown', t, ps, m.map(x => AL[x]).join(''), r2(xg), r2(xa), g, a, sh, kp, hex, oo];
  }).filter(p => /[^#]/.test(p[3])).sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]));
  return {data: {teams: tids.map(t => [tm[t].team_abbreviation, tm[t].team_name, tm[t].team_short_name]), games: G, players: PL}, qa};
}

export async function build({seasons = null, only = null, log = () => {}} = {}) {
  const now = new Date(), Y = now.getFullYear();
  const C = {
    v: 2,
    built: `${Y}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    source: 'American Soccer Analysis API (matches, minutes, xG, shot times) and ESPN match lineups (starts, substitution times), league regular season. Minutes are regulation-equivalent.',
    enc: AL.join(''),
    leagues: {},
    qa: {}
  };
  for (const lg of Object.keys(LEAGUES)) {
    if (only && !only[lg]) continue;
    const teams = await asa(`${lg}/teams`), players = await asa(`${lg}/players`);
    const tm = Object.fromEntries(teams.map(t => [t.team_id, t])), pn = Object.fromEntries(players.map(p => [p.player_id, p.player_name]));
    const want = only ? only[lg] : seasons || [Y - 2, Y - 1, Y].map(String);
    const lists = {};
    for (const yr of want) {
      const reg = (await asa(`${lg}/games?season_name=${yr}`) || []).filter(g => !g.knockout_game && g.status === 'FullTime');
      if (reg.length) lists[yr] = reg;
    }
    let keep = Object.keys(lists).sort();
    if (!seasons && !only) keep = keep.slice(-2);
    C.leagues[lg] = {};
    for (const yr of keep) {
      const {data, qa} = await season(lg, yr, lists[yr], tm, pn, log);
      C.leagues[lg][yr] = data;
      C.qa[lg + yr] = qa;
    }
  }
  return C;
}

// ---------- command line ----------
if (typeof process !== 'undefined' && process.versions?.node && typeof window === 'undefined') {
  const fs = await import('node:fs');
  const OUT = new URL('../public/usl-comp-data.json', import.meta.url);
  const args = process.argv.slice(2);
  const C = await build({seasons: args.length ? args : null, log: console.log});
  for (const [k, q] of Object.entries(C.qa)) console.log(k, JSON.stringify({...q, unmatched: q.unmatched.length}));
  if (fs.existsSync(OUT)) {
    const old = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    if (old.v === C.v && JSON.stringify(old.leagues) === JSON.stringify(C.leagues)) { console.log('No change in the data; file left as it was.'); process.exit(0); }
  }
  fs.writeFileSync(OUT, JSON.stringify(C));
  console.log('Wrote public/usl-comp-data.json');
}
