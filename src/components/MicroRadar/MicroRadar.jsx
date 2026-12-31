import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Crosshair,
  Loader2,
  MonitorPlay,
  RotateCcw,
  Search,
} from "lucide-react";
import { getUnitSummary, listUnitPlays, listUnits, loadUnitCard } from "../../utils/api.js";
import { useLinkedCard, useScrollToCard } from "../../utils/hooks.js";
import {
  DEFAULT_MICRO_FILTERS,
  FACTION_FILTERS,
  LAUNCHER_RELEASES_URL,
  SORTS,
  setLauncherReady,
  factionOf,
  fmtDuration,
  fmtInt,
  fmtNum,
  fmtPct,
  staticStats,
  unitName,
} from "../../utils/microRadar.js";
import {
  GUIDE_PATH,
  microPath,
  openUnitCard,
  unitCardId,
  unitElementId,
} from "../../utils/routes.js";
import { ChaseCamGuide } from "./ChaseCamGuide.jsx";
import { LauncherDialog } from "./LauncherDialog.jsx";
import { PlayCard } from "./PlayCard.jsx";
import { UnitImage } from "./UnitImage.jsx";
import { MatchLoad } from "../ui/MatchLoad.jsx";
import "./MicroRadar.css";

const PAGE_SIZE = 25;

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
 *
 * The URL decides which unit type and which card are open (see routes.js); sort and
 * filters live in App so they survive a visit to another tab.
 */
export function MicroRadar({ route, filters, onFiltersChange, savedUnits }) {
  const navigate = useNavigate();
  const location = useLocation();
  const selected = route.defName ?? null;
  const openId = openUnitCard(route);
  const [unitList, setUnitList] = useState(null);
  const [indexStatus, setIndexStatus] = useState(null);
  const [unitListError, setUnitListError] = useState(null);
  const debouncedFilters = useDebounced(filters, 350);
  const [loadingMore, setLoadingMore] = useState(false);

  // Async results are stored tagged with the request they answer, and "loading"
  // is derived by comparing tags — no synchronous state resets inside effects,
  // and a slow stale response can never overwrite a newer one.
  const requestKey = selected ? JSON.stringify([selected, debouncedFilters]) : null;
  const [result, setResult] = useState({ key: null, plays: [], total: null, error: null });
  const [summaryResult, setSummaryResult] = useState({ key: null, data: null });

  const current = result.key === requestKey;
  const loading = Boolean(requestKey) && !current;
  const plays = current ? result.plays : [];
  const total = current ? result.total : null;
  const error = current ? result.error : null;
  const summary =
    summaryResult.key === `${selected}:${debouncedFilters.standardOnly}` ? summaryResult.data : null;

  // A link can point at a card that isn't on this page of results; show it on top.
  const openInList = plays.some((p) => unitCardId(p) === openId);
  const linked = useLinkedCard(openId && !loading && !openInList ? openId : null, loadUnitCard);
  useScrollToCard(openId && unitElementId(openId));
  const savedById = useMemo(
    () => new Map(savedUnits.map((u) => [unitCardId(u.play), u])),
    [savedUnits],
  );

  // barradar:// link waiting on the launcher setup dialog (null = closed)
  const [pendingLaunch, setPendingLaunch] = useState(null);

  // Remember where the guide was opened from, so closing it returns there.
  const openGuide = () => navigate(GUIDE_PATH, { state: { from: location.pathname } });

  // New filters mean a new list, so close the open card along with the old one.
  function setFilters(next) {
    onFiltersChange(next);
    if (openId) navigate(microPath(selected), { replace: true });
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

  if (route.guide) {
    return <ChaseCamGuide onClose={() => navigate(location.state?.from ?? microPath())} />;
  }

  const card = (play, rank) => {
    const id = unitCardId(play);
    return (
      <PlayCard
        key={id}
        play={play}
        rank={rank}
        sortKey={filters.sortBy}
        saved={savedById.get(id) ?? null}
        onNeedLauncher={setPendingLaunch}
        expanded={id === openId}
        onToggle={() => navigate(id === openId ? microPath(selected) : `/micro/${id}`)}
      />
    );
  };

  return (
    <div className="mr-grid">
      <UnitPicker
        units={unitList}
        error={unitListError}
        status={indexStatus}
        selected={selected}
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
            <button className="mr-action mr-action-primary" onClick={openGuide}>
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

            {linked.loading && <MatchLoad />}
            {linked.error && (
              <div className="no-matches">Couldn&apos;t open that unit: {linked.error}</div>
            )}
            {linked.data && <ol className="mr-play-list">{card(linked.data)}</ol>}

            {error && <div className="no-matches">{error}</div>}
            {loading ? (
              <MatchLoad />
            ) : plays.length === 0 && !error ? (
              <div className="no-matches">No indexed plays match these filters.</div>
            ) : (
              <ol className="mr-play-list">{plays.map((p, i) => card(p, i + 1))}</ol>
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

      <MicroFilters filters={filters} onChange={setFilters} onShowLauncherSetup={() => setPendingLaunch("")} onShowGuide={openGuide} />

      {pendingLaunch !== null && (
        <LauncherDialog launchUrl={pendingLaunch} onClose={() => setPendingLaunch(null)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unit picker
// ---------------------------------------------------------------------------

function UnitPicker({ units, error, status, selected }) {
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
            <Link
              to={microPath(u.defName)}
              className={`mr-unit-row${selected === u.defName ? " active" : ""}`}
              aria-current={selected === u.defName ? "page" : undefined}
            >
              <UnitImage defName={u.defName} className="mr-unit-thumb" />
              <span className="mr-unit-names">
                <span className="mr-unit-name">{unitName(u.defName)}</span>
                <span className="mr-unit-def">{u.defName}</span>
              </span>
              <span className="mr-unit-count" title="indexed plays">
                {u.plays.toLocaleString()}
              </span>
            </Link>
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
