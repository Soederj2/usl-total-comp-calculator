// Rebuilds public/usl-comp-data.json from the free American Soccer Analysis API.
// Needs Node 18 or newer. From the repo root:
//   node scripts/build-data.mjs            -> the two most recent seasons with matches
//   node scripts/build-data.mjs 2025 2026  -> exactly these seasons
// The file is only rewritten when the data actually changed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = new URL('../public/usl-comp-data.json', import.meta.url);

const API = 'https://app.americansocceranalysis.com/api/v1/';
const Y = new Date().getFullYear();
const PICKED = process.argv.length > 2;
const SEASONS = PICKED ? process.argv.slice(2) : [Y - 2, Y - 1, Y].map(String);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(path) {
  for (let t = 0; t < 4; t++) {
    try { const r = await fetch(API + path); if (r.ok) return r.json(); } catch {}
    await sleep(1500 * (t + 1));
  }
  throw new Error('ASA request failed: ' + path);
}

// minutes 0-90 stored as one printable character per match
const AL = [];
for (let c = 35; c <= 126; c++) if (c !== 92) AL.push(String.fromCharCode(c));
const r2 = x => Math.round(x * 100) / 100;
const today = new Date();
const C = {
  v: 1,
  built: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
  source: 'American Soccer Analysis API, league regular season. Minutes are regulation-equivalent (ASA minutes x 90 / match length incl. stoppage).',
  enc: AL.join(''),
  leagues: {}
};

for (const lg of ['uslc', 'usl1']) {
  const teams = await get(`${lg}/teams`);
  const players = await get(`${lg}/players`);
  const tm = Object.fromEntries(teams.map(t => [t.team_id, t]));
  const pn = Object.fromEntries(players.map(p => [p.player_id, p.player_name]));
  C.leagues[lg] = {};
  for (const yr of SEASONS) {
    const all = await get(`${lg}/games?season_name=${yr}`);
    const gxList = await get(`${lg}/games/xgoals?season_name=${yr}`);
    const gx = Object.fromEntries(gxList.map(g => [g.game_id, g]));
    const games = all.filter(g => !g.knockout_game && g.status === 'FullTime' && gx[g.game_id])
      .sort((a, b) => a.date_time_utc.localeCompare(b.date_time_utc));
    if (!games.length) { console.log(`${lg} ${yr}: no regular-season matches yet, skipped`); continue; }
    const ids = new Set(games.map(g => g.game_id));
    const tids = [...new Set(games.flatMap(g => [g.home_team_id, g.away_team_id]))]
      .sort((a, b) => tm[a].team_name.localeCompare(tm[b].team_name));
    const ti = Object.fromEntries(tids.map((t, i) => [t, i]));
    const md = s => { const d = new Date(s.replace(' UTC', 'Z').replace(' ', 'T')); d.setUTCHours(d.getUTCHours() - 7); return d.toISOString().slice(5, 10); };
    const G = games.map(g => { const x = gx[g.game_id]; return [md(g.date_time_utc), ti[g.home_team_id], ti[g.away_team_id], g.home_score, g.away_score, r2(x.home_team_xgoals), r2(x.away_team_xgoals)]; });
    const gi = Object.fromEntries(games.map((g, i) => [g.game_id, i]));
    const em = Object.fromEntries(games.map(g => [g.game_id, Math.max(90, g.expanded_minutes || 90)]));
    const tg = tids.map(t => games.map((g, i) => (g.home_team_id === t || g.away_team_id === t) ? i : -1).filter(i => i >= 0));
    // per-team requests keep each response under the API's 10,000-row cap
    const rows = [];
    for (const t of tids) {
      const r = await get(`${lg}/players/xgoals?season_name=${yr}&split_by_games=true&team_id=${t}`);
      for (const x of r) if (ids.has(x.game_id) && x.team_id === t) rows.push(x);
    }
    const P = {};
    for (const r of rows) { const k = r.player_id + '|' + r.team_id; (P[k] = P[k] || {id: r.player_id, t: r.team_id, rows: []}).rows.push(r); }
    const PL = Object.values(P).map(p => {
      const t = ti[p.t], list = tg[t], m = new Array(list.length).fill(0), pos = {};
      let xg = 0, xa = 0, g = 0, a = 0, sh = 0, kp = 0;
      for (const r of p.rows) {
        const k = list.indexOf(gi[r.game_id]);
        if (k < 0) continue;
        const mm = r.minutes_played || 0;
        m[k] = mm > 0 ? Math.min(90, Math.max(1, Math.round(mm * 90 / em[r.game_id]))) : 0;
        xg += r.xgoals || 0; xa += r.xassists || 0; g += r.goals || 0; a += r.primary_assists || 0; sh += r.shots || 0; kp += r.key_passes || 0;
        pos[r.general_position] = (pos[r.general_position] || 0) + mm;
      }
      const ps = Object.entries(pos).sort((x, y) => y[1] - x[1])[0]?.[0] || '';
      return [pn[p.id] || 'Unknown', t, ps, m.map(x => AL[x]).join(''), r2(xg), r2(xa), g, a, sh, kp];
    }).filter(p => /[^#]/.test(p[3])).sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]));
    C.leagues[lg][yr] = {teams: tids.map(t => [tm[t].team_abbreviation, tm[t].team_name, tm[t].team_short_name]), games: G, players: PL};
    console.log(`${lg} ${yr}: ${tids.length} clubs, ${G.length} matches, ${PL.length} players`);
  }
}
// by default keep only the two most recent seasons that have matches
if (!PICKED) for (const lg in C.leagues) for (const yr of Object.keys(C.leagues[lg]).sort().slice(0, -2)) delete C.leagues[lg][yr];

if (existsSync(OUT)) {
  const old = JSON.parse(readFileSync(OUT, 'utf8'));
  if (JSON.stringify(old.leagues) === JSON.stringify(C.leagues)) { console.log('No change in the data; file left as it was.'); process.exit(0); }
}
writeFileSync(OUT, JSON.stringify(C));
console.log('Wrote public/usl-comp-data.json');
