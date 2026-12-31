import { matchPath } from "react-router";

// ---------------------------------------------------------------------------
// Every address the site answers to, and the builders for linking to them.
//
//   /scan  /find  /saved              the match tabs
//   /<tab>/<matchId>                  that tab with a match card open
//   /saved/units[/<unit card>]        saved units, optionally with a card open
//   /micro[/<defName>]                Micro Radar, optionally for one unit type
//   /micro/<unit card>                ...with a unit card open
//   /guide/chase-cam
//
// <unit card> = <defName>/<matchId>/<unitId>. It's built from the replay's own
// ids because the API's play ids change whenever a match is re-indexed.
// ---------------------------------------------------------------------------

export const GUIDE_PATH = "/guide/chase-cam";
export const SAVED_UNITS_PATH = "/saved/units";
export const TABS = ["saved", "scan", "find", "micro"];

const UNIT_CARD = ":defName/:matchId/:unitRef";

// First match wins, so /saved/units has to come before /saved/:matchId.
const ROUTES = [
  ["/scan", { mode: "scan" }],
  ["/scan/:matchId", { mode: "scan" }],
  ["/find", { mode: "find" }],
  ["/find/:matchId", { mode: "find" }],
  ["/saved", { mode: "saved" }],
  [SAVED_UNITS_PATH, { mode: "saved", units: true }],
  [`${SAVED_UNITS_PATH}/${UNIT_CARD}`, { mode: "saved", units: true }],
  ["/saved/:matchId", { mode: "saved" }],
  ["/micro", { mode: "micro" }],
  ["/micro/:defName", { mode: "micro" }],
  [`/micro/${UNIT_CARD}`, { mode: "micro" }],
  [GUIDE_PATH, { mode: "micro", guide: true }],
];

/** Path -> { mode, units?, guide?, defName?, matchId?, unitRef? }, or null if it isn't ours. */
export function parseRoute(pathname) {
  for (const [pattern, route] of ROUTES) {
    const match = matchPath(pattern, pathname);
    if (match) return { ...route, ...match.params };
  }
  return null;
}

/** Where to send "/", links from before the site had paths (?unit=, ?guide=), and typos. */
export function fallbackPath(search) {
  const params = new URLSearchParams(search);
  if (params.has("guide")) return GUIDE_PATH;
  if (params.get("unit")) return microPath(params.get("unit"));
  return "/scan";
}

export function matchCardPath(mode, matchId) {
  return `/${mode}/${encodeURIComponent(matchId)}`;
}

export function microPath(defName) {
  return defName ? `/micro/${encodeURIComponent(defName)}` : "/micro";
}

/** "20355", or "20355-1" for a later unit that reused the same id in that match. */
function unitRefOf(play) {
  return play.lifeIndex ? `${play.unitId}-${play.lifeIndex}` : `${play.unitId}`;
}

/** `<defName>/<matchId>/<unitId>`: identifies one unit's play across the whole site. */
export function unitCardId(play) {
  return `${play.defName}/${play.matchId}/${unitRefOf(play)}`;
}

/** The unit card a route has open, in unitCardId's form, or null. */
export function openUnitCard(route) {
  return route.unitRef ? `${route.defName}/${route.matchId}/${route.unitRef}` : null;
}

export function parseUnitCardId(id) {
  const [defName, matchId, unitRef] = id.split("/");
  const [unitId, lifeIndex = 0] = unitRef.split("-").map(Number);
  return { defName, matchId, unitId, lifeIndex };
}

export const matchElementId = (matchId) => `match-${matchId}`;
export const unitElementId = (cardId) => `unit-${cardId}`;
