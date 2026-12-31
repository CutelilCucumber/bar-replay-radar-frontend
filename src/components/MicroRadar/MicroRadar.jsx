import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Crosshair,
  ExternalLink,
  Loader2,
  MonitorPlay,
  RotateCcw,
  Search,
  Skull,
  X,
} from "lucide-react";
import { getMatch, getUnitSummary, listUnitPlays, listUnits } from "../../utils/api.js";
import { getMapImageUrl, getUnitImageUrl } from "../../utils/mapImages.js";
import {
  DEFAULT_MICRO_FILTERS,
  FACTION_FILTERS,
  LAUNCHER_DOWNLOADS,
  LAUNCHER_RELEASES_URL,
  SORTS,
  barLaunchUrl,
  detectPlatform,
  isLauncherReady,
  setLauncherReady,
  factionOf,
  fmtDuration,
  fmtInt,
  fmtNum,
  fmtPct,
  fmtTime,
  gamemodeLabel,
  matchFrames,
  originLabel,
  shotNotes,
  staticStats,
  unitName,
} from "../../utils/microRadar.js";
import { ChaseCamGuide } from "./ChaseCamGuide.jsx";
import { MatchCard } from "../MatchCard/MatchCard.jsx";
import { MatchLoad } from "../ui/MatchLoad.jsx";
import {
  deleteSavedMatch,
  isMatchSaved,
  saveMatch,
} from "../../utils/storage.js";
import "./MicroRadar.css";

const PAGE_SIZE = 25;

const FALLBACK_UNIT_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect fill='%23333' width='64' height='64'/%3E%3Ctext x='32' y='38' font-size='10' fill='%23666' text-anchor='middle' font-family='monospace'%3E?%3C/text%3E%3C/svg%3E";

function onUnitImageError(e) {
  if (e.currentTarget.dataset.fallback === "1") return;
  e.currentTarget.dataset.fallback = "1";
  e.currentTarget.src = FALLBACK_UNIT_IMAGE;
}

function UnitImage({ defName, className }) {
  return (
    <img
      src={getUnitImageUrl(defName)}
      alt={unitName(defName)}
      className={className}
      loading="lazy"
      onError={onUnitImageError}
    />
  );
}

function readUnitFromUrl() {
  return new URLSearchParams(window.location.search).get("unit");
}

function writeUnitToUrl(defName) {
  const url = new URL(window.location.href);
  if (defName) url.searchParams.set("unit", defName);
  else url.searchParams.delete("unit");
  window.history.replaceState(null, "", url);
}

function readGuideFromUrl() {
  return new URLSearchParams(window.location.search).has("guide");
}

function writeGuideToUrl(open) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("guide", "chase-cam");
  else url.searchParams.delete("guide");
  window.history.replaceState(null, "", url);
}

function useDebounced(value, ms) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/**
 * Micro Radar: pick a unit type, get the individual units of that type that
 * had the best games — ranked by damage, kills, XP, per-unit APM, sleeping
 * time, etc. — with when it was alive, who built it, and the match it was in.
 * Built for finding third-person recording material.
 */
