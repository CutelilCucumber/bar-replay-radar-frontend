// Helpers for Micro Radar (per-unit plays). Kept out of the components so the
// formatting rules live in one place.
import { frameToTime, formatUnitName } from "./medals.js";
import { GAMEMODES } from "./globalVars.js";
import unitStats from "./unit-stats.json";

export const FPS = 30;

/**
 * Sortable metrics, in chip order. `key` is the backend sortBy value;
 * `defaultDir` is what a first click sorts by (\"sleeping\" defaults to least
 * idle first, since that's what you want on camera).
 */
export const SORTS = [
  { key: "damageDealt", label: "Damage", defaultDir: "desc", hint: "Total damage dealt over its life" },
  { key: "kills", label: "Kills", defaultDir: "desc", hint: "Enemy units destroyed" },
  { key: "killValue", label: "Kill value", defaultDir: "desc", hint: "Metal value of everything it killed" },
  { key: "experience", label: "XP", defaultDir: "desc", hint: "Veterancy experience at death / game end" },
  { key: "apm", label: "Unit APM", defaultDir: "desc", hint: "Orders the player gave THIS unit per minute alive" },
  { key: "idlePct", label: "Sleeping", defaultDir: "asc", hint: "Share of its life spent standing still (30s samples)" },
  { key: "aliveSeconds", label: "Lifespan", defaultDir: "desc", hint: "Time from rolling out to death (or game end)" },
  { key: "damagePerCost", label: "Dmg / cost", defaultDir: "desc", hint: "Damage dealt per metal it cost" },
  { key: "damageTaken", label: "Tanked", defaultDir: "desc", hint: "Damage absorbed" },
  { key: "distance", label: "Distance", defaultDir: "desc", hint: "Ground covered (from 30s position samples)" },
  { key: "matchScore", label: "Game score", defaultDir: "desc", hint: "The match's Replay Radar spectate score" },
  { key: "startTime", label: "Recent", defaultDir: "desc", hint: "When the match was played" },
];

export const DEFAULT_MICRO_FILTERS = {
  sortBy: "damageDealt",
  sortDir: "desc",
  onePerMatch: true,
  standardOnly: true,
  gamemode: undefined,
  averageOSMin: undefined,
  playerCountMin: undefined,
  playerCountMax: undefined,
  minAliveSeconds: undefined,
  builtBy: undefined,
  survived: undefined,
  hasCommands: undefined,
  player: undefined,
};

const FACTIONS = [
  { prefix: "arm", label: "Armada" },
  { prefix: "cor", label: "Cortex" },
  { prefix: "leg", label: "Legion" },
];

export function factionOf(defName = "") {
  return FACTIONS.find((f) => defName.startsWith(f.prefix))?.label ?? "Other";
}

export const FACTION_FILTERS = ["All", "Armada", "Cortex", "Legion", "Other"];

export function unitName(defName) {
  return defName ? formatUnitName(defName) : "—";
}

export function staticStats(defName) {
  return unitStats[defName] ?? null;
}

export function fmtTime(frame) {
  return frame == null ? "—" : frameToTime(frame);
}

