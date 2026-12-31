// ---------------------------------------------------------------------------
// Per-record storage for match data.
//
// Previously everything lived under one giant JSON blob per storage type
// ("saved-matches" in localStorage, "processed-matches" in sessionStorage),
// so touching a single match meant parsing/serializing the entire collection.
// Here each match gets its own key (`saved:{id}` / `processed:{id}`), with a
// small index key holding just the list of IDs for enumeration — reads/writes
// now only ever touch the one record actually being changed.
//
// localStorage = user's manually-saved matches (small, curated, persistent),
// plus a client-only "liked" stub until the backend supports it.
// sessionStorage = single-match analyze() result cache, to avoid re-triggering
// backend/gex work for a match already looked up this session. List queries
// (GET /matches) are NOT cached here — that route is fast/DB-backed now, so
// caching it client-side would just reintroduce staleness risk for little gain.
// ---------------------------------------------------------------------------

import { unitCardId } from "./routes.js";

const SAVED_PREFIX = "saved:";
const SAVED_INDEX_KEY = "saved:index";

const SAVED_UNIT_PREFIX = "savedUnit:";
const SAVED_UNIT_INDEX_KEY = "savedUnit:index";

const PROCESSED_PREFIX = "processed:";
const PROCESSED_INDEX_KEY = "processed:index";

// Caps how many single-match lookups session storage will hold at once.
// Oldest entries (by insertion order in the index) are evicted first.
const MAX_PROCESSED_MATCHES = 500;

// --- generic per-key helpers, parameterized by which Storage to use --------

function readIndex(storage, indexKey) {
  try {
    const raw = storage.getItem(indexKey);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    console.error(`storage: failed to read index ${indexKey}`, e);
    return [];
  }
}

function writeIndex(storage, indexKey, ids) {
  storage.setItem(indexKey, JSON.stringify(ids));
}

function readRecord(storage, prefix, id) {
  try {
    const raw = storage.getItem(prefix + id);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error(`storage: failed to read ${prefix}${id}`, e);
    return null;
  }
}

function writeRecord(storage, prefix, id, value) {
  storage.setItem(prefix + id, JSON.stringify(value));
}

function deleteRecord(storage, prefix, indexKey, id) {
  storage.removeItem(prefix + id);
  const ids = readIndex(storage, indexKey);
  const next = ids.filter((existingId) => existingId !== id);
  if (next.length !== ids.length) writeIndex(storage, indexKey, next);
}

