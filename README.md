# USL Total Compensation Estimation Calculator

**A free tool that shows USL Championship and League One players what a contract offer is actually worth, before they sign it.**

![The calculator showing a striker's expected season pay, base vs. bonus split, and the simulated range of outcomes](docs/screenshot.png)

**This is not financial advice.** Talk to an agent and/or the USLPA before signing a contract. This project is independent and not affiliated with the USL, the USLPA or American Soccer Analysis.

## Why it exists

Most USL contracts pair a modest base salary with bonuses for wins, clean sheets, goals, assists, appearances and starts. The bonuses can be a big share of a player's pay, but they're hard to value: a $500 win bonus means very different money for a starting center back on a top club than for a rotation winger on a struggling one. Clubs negotiate with data. Most players don't have any.

This calculator closes that gap. A player picks themselves from the list, types in the offer on the table, and gets:

- **Expected season pay**, split into base salary and expected bonuses
- **A realistic range**: what they'd earn in a bad, typical or great season, not just one number
- **What each bonus is worth**, given their own minutes and output
- **Where to push**: which bonus line earns them the most for each extra dollar the club adds, so they know what to ask for

It started as a private calculator built for one player's contract renegotiation and was rebuilt as a free public tool so any USL player can use it. Nothing a player types is saved or sent anywhere.

## How it works

- Pick a league, season, club and player. Their real match minutes, expected goals (xG) and expected assists (xA) set the rates.
- Enter base salary and bonus terms: win, clean sheet, goal, assist, appearance and start bonuses, paid per event, every N events, or on an escalator.
- Choose a playing-time scenario: last season's usage, a two-season average, or every game for 90 minutes.
- Win and clean-sheet chances come from Poisson odds on each match's team xG and xG against, weighted by the player's minutes.
- "With him on vs off" splits every shot by whether the player was on the pitch at that minute, with a resampled range so the page only calls a difference when the data supports it.
- 20,000 simulated seasons give the range of outcomes. The "where to push" panel shows which bonus line is worth the most per extra dollar.

### Design decisions

- **Free, with no sign-up and no tracking.** The players who need it most are the ones on minimum deals. Everything runs in the browser.
- **A range, not a point estimate.** Bonus income swings a lot from season to season. A single number would overstate how sure anyone can be.
- **Don't overclaim.** The on/off comparison only reports a difference when the resampled range supports one.
- **Free, public data only.** That keeps the tool free to run and the method open to inspect.

## Data

Match stats, minutes, xG, xA and the minute and xG of every shot come from the free [American Soccer Analysis](https://app.americansocceranalysis.com/) API. Starting lineups and substitution and red-card minutes come from ESPN's public match feed. ESPN players are fuzzy-matched to ASA players by name within each match and checked against minutes; anyone ESPN doesn't list falls back to an estimate from ASA's minutes. League regular season only. Minutes are regulation-equivalent (a full match counts as 90). The data file carries a `qa` block with match rates for each league and season.

A GitHub Action (`.github/workflows/refresh-data.yml`) rebuilds `public/usl-comp-data.json` every Tuesday and whenever the build script changes, and commits only when the numbers changed. Run it by hand from the Actions tab, or locally:

```
node scripts/build-data.mjs
```

## Files

- `public/index.html`: the whole calculator, one static page, with a first-visit "How to use it" popup.
- `public/faq.html`: how to use it, and answers to common player questions.
- `public/usl-comp-data.json`: every player-season, in a compact format.
- `scripts/build-data.mjs`: pulls from ASA and ESPN, matches the two, and writes the data file (Node 18+, about 10 minutes).

## Run it locally

```
python3 -m http.server 8000 -d public
```

Then open http://localhost:8000.

## Hosting

Cloudflare Workers (static assets), connected to this repo with Workers Builds. `wrangler.jsonc` points Cloudflare at the `public` folder. There is no build command, and the deploy command is the default `npx wrangler deploy`. Every push to `main` redeploys the site.