export function fmtDuration(seconds) {
  if (seconds == null) return "—";
  const s = Math.round(seconds);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

export function fmtInt(v) {
  return v == null ? "—" : Math.round(v).toLocaleString();
}

export function fmtPct(v) {
  return v == null ? "—" : `${Math.round(v * 100)}%`;
}

export function fmtNum(v, digits = 1) {
  return v == null ? "—" : Number(v).toFixed(digits);
}

/** Total match length in frames — the timeline bar's full width. */
export function matchFrames(play) {
  const fromMatch = (play.match?.durationMin ?? 0) * 60 * FPS;
  return Math.max(fromMatch, play.deathFrame ?? 0, play.completedFrame + play.aliveSeconds * FPS, 1);
}

export function originLabel(play) {
  switch (play.builtBy) {
    case "factory":
      return play.builderDefName ? `from ${unitName(play.builderDefName)}` : "from a factory";
    case "constructor":
      return play.builderDefName
        ? `by ${unitName(play.builderDefName)}`
        : play.builderUnitId != null
          ? `by constructor #${play.builderUnitId}`
          : "by a constructor";
    case "spawn":
      return play.completedFrame === 0 ? "spawned at game start" : "spawned by script";
    default:
      return "origin unknown";
  }
}

export function gamemodeLabel(gamemode) {
  return GAMEMODES[gamemode] ?? "Unknown";
}

// Micro Radar launcher (tools/micro-radar-launcher): handles barradar:// links by
// downloading the replay, launching BAR, and jumping/locking the camera to the unit.
export const LAUNCHER_RELEASES_URL =
  "https://github.com/CutelilCucumber/bar-replay-radar-frontend/releases/latest";
export const LAUNCHER_DOWNLOADS = {
  windows: `${LAUNCHER_RELEASES_URL}/download/micro-radar-launcher.exe`,
  linux: `${LAUNCHER_RELEASES_URL}/download/micro-radar-launcher-linux-amd64`,
};
// The chase cam on its own, for people who install it by hand (ChaseCamGuide).
export const WIDGET_DOWNLOAD = `${LAUNCHER_RELEASES_URL}/download/micro_radar_jump.lua`;

// Browsers can't tell whether a custom-scheme handler is installed; an unhandled
// barradar:// link just produces an OS error ("no apps installed that can open
// this link"). So until the user confirms the launcher is set up on this browser's
// computer, "Watch in BAR" shows setup instructions instead of firing the link.
const LAUNCHER_READY_KEY = "microRadar.launcherReady";

export function isLauncherReady() {
  try {
    return localStorage.getItem(LAUNCHER_READY_KEY) === "1";
  } catch {
    return false;
  }
}

export function setLauncherReady(ready) {
  try {
    if (ready) localStorage.setItem(LAUNCHER_READY_KEY, "1");
    else localStorage.removeItem(LAUNCHER_READY_KEY);
  } catch {
    // storage unavailable (private mode): the dialog will just show again next time
  }
}

/** "windows" | "linux" | "mac" | "mobile" — for picking the right download. */
export function detectPlatform() {
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return "mobile";
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "mac";
  return "linux";
}

/** barradar://watch link for one play — opened by the locally installed launcher. */
export function barLaunchUrl(play) {
  const q = new URLSearchParams({
    match: play.matchId,
    unit: String(play.unitId),
    created: String(play.createdFrame),
    completed: String(play.completedFrame),
    label: `${unitName(play.defName)} #${play.unitId} (${play.playerName})`,
  });
  return `barradar://watch?${q}`;
}

/** Plain-text notes for the recording session — what to load and who to follow. */
export function shotNotes(play) {
  const m = play.match ?? {};
  const fate = play.deathFrame != null
    ? `killed at ${fmtTime(play.deathFrame)}${play.killedByDefName ? ` by ${unitName(play.killedByDefName)}` : ""}${play.killedByPlayer ? ` (${play.killedByPlayer})` : ""}`
    : "survived to the end";
  return [
    `Third Person BAR: ${unitName(play.defName)} (${play.defName}) #${play.unitId}`,
    `Match ${play.matchId} · ${m.map ?? "?"} · ${gamemodeLabel(m.gamemode)} ${m.playerCount ?? "?"}p · ${m.startTime ? new Date(m.startTime).toLocaleDateString() : ""}`,
    `Player: ${play.playerName} (Team ${play.allyTeam})`,
    `Built ${originLabel(play)}; on the field ${fmtTime(play.completedFrame)}, ${fate}`,
    `Stats: ${fmtInt(play.damageDealt)} dmg · ${play.kills} kills · ${fmtNum(play.experience, 2)} XP · ${play.apm == null ? "? " : fmtNum(play.apm)} APM · ${fmtPct(play.idlePct)} sleeping`,
    `Replay: https://www.beyondallreason.info/replays?gameId=${play.matchId}`,
  ].join("\n");
}