export function MicroRadar() {
  const [unitList, setUnitList] = useState(null);
  const [indexStatus, setIndexStatus] = useState(null);
  const [unitListError, setUnitListError] = useState(null);
  const [selected, setSelected] = useState(readUnitFromUrl);
  const [filters, setFilters] = useState(DEFAULT_MICRO_FILTERS);
  const debouncedFilters = useDebounced(filters, 350);
  const [loadingMore, setLoadingMore] = useState(false);

  // Async results are stored tagged with the request they answer, and "loading"
  // is derived by comparing tags — no synchronous state resets inside effects,
  // and a slow stale response can never overwrite a newer one.
  const requestKey = selected ? JSON.stringify([selected, debouncedFilters]) : null;
  const [result, setResult] = useState({ key: null, plays: [], total: null, error: null });
  const [summaryResult, setSummaryResult] = useState({ key: null, data: null });
  const [expanded, setExpanded] = useState({ key: null, id: null });

  const current = result.key === requestKey;
  const loading = Boolean(requestKey) && !current;
  const plays = current ? result.plays : [];
  const total = current ? result.total : null;
  const error = current ? result.error : null;
  const summary =
    summaryResult.key === `${selected}:${debouncedFilters.standardOnly}` ? summaryResult.data : null;
  const expandedId = expanded.key === requestKey ? expanded.id : null;
  // barradar:// link waiting on the launcher setup dialog (null = closed)
  const [pendingLaunch, setPendingLaunch] = useState(null);
  const [guideOpen, setGuideOpen] = useState(readGuideFromUrl);

  function showGuide(open) {
    writeGuideToUrl(open);
    setGuideOpen(open);
  }

  const { standardOnly } = debouncedFilters;

  useEffect(() => {
    let cancelled = false;
    listUnits({ standardOnly })
      .then(({ units, ...status }) => {
        if (cancelled) return;
        setUnitList(units);
        setIndexStatus(status);
      })
      .catch((e) => !cancelled && setUnitListError(e.message));
    return () => {
      cancelled = true;
    };
  }, [standardOnly]);

  useEffect(() => {
    writeUnitToUrl(selected);
    if (!selected) return;
    let cancelled = false;
    const key = `${selected}:${standardOnly}`;
    getUnitSummary(selected, { standardOnly })
      .then((data) => !cancelled && setSummaryResult({ key, data }))
      .catch(() => !cancelled && setSummaryResult({ key, data: null }));
    return () => {
      cancelled = true;
    };
  }, [selected, standardOnly]);

  const queryParams = useCallback(
    (offset) => ({ ...debouncedFilters, limit: PAGE_SIZE, offset }),
    [debouncedFilters],
  );

  useEffect(() => {
    if (!requestKey) return;
    let cancelled = false;
    listUnitPlays(selected, queryParams(0))
      .then((res) => {
        if (!cancelled) setResult({ key: requestKey, plays: res.plays, total: res.total, error: null });
      })
      .catch((e) => {
        if (!cancelled) setResult({ key: requestKey, plays: [], total: null, error: e.message });
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, selected, queryParams]);

  async function loadMore() {
    const key = requestKey;
    setLoadingMore(true);
    try {
      const res = await listUnitPlays(selected, queryParams(plays.length));
      setResult((prev) =>
        prev.key === key ? { ...prev, plays: [...prev.plays, ...res.plays], total: res.total } : prev,
      );
    } catch (e) {
      setResult((prev) => (prev.key === key ? { ...prev, error: e.message } : prev));
    } finally {
      setLoadingMore(false);
    }
  }

  function chooseSort(key) {
    const def = SORTS.find((s) => s.key === key);
    setFilters((f) =>
      f.sortBy === key
        ? { ...f, sortDir: f.sortDir === "desc" ? "asc" : "desc" }
        : { ...f, sortBy: key, sortDir: def?.defaultDir ?? "desc" },
    );
  }

  const activeSort = SORTS.find((s) => s.key === filters.sortBy) ?? SORTS[0];

  if (guideOpen) return <ChaseCamGuide onClose={() => showGuide(false)} />;

  return (
    <div className="mr-grid">
      <UnitPicker
        units={unitList}
        error={unitListError}
        status={indexStatus}
        selected={selected}
        onSelect={setSelected}
      />

      <div className="mr-main">
        {!selected ? (
          <div className="mr-empty">
            <Crosshair size={28} />
            <h2>Micro Radar</h2>
            <p>
              Pick a unit to find the games where individual units of that type had
              their best moments: most damage, kills, XP, busiest micro, least
              sleeping. Each result tells you when the unit was on the field and who
              built it, so you can load the replay and follow it in third person.
            </p>
            <button className="mr-action mr-action-primary" onClick={() => showGuide(true)}>
              <MonitorPlay size={13} /> How to film in third person
            </button>
          </div>
        ) : (
          <>
            <UnitHeader defName={selected} summary={summary} />

            <div className="mr-sortbar" role="toolbar" aria-label="Sort unit plays">
              {SORTS.map((s) => {
                const active = s.key === filters.sortBy;
                const Arrow = filters.sortDir === "asc" ? ArrowUp : ArrowDown;
                return (
                  <button
                    key={s.key}
                    className={`mr-sort-chip${active ? " active" : ""}`}
                    title={`${s.hint}${active ? " — click again to flip direction" : ""}`}
                    onClick={() => chooseSort(s.key)}
                  >
                    {s.label}
                    {active && <Arrow size={12} />}
                  </button>
                );
              })}
            </div>

            <div className="mr-results-head">
              <h2>
                {unitName(selected)} · {activeSort.label}
              </h2>
              {total != null && !loading && (
                <span className="mr-results-count">
                  {total.toLocaleString()} {filters.onePerMatch ? "games" : "units"}
                </span>
              )}
            </div>

            {error && <div className="no-matches">{error}</div>}
            {loading ? (
              <MatchLoad />
            ) : plays.length === 0 && !error ? (
              <div className="no-matches">No indexed plays match these filters.</div>
            ) : (
              <ol className="mr-play-list">
                {plays.map((p, i) => (
                  <PlayCard
                    key={p.id}
                    play={p}
                    rank={i + 1}
                    sortKey={filters.sortBy}
                    onNeedLauncher={setPendingLaunch}
                    expanded={expandedId === p.id}
                    onToggle={() =>
                      setExpanded({ key: requestKey, id: expandedId === p.id ? null : p.id })
                    }
                  />
                ))}
              </ol>
            )}

            {!loading && total != null && plays.length < total && (
              <button className="scan-button mr-load-more" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? <Loader2 size={14} className="spin" /> : <ChevronDown size={14} />}
                {loadingMore ? "loading…" : `Load more (${(total - plays.length).toLocaleString()} left)`}
              </button>
            )}
          </>
        )}
      </div>

      <MicroFilters filters={filters} onChange={setFilters} onShowLauncherSetup={() => setPendingLaunch("")} onShowGuide={() => showGuide(true)} />

      {pendingLaunch !== null && (
        <LauncherDialog launchUrl={pendingLaunch} onClose={() => setPendingLaunch(null)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// "Watch in BAR" setup dialog
// ---------------------------------------------------------------------------

function LauncherDialog({ launchUrl, onClose }) {
  const platform = detectPlatform();
  const openRef = useRef(null);

  useEffect(() => {
    openRef.current?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function openInBar() {
    setLauncherReady(true);
    onClose();
    if (launchUrl) window.location.href = launchUrl;
  }

  const downloads = [
    { key: "windows", label: "Windows (.exe)", href: LAUNCHER_DOWNLOADS.windows },
    { key: "linux", label: "Linux", href: LAUNCHER_DOWNLOADS.linux },
  ].sort((a, b) => (b.key === platform) - (a.key === platform));

  return (
    <div className="mr-dialog-scrim" onClick={onClose}>
      <div
        className="mr-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mr-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="mr-dialog-close" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
        <h3 id="mr-dialog-title">
          <MonitorPlay size={16} /> Watch in BAR
        </h3>

        {platform === "mobile" ? (
          <p>
            This opens the replay in Beyond All Reason, so it only works on the computer
            you play BAR on. Open this page there.
          </p>
        ) : (
          <>
            <p>
              This opens the replay in Beyond All Reason <strong>on this computer</strong>,
              fast-forwarded to the unit with a chase cam following it. It needs BAR installed
              here, plus the Micro Radar launcher (one-time setup):
            </p>
            <ol className="mr-dialog-steps">
              <li>
                Download the launcher:
                <span className="mr-dialog-downloads">
                  {downloads.map((d, i) => (
                    <a
                      key={d.key}
                      href={d.href}
                      className={`mr-action${i === 0 && platform !== "mac" ? " mr-action-primary" : ""}`}
                    >
                      {d.label}
                    </a>
                  ))}
                </span>
              </li>
              <li>
                Run it once. On Windows just double-click it; if SmartScreen warns, choose{" "}
                <em>More info → Run anyway</em>. On Linux: <code>chmod +x</code> it, then run it
                with <code>install</code>.
              </li>
              <li>Come back here and press Open in BAR.</li>
            </ol>
            {platform === "mac" && (
              <p className="mr-dialog-note">There's no macOS build of the launcher yet.</p>
            )}
            <p className="mr-dialog-note">
              If your system says no app can open the link, the launcher isn't installed on
              this computer yet. Details and checksums are on the{" "}
              <a href={LAUNCHER_RELEASES_URL} target="_blank" rel="noreferrer">
                release page
              </a>
              .
            </p>
          </>
        )}

        <div className="mr-dialog-actions">
          <button className="filter-reset-button" onClick={onClose}>
            Cancel
          </button>
          {platform !== "mobile" && (
            <button ref={openRef} className="scan-button" onClick={openInBar}>
              <MonitorPlay size={14} />
              {launchUrl ? "Open in BAR" : "Launcher is installed"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unit picker
// ---------------------------------------------------------------------------

function UnitPicker({ units, error, status, selected, onSelect }) {
  const [query, setQuery] = useState("");
  const [faction, setFaction] = useState("All");

  const filtered = useMemo(() => {
    if (!units) return [];
    const q = query.trim().toLowerCase();
    return units.filter((u) => {
      if (faction !== "All" && factionOf(u.defName) !== faction) return false;
      if (!q) return true;
      return u.defName.toLowerCase().includes(q) || unitName(u.defName).toLowerCase().includes(q);
    });
  }, [units, query, faction]);

  return (
    <aside className="mr-picker">
      <div className="mr-picker-search">
        <Search size={14} />
        <input
          type="search"
          placeholder="Search units (Pawn, corgator…)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="field-filter"
          aria-label="Search units"
        />
      </div>
      <div className="mr-faction-tabs">
        {FACTION_FILTERS.map((f) => (
          <button
            key={f}
            className={`mr-faction-tab${faction === f ? " active" : ""}`}
            onClick={() => setFaction(f)}
          >
            {f}
          </button>
        ))}
      </div>

      {status && (
        <div className="mr-index-status">
          {status.matchesIndexed.toLocaleString()} games indexed
          {status.matchesPendingCommands > 0 &&
            ` · APM pending for ${status.matchesPendingCommands.toLocaleString()}`}
        </div>
      )}

      <ul className="mr-unit-list">
        {error && <li className="mr-unit-list-note">{error}</li>}
        {!units && !error && (
          <li className="mr-unit-list-note">
            <Loader2 size={14} className="spin" /> loading units…
          </li>
        )}
        {units && filtered.length === 0 && (
          <li className="mr-unit-list-note">
            {units.length === 0 ? "No unit plays indexed yet." : "No units match."}
          </li>
        )}
        {filtered.map((u) => (
          <li key={u.defName}>
            <button
              className={`mr-unit-row${selected === u.defName ? " active" : ""}`}
              onClick={() => onSelect(u.defName)}
            >
              <UnitImage defName={u.defName} className="mr-unit-thumb" />
              <span className="mr-unit-names">
                <span className="mr-unit-name">{unitName(u.defName)}</span>
                <span className="mr-unit-def">{u.defName}</span>
              </span>
              <span className="mr-unit-count" title="indexed plays">
                {u.plays.toLocaleString()}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Unit header: static stats + aggregates across indexed plays
// ---------------------------------------------------------------------------

function UnitHeader({ defName, summary }) {
  const stats = staticStats(defName);
  const topOrigin = summary?.builtBy?.[0];
  return (
    <section className="mr-unit-header">
      <UnitImage defName={defName} className="mr-unit-portrait" />
      <div className="mr-unit-header-body">
        <div className="mr-unit-title">
          <h2>{unitName(defName)}</h2>
          <span className="mr-unit-sub">
            {factionOf(defName)} · <code>{defName}</code>
            {topOrigin && ` · usually ${ORIGIN_SUMMARY[topOrigin.via]?.(topOrigin.name) ?? topOrigin.via}`}
          </span>
        </div>

        <div className="mr-stat-grid">
          <HeaderStat label="Cost" value={stats ? `${fmtInt(stats.cost)} m` : summary?.metalCost ? `${fmtInt(summary.metalCost)} m` : "—"} />
          <HeaderStat label="Health" value={stats ? fmtInt(stats.hp) : "—"} />
          <HeaderStat label="Weapon dmg" value={stats?.dam ? fmtInt(stats.dam) : "—"} />
          <HeaderStat label="Games indexed" value={summary ? fmtInt(summary.matches) : "…"} />
          <HeaderStat label="Best damage" value={summary ? fmtInt(summary.maxDamage) : "…"} />
          <HeaderStat label="Avg damage" value={summary ? fmtInt(summary.avgDamage) : "…"} />
          <HeaderStat label="Most kills" value={summary ? fmtInt(summary.maxKills) : "…"} />
          <HeaderStat label="Avg unit APM" value={summary ? fmtNum(summary.avgApm) : "…"} />
          <HeaderStat label="Avg sleeping" value={summary ? fmtPct(summary.avgIdlePct) : "…"} />
          <HeaderStat label="Avg lifespan" value={summary ? fmtDuration(summary.avgAliveSeconds) : "…"} />
          <HeaderStat label="Survives game" value={summary ? fmtPct(summary.survivalRate) : "…"} />
        </div>

        {summary && (summary.topVictims?.length > 0 || summary.topKillers?.length > 0) && (
          <div className="mr-matchups">
            {summary.topVictims?.length > 0 && (
              <MatchupRow label="Best kills" items={summary.topVictims} />
            )}
            {summary.topKillers?.length > 0 && (
              <MatchupRow label="Killed by" items={summary.topKillers} />
            )}
          </div>
        )}
        <p className="mr-footnote">
          Aggregates cover the indexed standout units of this type (the best few per
          game), not every one ever built.
        </p>
      </div>
    </section>
  );
}

const ORIGIN_SUMMARY = {
  factory: (name) => (name ? `from ${unitName(name)}` : "from a factory"),
  constructor: () => "built by constructors",
  spawn: () => "spawned",
  unknown: () => "of unknown origin",
};

function HeaderStat({ label, value }) {
  return (
    <div className="mr-header-stat">
      <span className="mr-header-stat-label">{label}</span>
      <span className="mr-header-stat-value">{value}</span>
    </div>
  );
}

function MatchupRow({ label, items }) {
  return (
    <div className="mr-matchup-row">
      <span className="mr-matchup-label">{label}</span>
      {items.map((it) => (
        <span key={it.name} className="mr-matchup-item" title={`${it.name} · ${it.count}×`}>
          <UnitImage defName={it.name} className="mr-matchup-thumb" />
          {unitName(it.name)}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One unit play
// ---------------------------------------------------------------------------

const PLAY_STATS = [
  { key: "damageDealt", label: "Damage", fmt: (p) => fmtInt(p.damageDealt) },
  { key: "kills", label: "Kills", fmt: (p) => `${p.kills}` },
  { key: "killValue", label: "Kill value", fmt: (p) => `${fmtInt(p.killValue)} m` },
  { key: "experience", label: "XP", fmt: (p) => fmtNum(p.experience, 2) },
  { key: "apm", label: "Unit APM", fmt: (p) => (p.apm == null ? "pending" : fmtNum(p.apm)) },
  {
    key: "idlePct",
    label: "Sleeping",
    fmt: (p) => (p.idlePct == null ? "—" : `${fmtPct(p.idlePct)} · ${fmtDuration(p.idleSeconds)}`),
  },
  { key: "aliveSeconds", label: "Lifespan", fmt: (p) => fmtDuration(p.aliveSeconds) },
  { key: "damagePerCost", label: "Dmg / cost", fmt: (p) => fmtNum(p.damagePerCost) },
  { key: "damageTaken", label: "Tanked", fmt: (p) => fmtInt(p.damageTaken) },
  { key: "distance", label: "Distance", fmt: (p) => (p.distance == null ? "—" : fmtInt(p.distance)) },
];

function PlayCard({ play, rank, sortKey, expanded, onToggle, onNeedLauncher }) {
  const m = play.match ?? {};
  const color = play.color ?? (play.allyTeam === "A" ? "var(--color-close)" : "var(--color-combat)");
  const [copied, setCopied] = useState(false);

  async function copyNotes(e) {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(shotNotes(play));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <li className={`mr-play${expanded ? " expanded" : ""}`}>
      <button className="mr-play-summary" onClick={onToggle} aria-expanded={expanded}>
        <div className="mr-play-media">
          <UnitImage defName={play.defName} className="mr-play-thumb" />
          <span className="mr-play-rank">#{rank}</span>
        </div>

        <div className="mr-play-body">
          <div className="mr-play-who">
            <span className="mr-play-player" style={{ color }}>
              {play.playerName}
            </span>
            <span className="mr-play-meta">
              Team {play.allyTeam} · {unitName(play.defName)} #{play.unitId}
              {play.isCommander && " · commander"}
            </span>
          </div>

          <Timeline play={play} />

          <div className="mr-play-stats">
            {PLAY_STATS.map((s) => (
              <span key={s.key} className={`mr-play-stat${s.key === sortKey ? " active" : ""}`}>
                <span className="mr-play-stat-label">{s.label}</span>
                <span className="mr-play-stat-value">{s.fmt(play)}</span>
              </span>
            ))}
          </div>

          <div className="mr-play-match">
            <span className="mr-play-map">{m.map ?? "unknown map"}</span>
            <span>
              {gamemodeLabel(m.gamemode)} · {m.playerCount}p · {fmtNum(m.averageOS, 1)} OS ·{" "}
              {m.durationMin}m · score {m.score}
            </span>
            <span>{m.startTime ? new Date(m.startTime).toLocaleString() : ""}</span>
          </div>
        </div>

        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>

      <div className="mr-play-actions">
        <a
          className="mr-action mr-action-primary"
          href={barLaunchUrl(play)}
          onClick={(e) => {
            if (!isLauncherReady()) {
              e.preventDefault();
              onNeedLauncher(barLaunchUrl(play));
            }
          }}
          title="Open this replay in Beyond All Reason, fast-forwarded to this unit with the camera locked on (needs the Micro Radar launcher)"
        >
          <MonitorPlay size={13} /> Watch in BAR
        </a>
        <button className="mr-action" onClick={copyNotes} title="Copy shot notes for recording">
          <ClipboardCopy size={13} /> {copied ? "Copied!" : "Copy shot notes"}
        </button>
        <a
          className="mr-action"
          href={`https://www.beyondallreason.info/replays?gameId=${play.matchId}`}
          target="_blank"
          rel="noreferrer"
        >
          Replay <ExternalLink size={12} />
        </a>
        <a className="mr-action" href={`https://gex.honu.pw/match/${play.matchId}`} target="_blank" rel="noreferrer">
          Gex <ExternalLink size={12} />
        </a>
      </div>

      {expanded && <PlayDetail play={play} />}
    </li>
  );
}

/** Match-long bar with the unit's time on the field highlighted. */
function Timeline({ play }) {
  const total = matchFrames(play);
  const start = play.completedFrame;
  const end = play.deathFrame ?? total;
  const left = (start / total) * 100;
  const width = Math.max(0.8, ((end - start) / total) * 100);
  const died = play.deathFrame != null;

  return (
    <div className="mr-timeline">
      <div className="mr-timeline-labels">
        <span>
          On field <strong>{fmtTime(start)}</strong> {originLabel(play)}
        </span>
        <span className={died ? "mr-died" : "mr-survived"}>
          {died ? (
            <>
              <Skull size={12} /> {fmtTime(play.deathFrame)}
              {play.killedByDefName && ` · ${unitName(play.killedByDefName)}`}
              {play.killedByPlayer && ` (${play.killedByPlayer})`}
            </>
          ) : (
            "survived to the end"
          )}
        </span>
      </div>
      <div className="mr-timeline-track" title={`${fmtTime(start)} → ${fmtTime(end)} of ${fmtTime(total)}`}>
        <div className="mr-timeline-fill" style={{ left: `${left}%`, width: `${width}%` }} />
      </div>
    </div>
  );
}

function PlayDetail({ play }) {
  const [match, setMatch] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState("details");
  const [saved, setSaved] = useState(() => isMatchSaved(play.matchId));

  useEffect(() => {
    let cancelled = false;
    getMatch(play.matchId)
      .then((m) => !cancelled && setMatch(m))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [play.matchId]);

  return (
    <div className="mr-play-detail">
      <div className="mr-detail-top">
        <PlayMiniMap play={play} />
        <dl className="mr-detail-facts">
          <dt>Unit ID</dt>
          <dd>#{play.unitId}</dd>
          <dt>Owner</dt>
          <dd>{play.playerName} (Team {play.allyTeam})</dd>
          <dt>Construction</dt>
          <dd>
            started {fmtTime(play.createdFrame)}, finished {fmtTime(play.completedFrame)}, {originLabel(play)}
          </dd>
          <dt>Orders</dt>
          <dd>{play.commands == null ? "pending (command data not fetched yet)" : `${play.commands} orders · ${fmtNum(play.apm)} per minute`}</dd>
          <dt>Best kill</dt>
          <dd>{play.topKillDefName ? unitName(play.topKillDefName) : "—"}</dd>
          <dt>Veterancy</dt>
          <dd>
            {fmtNum(play.experience, 3)} XP{play.rank ? ` · rank ${play.rank}` : ""}
          </dd>
        </dl>
      </div>

      {error && <div className="no-matches">{error}</div>}
      {!match && !error && <MatchLoad />}
      {match && (
        <MatchCard
          match={match}
          analysis={match.analysis}
          expanded
          onToggle={() => {}}
          isSaved={saved}
          onSave={() => {
            saveMatch(match);
            setSaved(true);
          }}
          onDelete={() => {
            deleteSavedMatch(match.id);
            setSaved(false);
          }}
          spoiled={false}
          activeTab={tab}
          onTabChange={setTab}
        />
      )}
    </div>
  );
}

/** Map with where the unit entered the field and where it died. */
function PlayMiniMap({ play }) {
  const [imgError, setImgError] = useState(false);
  const m = play.match ?? {};
  const w = m.mapWidth;
  const h = m.mapHeight;
  if (!w || !h) return null;

  const pos = (x, z) => ({ left: `${(x / w) * 100}%`, top: `${(z / h) * 100}%` });
  return (
    <figure className="mr-minimap">
      <div className="mr-minimap-frame" style={{ aspectRatio: `${w} / ${h}` }}>
        {!imgError ? (
          <img src={getMapImageUrl(m.mapName, m.map)} alt={`${m.map} map`} onError={() => setImgError(true)} />
        ) : (
          <div className="players-map-placeholder">
            <span>Map not found</span>
          </div>
        )}
        {play.builtX != null && (
          <span className="mr-marker mr-marker-built" style={pos(play.builtX, play.builtZ)} title={`Entered the field at ${fmtTime(play.completedFrame)}`} />
        )}
        {play.deathX != null && (
          <span className="mr-marker mr-marker-died" style={pos(play.deathX, play.deathZ)} title={`Died at ${fmtTime(play.deathFrame)}`}>
            <Skull size={11} />
          </span>
        )}
      </div>
      <figcaption>
        <span className="mr-legend mr-legend-built" /> built {play.deathX != null && (
          <>
            <span className="mr-legend mr-legend-died" /> died
          </>
        )}
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

function numOrUndef(raw) {
  return raw === "" ? undefined : Number(raw);
}

function boolSelectValue(v) {
  return v === undefined ? "" : String(v);
}

function boolFromSelect(raw) {
  return raw === "" ? undefined : raw === "true";
}

function MicroFilters({ filters, onChange, onShowLauncherSetup, onShowGuide }) {
  const set = (key, value) => onChange({ ...filters, [key]: value });
  return (
    <aside className="mr-filters">
      <div className="mr-filters-head">
        <span>Filters</span>
        <button className="filter-reset-button" onClick={() => onChange(DEFAULT_MICRO_FILTERS)}>
          <RotateCcw size={12} /> Reset
        </button>
      </div>

      <label className="mr-check">
        <input
          type="checkbox"
          checked={filters.onePerMatch}
          onChange={(e) => set("onePerMatch", e.target.checked)}
        />
        Best unit per game only
      </label>

      <label
        className="mr-check"
        title="Hide modded, eco-boosted, extra-units (boss commanders, scavenger units) and PvE games, whose buffed units dominate every ranking"
      >
        <input
          type="checkbox"
          checked={filters.standardOnly}
          onChange={(e) => set("standardOnly", e.target.checked)}
        />
        Standard games only
      </label>

      <label className="filter-field">
        Gamemode
        <select
          className="field-filter"
          value={filters.gamemode ?? ""}
          onChange={(e) => set("gamemode", numOrUndef(e.target.value))}
        >
          <option value="">Any</option>
          <option value={1}>Duel</option>
          <option value={2}>Small Team</option>
          <option value={3}>Large Team</option>
          <option value={4}>FFA</option>
          <option value={5}>Team FFA</option>
        </select>
      </label>

      <div className="filter-range-row">
        <label className="filter-field">
          Players min
          <input
            className="field-filter"
            type="number"
            min={1}
            value={filters.playerCountMin ?? ""}
            onChange={(e) => set("playerCountMin", numOrUndef(e.target.value))}
          />
        </label>
        <label className="filter-field">
          Players max
          <input
            className="field-filter"
            type="number"
            min={1}
            value={filters.playerCountMax ?? ""}
            onChange={(e) => set("playerCountMax", numOrUndef(e.target.value))}
          />
        </label>
      </div>

      <label className="filter-field">
        Avg OS min
        <input
          className="field-filter"
          type="number"
          value={filters.averageOSMin ?? ""}
          onChange={(e) => set("averageOSMin", numOrUndef(e.target.value))}
        />
      </label>

      <label className="filter-field">
        Min time on field (s)
        <input
          className="field-filter"
          type="number"
          min={0}
          step={30}
          value={filters.minAliveSeconds ?? ""}
          onChange={(e) => set("minAliveSeconds", numOrUndef(e.target.value))}
        />
      </label>

      <label className="filter-field">
        Built
        <select
          className="field-filter"
          value={filters.builtBy ?? ""}
          onChange={(e) => set("builtBy", e.target.value || undefined)}
        >
          <option value="">Any way</option>
          <option value="factory">From a factory</option>
          <option value="constructor">By a constructor</option>
          <option value="spawn">Spawned</option>
        </select>
      </label>

      <label className="filter-field">
        Fate
        <select
          className="field-filter"
          value={boolSelectValue(filters.survived)}
          onChange={(e) => set("survived", boolFromSelect(e.target.value))}
        >
          <option value="">Any</option>
          <option value="false">Died in action</option>
          <option value="true">Survived the game</option>
        </select>
      </label>

      <label className="mr-check">
        <input
          type="checkbox"
          checked={filters.hasCommands === true}
          onChange={(e) => set("hasCommands", e.target.checked ? true : undefined)}
        />
        Only units with APM data
      </label>

      <label className="filter-field">
        Player
        <input
          className="field-filter"
          type="text"
          placeholder="name contains…"
          value={filters.player ?? ""}
          onChange={(e) => set("player", e.target.value || undefined)}
        />
      </label>

      <section className="mr-launcher-help">
        <h4>
          <MonitorPlay size={13} /> Watch in BAR
        </h4>
        <p>
          One-time setup: download the{" "}
          <a href={LAUNCHER_RELEASES_URL} target="_blank" rel="noreferrer">
            Micro Radar launcher
          </a>{" "}
          and run it once. After that, <strong>Watch in BAR</strong> downloads the replay,
          opens it, fast-forwards to the unit and pauses with a third-person chase cam
          that turns toward whatever the unit is shooting or heading for.
          In game: <strong>Ctrl+F</strong> toggles the chase cam on the selected unit,
          the mouse wheel sets distance and Shift+wheel sets height.
        </p>
        <p className="mr-launcher-note">
          Fast-forwarding simulates the whole game up to that point, so late units in
          big games can take a few minutes to reach.
        </p>
        <button
          className="mr-link-button"
          onClick={() => {
            setLauncherReady(false);
            onShowLauncherSetup();
          }}
        >
          Show setup steps
        </button>
        {" · "}
        <button className="mr-link-button" onClick={onShowGuide}>
          Chase cam guide
        </button>
      </section>
    </aside>
  );
}
