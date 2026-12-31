# BAR Replay Radar

Live site can be found here: [https://gex-game-finder.vercel.app/](https://bar-replay-radar.vercel.app/)

Scans recent Beyond All Reason matches and scores them on how worth watching they are with milestones like comebacks, big fights, close finishes, etc — using data pulled live from [gex](https://github.com/Varunda/gex)'s public API.

## What it does

1. Pulls recent ranked matches from `gex.honu.pw`.
2. For each match, fetches per-frame team stats and analyzes the course of the game.
3. Scores each match 0–100 and tags it with various milestones found in /`src/utils/milestones.js`, each with different weights
4. Filters by milestones and sorts them by user choice.
5. the user has the option to spoil milestones and winners globally or per match.
6. **MICRO** mode (Micro Radar): pick a unit and get the individual units of that type with the best games — sortable by damage, kills, XP, per-unit APM, sleeping time, lifespan and more — with when each was on the field, who built it, where it was built/died and the full match. Made for finding third-person recording material.

7. Save matches and unit cards to the **SAVED** tab, and mark units as casted. Saves live in the browser's localStorage.

Every tab and open card has its own address (`/scan`, `/saved/units`, `/micro/armpw`, `/scan/<matchId>`, ...), listed in `src/utils/routes.js`. `vercel.json` sends them all to `index.html`.

For local backend testing set `VITE_REPLAY_API_URL=http://localhost:3000` (defaults to the production API).


## Known limits

- Only scores clean 2-side matches (1v1s, team vs. team). FFA/3+ team games show up with a warning — the frame data doesn't map cleanly to "who's ahead" with more than two sides yet.
- Eco is approximated from cumulative metal production and energy/60 (free converters!)
- Matches need to be fully parsed by gex (`processingParsed=true`) before scoring works — very fresh uploads may not qualify yet.

## Usage

Clone the repo
npm install
npm run dev

## WIP

-tweak milestone threshholds and weights by watching real games