function upsertIndex(storage, indexKey, id) {
  const ids = readIndex(storage, indexKey);
  if (!ids.includes(id)) {
    ids.push(id);
    writeIndex(storage, indexKey, ids);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Change notifications: saving happens from several places (match cards, unit
// cards, the match inside a unit card), and the Saved tab has to follow.
// ---------------------------------------------------------------------------

const savedListeners = new Set();

function notifySaved() {
  for (const listener of savedListeners) listener();
}

/** Calls `listener` after any save/delete, here or in another browser tab. Returns unsubscribe. */
export function onSavedChange(listener) {
  const onStorage = (e) => (e.key === null || e.key.startsWith("saved")) && listener();
  savedListeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    savedListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

// ---------------------------------------------------------------------------
// Saved matches (localStorage) — manually saved by the user.
// ---------------------------------------------------------------------------

/** All saved matches, as an array (same shape the old "saved-matches" blob returned). */
export function getSavedMatches() {
  return readIndex(localStorage, SAVED_INDEX_KEY)
    .map((id) => readRecord(localStorage, SAVED_PREFIX, id))
    .filter(Boolean);
}

/** A single saved match by ID, or null. O(1) — doesn't touch the rest of the collection. */
export function getSavedMatch(matchID) {
  return readRecord(localStorage, SAVED_PREFIX, matchID);
}

/**
 * True if a match is already saved. O(1) index lookup — doesn't parse any
 * match records, unlike the old `inCache` which deserialized the whole blob.
 */
export function isMatchSaved(matchID) {
  return readIndex(localStorage, SAVED_INDEX_KEY).includes(matchID);
}

/**
 * Saves a match. Throws (e.g. on quota exceeded) so callers can catch it the
 * same way the old inline try/catch around localStorage.setItem did.
 */
export function saveMatch(match) {
  writeRecord(localStorage, SAVED_PREFIX, match.id, match);
  upsertIndex(localStorage, SAVED_INDEX_KEY, match.id);
  notifySaved();
}

/** Removes a saved match. No-op if it wasn't saved. */
export function deleteSavedMatch(matchID) {
  deleteRecord(localStorage, SAVED_PREFIX, SAVED_INDEX_KEY, matchID);
  notifySaved();
}

/** Clears all saved matches. */
export function clearSavedMatches() {
  for (const id of readIndex(localStorage, SAVED_INDEX_KEY)) {
    localStorage.removeItem(SAVED_PREFIX + id);
  }
  localStorage.removeItem(SAVED_INDEX_KEY);
  notifySaved();
}

// ---------------------------------------------------------------------------
// Saved units (localStorage): Micro Radar cards worth filming.
// Record: { play, savedAt, casted }, keyed by unitCardId(play).
// ---------------------------------------------------------------------------

/** All saved units, newest first. */
export function getSavedUnits() {
  return readIndex(localStorage, SAVED_UNIT_INDEX_KEY)
    .map((id) => getSavedUnit(id))
    .filter(Boolean)
    .reverse();
}

export function getSavedUnit(cardId) {
  return readRecord(localStorage, SAVED_UNIT_PREFIX, cardId);
}

/** Saves a unit card. Throws on quota exceeded, like saveMatch. */
export function saveUnit(play) {
  const id = unitCardId(play);
  writeRecord(localStorage, SAVED_UNIT_PREFIX, id, {
    play,
    savedAt: new Date().toISOString(),
    casted: false,
  });
  upsertIndex(localStorage, SAVED_UNIT_INDEX_KEY, id);
  notifySaved();
}

/** Changes a saved unit's `casted` mark or refreshes its `play`. No-op if it isn't saved. */
export function updateSavedUnit(cardId, changes) {
  const record = getSavedUnit(cardId);
  if (!record) return;
  writeRecord(localStorage, SAVED_UNIT_PREFIX, cardId, { ...record, ...changes });
  notifySaved();
}

export function deleteSavedUnit(cardId) {
  deleteRecord(localStorage, SAVED_UNIT_PREFIX, SAVED_UNIT_INDEX_KEY, cardId);
  notifySaved();
}

// ---------------------------------------------------------------------------
// Single-match analyze() result cache (sessionStorage) — avoids re-triggering
// a POST /matches/:id/analyze (which may do real work on a cold lookup) for
// a match already fetched this session.
// ---------------------------------------------------------------------------

/** All cached processed matches, as an array. */
export function getProcessedMatches() {
  return readIndex(sessionStorage, PROCESSED_INDEX_KEY)
    .map((id) => readRecord(sessionStorage, PROCESSED_PREFIX, id))
    .filter(Boolean);
}

/** A single processed match by ID, or null. O(1). */
export function getProcessedMatch(matchID) {
  return readRecord(sessionStorage, PROCESSED_PREFIX, matchID);
}

/**
 * Caches one processed match (overwrites if already present). Evicts the
 * oldest cached match first if this would exceed MAX_PROCESSED_MATCHES, so
 * session storage can't grow unbounded across a long scanning session.
 */
export function sessionCacheSet(match) {
  try {
    writeRecord(sessionStorage, PROCESSED_PREFIX, match.id, match);
    const ids = upsertIndex(sessionStorage, PROCESSED_INDEX_KEY, match.id);

    if (ids.length > MAX_PROCESSED_MATCHES) {
      const overflow = ids.length - MAX_PROCESSED_MATCHES;
      const evicted = ids.slice(0, overflow);
      const kept = ids.slice(overflow);
      for (const id of evicted) sessionStorage.removeItem(PROCESSED_PREFIX + id);
      writeIndex(sessionStorage, PROCESSED_INDEX_KEY, kept);
    }
  } catch (e) {
    console.error("Session storage error:", e);
  }
}

/** Clears the entire processed-match cache. */
export function clearProcessedCache() {
  for (const id of readIndex(sessionStorage, PROCESSED_INDEX_KEY)) {
    sessionStorage.removeItem(PROCESSED_PREFIX + id);
  }
  sessionStorage.removeItem(PROCESSED_INDEX_KEY);
}

// ---------------------------------------------------------------------------
// Combined saved + processed lookups.
// ---------------------------------------------------------------------------

/**
 * Combined array of saved (local) + processed (session) matches, saved first.
 *
 * Likely dead weight now: this existed to power the old "scan mode" list view
 * built entirely from client-side caches. With list browsing now going
 * straight to GET /matches, the only remaining use is something like a
 * "recently viewed, whether saved or not" widget — keep if you want that,
 * otherwise safe to delete along with the old scan-mode UI.
 */
export function bothCacheGet() {
  try {
    return [...getSavedMatches(), ...getProcessedMatches()];
  } catch (e) {
    console.error("Storage error:", e);
    return [];
  }
}

/**
 * Point lookup across BOTH caches without materializing the combined array —
 * use this instead of `bothCacheGet().find(m => m.id === id)`, which
 * deserializes every record just to check one ID.
 */
export function findCachedMatch(matchID) {
  return getSavedMatch(matchID) ?? getProcessedMatch(matchID);
}