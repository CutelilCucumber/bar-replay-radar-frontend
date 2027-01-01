import { parseUnitCardId } from "./routes.js";
import { sessionCacheSet, findCachedMatch, getSavedUnit } from "./storage.js";

// VITE_REPLAY_API_URL is an opt-in override for local backend testing (e.g.
// http://localhost:3000). Deliberately NOT VITE_API_BASE_URL — that one still
// points at the old Northflank host in some environments.
const API_BASE_URL =
  import.meta.env.VITE_REPLAY_API_URL || "https://replay.briansonderen.com";

const LIST_FILTER_KEYS = [
  "limit",
  "offset",
  "sortBy",
  "sortDir",
  "gamemode",
  "map",
  "playerCountMin",
  "playerCountMax",
  "averageOSMin",
  "averageOSMax",
  "scoreMin",
  "scoreMax",
  "durationMin",
  "durationMax",
  "startTimeAfter",
  "startTimeBefore",
];

/** Parses a fetch Response body as JSON, tolerating an empty/non-JSON body. */
async function safeJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Builds the querystring for GET /matches. `filters.milestones` is a flat
 * { [milestoneKey]: boolean } map — passed straight through as one boolean
 * param per key (matches the backend's ?stomp=true&comeback=false scheme),
 * so this doesn't need its own hardcoded list of milestone keys to stay in
 * sync with the backend's.
 */
function buildListParams(filters) {
  const params = new URLSearchParams();
  for (const key of LIST_FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  for (const [key, value] of Object.entries(filters.milestones ?? {})) {
    if (typeof value === "boolean") params.set(key, String(value));
  }
  return params;
}

/**
 * GET /matches — filtered/sorted/paginated match search. Always hits the
 * backend live (see matchStorage.js header comment for why this isn't cached
 * client-side). Returns the envelope as-is: { matches, total, limit, offset }.
 */
export async function listMatches(filters = {}) {
  const params = buildListParams(filters);
  const res = await fetch(`${API_BASE_URL}/matches?${params.toString()}`);
  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(body?.error ?? `Failed to list matches (${res.status})`);
  }
  return res.json();
}

/**
 * Raw POST /matches/:id/analyze call — no caching, always hits the backend.
 * Prefer `lookupMatch` below for normal use; this is exposed for a manual
 * "retry" action after a 202/processing response.
 *
 * Returns a discriminated-by-`status` object rather than throwing on the
 * "expected" non-2xx cases (202/404/422), since those are normal outcomes
 * the UI needs to render, not failures:
 *   { status: "ready", match }
 *   { status: "processing", message }
 *   { status: "notFound" }
 *   { status: "insufficientData", error }
 */
export async function requestAnalysis(matchID) {
  const res = await fetch(`${API_BASE_URL}/matches/${matchID}/analyze`, { method: "POST" });

  if (res.status === 200 || res.status === 201) {
    return { status: "ready", match: await res.json() };
  }
  if (res.status === 202) {
    const body = await safeJson(res);
    return {
      status: "processing",
      message: body?.message ?? "Still processing — try again shortly.",
    };
  }
  if (res.status === 404) {
    return { status: "notFound" };
  }
  if (res.status === 422) {
    const body = await safeJson(res);
    return {
      status: "insufficientData",
      error: body?.error ?? "Not enough data to analyze this match.",
    };
  }

  const body = await safeJson(res);
  throw new Error(body?.error ?? `Unexpected response analyzing match ${matchID} (${res.status})`);
}

// ---------------------------------------------------------------------------
// Micro Radar — per-unit plays
// ---------------------------------------------------------------------------

async function getJson(path, what) {
  const res = await fetch(`${API_BASE_URL}${path}`);
  if (!res.ok) {
    const body = await safeJson(res);
    const error = new Error(body?.error ?? body?.message ?? `Failed to load ${what} (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

/**
 * GET /units — { units: [{ defName, plays, bestDamage }], matchesIndexed, matchesPendingCommands }.
 * standardOnly (default true server-side) excludes modded/eco-boost/extra-units/PvE games.
 */
export function listUnits({ standardOnly = true } = {}) {
  return getJson(`/units?standardOnly=${standardOnly}`, "unit list");
}

/** GET /units/:defName/summary — aggregate stats across every indexed play of a unit type. */
export function getUnitSummary(defName, { standardOnly = true } = {}) {
  return getJson(
    `/units/${encodeURIComponent(defName)}/summary?standardOnly=${standardOnly}`,
    "unit summary",
  );
}

/**
 * GET /units/:defName/plays — individual units, each with its match headline.
 * Undefined/null/"" params are dropped so the backend applies its defaults.
 */
export function listUnitPlays(defName, params = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") qs.set(key, String(value));
  }
  return getJson(`/units/${encodeURIComponent(defName)}/plays?${qs}`, "unit plays");
}

/** GET /matches/:id — one stored match in the same shape GET /matches returns. */
export function getMatch(matchID) {
  return getJson(`/matches/${encodeURIComponent(matchID)}`, "match");
}

/**
 * One unit play by its card id (see routes.js), for opening a link to it. A saved copy
 * is used if there is one. The API has no single-play endpoint, so this narrows the
 * unit's plays down to the match's exact start time instead.
 */
export async function loadUnitCard(cardId, { fresh = false } = {}) {
  const saved = fresh ? null : getSavedUnit(cardId);
  if (saved) return saved.play;

  const { defName, matchId, unitId, lifeIndex } = parseUnitCardId(cardId);
  const { startTime } = await getMatch(matchId);
  const { plays } = await listUnitPlays(defName, {
    startTimeAfter: startTime,
    startTimeBefore: startTime,
    onePerMatch: false,
    standardOnly: false,
    limit: 100,
  });
  const play = plays.find(
    (p) => p.matchId === matchId && p.unitId === unitId && (p.lifeIndex ?? 0) === lifeIndex,
  );
  if (!play) throw new Error("This unit isn't in the index.");
  return play;
}

/**
 * One match by ID, for the Find tab and for links to a match card. Checks the saved +
 * session caches, then stored matches, and only then asks the backend to analyze it.
 * `retry` skips the caches (the retry button after a 202). Resolves to the same
 * { status, ... } shapes as requestAnalysis.
 */
export async function lookupMatch(matchID, { retry = false } = {}) {
  if (!retry) {
    const cached = findCachedMatch(matchID);
    if (cached) return { status: "ready", match: cached };
  }

  let match = await getStoredMatch(matchID);
  if (!match) {
    const result = await requestAnalysis(matchID);
    if (result.status !== "ready") return result;
    // The analyze response is the raw database row; the card needs the record shape.
    match = await getMatch(matchID);
  }
  sessionCacheSet(match);
  return { status: "ready", match };
}

async function getStoredMatch(matchID) {
  try {
    return await getMatch(matchID);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/**
 * Each player's OpenSkill rating going into a match: Map of teamID -> { os, uncertainty }.
 * Our API doesn't store these, so they come from BAR's own public replay API. teamID is
 * the key because it's the one id both sides share.
 */
export async function getPlayerRatings(matchID) {
  const res = await fetch(`https://api.bar-rts.com/replays/${encodeURIComponent(matchID)}`);
  if (!res.ok) throw new Error(`Failed to load player ratings (${res.status})`);
  const { AllyTeams = [] } = await res.json();
  const ratings = new Map();
  for (const player of AllyTeams.flatMap((ally) => ally.Players ?? [])) {
    const os = Number.parseFloat(String(player.skill ?? "").replace(/[^\d.-]/g, "")); // "[34.78]"
    if (Number.isFinite(os)) ratings.set(player.teamId, { os, uncertainty: player.skillUncertainty });
  }
  return ratings;
}
