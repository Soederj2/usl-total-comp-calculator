# USL Total Compensation Estimation Calculator

Enter the terms of a proposed contract for any USL Championship or USL League One player and see the estimated payout across a range of scenarios, based on that player's past performance.

**This is not financial advice.** Talk to an agent and/or the USLPA before signing a contract. This project is independent and not affiliated with the USL, the USLPA or American Soccer Analysis.

## How it works
- Pick a league, season, club and player. Their real match minutes, expected goals (xG) and expected assists (xA) set the rates.
- Enter base salary and bonus terms: win, clean sheet, goal, assist, appearance and start bonuses, paid per event, every N events, or on an escalator.
- Win and clean-sheet chances come from Poisson odds on each match's team xG and xG against, weighted by the player's minutes.
- 20,000 simulated seasons give the range of outcomes; the "where to push" panel shows which bonus line is worth the most per extra dollar.

## Data
All player and match data comes from the free [American Soccer Analysis](https://app.americansocceranalysis.com/) API, league regular season only. Minutes are regulation-equivalent (a full match counts as 90). ASA doesn't publish starts, so an appearance of more than 45 minutes counts as a start.

A GitHub Action (`.github/workflows/refresh-data.yml`) rebuilds `public/usl-comp-data.json` every Tuesday and commits only when the numbers changed. Run it by hand from the Actions tab, or locally:

```
node scripts/build-data.mjs
```

## Files
- `public/index.html`: the whole calculator, one static page, with a first-visit "How to use it" popup.
- `public/faq.html`: how to use it, and answers to common player questions.
- `public/usl-comp-data.json`: every player-season, compact format.
- `scripts/build-data.mjs`: pulls from the ASA API and writes the data file (Node 18+).

## Run it locally
```
python3 -m http.server 8000 -d public
```
Then open http://localhost:8000.

## Hosting
Cloudflare Workers (static assets), connected to this repo with Workers Builds. `wrangler.jsonc` points Cloudflare at the `public` folder; there is no build command, and the deploy command is the default `npx wrangler deploy`. Every push to `main` redeploys the site.
