import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Loader2, RefreshCw, Search, ChevronLeft, SlidersHorizontal } from "lucide-react";
import { MatchCard } from "./components/MatchCard/MatchCard.jsx";
import { MatchLoad } from "./components/ui/MatchLoad.jsx";
import { InfoSidebar } from "./components/InfoSideBar/InfoSideBar.jsx";
import { MicroRadar } from "./components/MicroRadar/MicroRadar.jsx";
import { SavedUnits } from "./components/MicroRadar/SavedUnits.jsx";
import {
  MatchFilterSidebar,
  DEFAULT_FILTERS,
} from "./components/Filter/Filter.jsx";
import { listMatches, lookupMatch } from "./utils/api.js";
import { COLORS } from "./utils/globalVars.js";
import { useLinkedCard, useSavedList, useScrollToCard } from "./utils/hooks.js";
import { preloadImages, extractImageUrls, getAwardImageUrls } from "./utils/mapImages.js";
import { DEFAULT_MICRO_FILTERS, unitName } from "./utils/microRadar.js";
import {
  SAVED_UNITS_PATH,
  TABS,
  fallbackPath,
  matchCardPath,
  matchElementId,
  microPath,
  parseRoute,
} from "./utils/routes.js";
import "./App.css";
import {
  deleteSavedMatch,
  getSavedMatches,
  getSavedUnits,
  isMatchSaved,
  saveMatch,
} from "./utils/storage.js";

export default function App() {
  const { pathname, search } = useLocation();
  const route = parseRoute(pathname);
  if (!route) return <Navigate to={fallbackPath(search)} replace />;
  return <ReplayRadar route={route} />;
}

function ReplayRadar({ route }) {
  const navigate = useNavigate();
  const { mode } = route; // "saved" | "scan" | "find" | "micro"
  const showMatches = mode !== "micro" && !route.units;
  const openMatchId = showMatches ? (route.matchId ?? null) : null;

  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [microFilters, setMicroFilters] = useState(DEFAULT_MICRO_FILTERS);
  const [fetchedMatches, setFetchedMatches] = useState([]);
  const [resultTotal, setResultTotal] = useState(null);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [collapsedFind, setCollapsedFind] = useState(null); // Find keeps its result when collapsed
  const [spoiled, setSpoiled] = useState(false);
  const [activeTab, setActiveTab] = useState(
    () => localStorage.getItem("matchDetailTab") || "details",
  );
  const savedMatches = useSavedList(getSavedMatches);
  const savedUnits = useSavedList(getSavedUnits);

  const loading = mode === "scan" && scanning;
  const error = saveError ?? (mode === "scan" ? scanError : null);

  const handleTabChange = useCallback((tab) => {
    setActiveTab(tab);
    localStorage.setItem("matchDetailTab", tab);
  }, []);

  // Returning to a tab reopens what it was showing, minus any open card.
  const lastPaths = useRef({});
  useEffect(() => {
    if (route.guide) return;
    let path = `/${mode}`;
    if (mode === "micro") path = microPath(route.defName);
    else if (route.units) path = SAVED_UNITS_PATH;
    else if (mode === "find" && route.matchId) path = matchCardPath(mode, route.matchId);
    lastPaths.current[mode] = path;
  }, [mode, route.guide, route.units, route.defName, route.matchId]);

  // Preload award images once at app startup (static assets, same for all matches)
  useEffect(() => {
    preloadImages(getAwardImageUrls());
  }, []);

  const filtered = useMemo(() => {
    const matches = { saved: savedMatches, scan: fetchedMatches }[mode] ?? [];
    let list = matches.filter((m) => {
      if (filters.scoreMin != null && m.score < filters.scoreMin) return false;
      if (filters.scoreMax != null && m.score > filters.scoreMax) return false;

      // Milestone requirements only need re-checking locally in "saved" mode.
      // In "scan" mode, fetchedMatches already came back pre-filtered by the
      // backend query, so re-applying the same filter here would be redundant.
      if (mode === "saved") {
        for (const [key, required] of Object.entries(filters.milestones ?? {})) {
          if (Boolean(m[key]) !== required) return false;
        }
      }
      return true;
    });

    list = list.slice().sort((a, b) => {
      const dir = filters.sortDir === "asc" ? 1 : -1;
      if (filters.sortBy === "score") return (a.score - b.score) * dir;
      if (filters.sortBy === "startTime") {
        return (new Date(a.startTime) - new Date(b.startTime)) * dir;
      }
      if (filters.sortBy === "durationMinutes")
        return (a.durationMin - b.durationMin) * dir;
      return 0;
    });

    return list;
  }, [savedMatches, fetchedMatches, filters, mode]);

  // The open match, when it isn't in the list below: always on Find, elsewhere only
  // when a link points at a match this scan (or this browser's saves) doesn't have.
  const openInList = filtered.some((m) => m.id === openMatchId);
  const linked = useLinkedCard(
    openMatchId && !loading && !openInList ? openMatchId : null,
    lookupMatch,
  );
  const linkedMatch = linked.data?.status === "ready" ? linked.data.match : null;
  const requestScroll = useScrollToCard(openMatchId && matchElementId(openMatchId));

  const openMatch = filtered.find((m) => m.id === openMatchId) ?? linkedMatch;
  useEffect(() => {
    document.title = pageTitle(route, openMatch);
  }, [route, openMatch]);

  const runLiveSearch = useCallback(async () => {
    setScanning(true);
    setScanError(null);
    try {
      const { matches: results, total } = await listMatches(filters);
      if (results.length === 0) {
        setScanError("Connected, but no matches were found with this criteria.");
      }
      // Preload images before showing results
      await preloadImages(extractImageUrls(results));
      setFetchedMatches(results);
      setResultTotal(total);
    } catch (e) {
      setScanError(`${e.message}`);
    } finally {
      setScanning(false);
    }
  }, [filters]);

  // First scan on page load; after that only the Search button scans again.
  const firstScan = useRef(runLiveSearch);
  useEffect(() => {
    firstScan.current();
  }, []);

  function handleSearch() {
    navigate("/scan");
    runLiveSearch();
  }

  const handleSave = (match) => {
    try {
      saveMatch(match);
      setSaveError(null);
    } catch (e) {
      setSaveError(e.message ?? String(e));
    }
  };

  const handleDelete = (matchID) => {
    deleteSavedMatch(matchID);
    // Otherwise the open card would come straight back as a linked match.
    if (mode === "saved" && matchID === openMatchId) navigate("/saved", { replace: true });
  };

  const handleSelectMatch = (matchId, tab) => {
    if (!matchId) return;
    if (tab) setActiveTab(tab);
    requestScroll(matchElementId(matchId));
    navigate(matchCardPath(mode, matchId));
  };

  const toggleMatch = (id) => {
    if (mode === "find") setCollapsedFind(collapsedFind === id ? null : id);
    else navigate(openMatchId === id ? `/${mode}` : matchCardPath(mode, id));
  };

  const matchCard = (m) => (
    <div id={matchElementId(m.id)} className="match-anchor" key={m.id}>
      <MatchCard
        match={m}
        analysis={m.analysis}
        expanded={openMatchId === m.id && !(mode === "find" && collapsedFind === m.id)}
        onToggle={() => toggleMatch(m.id)}
        isSaved={isMatchSaved(m.id)}
        onSave={() => handleSave(m)}
        onDelete={() => handleDelete(m.id)}
        spoiled={spoiled}
        activeTab={activeTab}
        onTabChange={handleTabChange}
      />
    </div>
  );

  const modeSwitch = <ModeSwitch value={mode} lastPaths={lastPaths} />;
  const savedSwitch = mode === "saved" && (
    <SavedSwitch units={Boolean(route.units)} matchCount={savedMatches.length} unitCount={savedUnits.length} />
  );

  return (
    <div className="page-container">
      <main className="page">
        {/* header */}
        <header className="header-container">
          <img src="/radarIcon.png" alt="radar bot" style={{ height: 100 }} />
          <div>
            <div className="page-title-container">
              <h1>Replay Radar</h1>
            </div>
            <p className="sub-header">
              Scores Beyond All Reason replays based on how good they are to
              watch · built on <a href="https://gex.honu.pw/">gex</a>
            </p>
          </div>
        </header>

        <div className="mobile-control-bar">
          {showMatches && (
            <button className="info-sidebar-toggle" onClick={() => setInfoOpen(true)}>
              <ChevronLeft size={14} />
              Overview
            </button>
          )}
          {modeSwitch}
          {showMatches && (
            <button className="filter-sidebar-toggle" onClick={() => setFilterOpen(true)}>
              <SlidersHorizontal size={14} />
              Filters
            </button>
          )}
        </div>

        {mode === "micro" ? (
          <>
            <div className="micro-mode-switch">
              {modeSwitch}
            </div>
            <MicroRadar
              route={route}
              filters={microFilters}
              onFiltersChange={setMicroFilters}
              savedUnits={savedUnits}
            />
          </>
        ) : route.units ? (
          <>
            <div className="micro-mode-switch">{modeSwitch}</div>
            <div className="saved-units-page">
              {savedSwitch}
              <SavedUnits route={route} savedUnits={savedUnits} />
            </div>
          </>
        ) : (
        <div className="layout-grid">
          <InfoSidebar
            matches={mode === "find" && linkedMatch ? [linkedMatch] : filtered}
            onSelectMatch={handleSelectMatch}
            open={infoOpen}
            onOpenChange={setInfoOpen}
          />

          <div className="main-column">
            {modeSwitch}
            {savedSwitch}

            {mode === "find" && (
              <FindForm
                key={openMatchId ?? ""}
                matchId={openMatchId ?? ""}
                loading={linked.loading}
                onFind={(id) =>
                  id === openMatchId ? linked.retry() : navigate(matchCardPath("find", id))
                }
              />
            )}

            <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {error && <div className="no-matches">{error}</div>}

              {openMatchId && (
                <LookupStatus matchId={openMatchId} lookup={linked} />
              )}
              {linkedMatch && matchCard(linkedMatch)}

              {filtered.length > 0 && <h2>{listTitle(filters.sortBy, filters.sortDir)}</h2>}

              {mode === "find" && !openMatchId && (
                <div className="no-matches">Enter a match ID above and click Look up.</div>
              )}
              {mode !== "find" && filtered.length === 0 && !openMatchId && !loading && !error && (
                <div className="no-matches">
                  {mode === "saved" && savedMatches.length === 0
                    ? "No saved matches yet. Use the save icon on a match card to keep it here."
                    : "No matches to display — scan for matches or loosen filter settings"}
                </div>
              )}

              {loading ? <MatchLoad /> : filtered.map(matchCard)}
            </section>
          </div>

          <aside className="filter-sidebar-slot">
            <MatchFilterSidebar
              filters={filters}
              onFiltersChange={setFilters}
              onSearch={handleSearch}
              loading={scanning}
              resultTotal={resultTotal}
              spoiled={spoiled}
              onSpoiledChange={setSpoiled}
              open={filterOpen}
              onOpenChange={setFilterOpen}
            />
          </aside>
        </div>
        )}

        <footer className="scoring-tooltip">
          a tool by{" "}
          <a href="https://github.com/CutelilCucumber">Gldneye</a>
        </footer>
      </main>
    </div>
  );
}

function ModeSwitch({ value, lastPaths }) {
  const navigate = useNavigate();
  return (
    <nav className="mode-switch" aria-label="Tabs">
      {TABS.map((tab) => (
        <Link
          key={tab}
          to={`/${tab}`}
          onClick={(e) => {
            // Leave ctrl/middle-click (open in a new tab) to the browser. Clicking the
            // tab you're already on goes to its start.
            const last = lastPaths.current[tab];
            if (tab === value || !last || e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            navigate(last);
          }}
          className="mode-switch-button"
          aria-current={value === tab ? "page" : undefined}
          style={{
            background: value === tab ? COLORS.eco : "transparent",
            color: value === tab ? COLORS.bg : COLORS.ink,
          }}
        >
          {tab.toUpperCase()}
        </Link>
      ))}
    </nav>
  );
}

function SavedSwitch({ units, matchCount, unitCount }) {
  return (
    <nav className="saved-switch" aria-label="Saved">
      <Link to="/saved" aria-current={units ? undefined : "page"}>
        Matches ({matchCount})
      </Link>
      <Link to={SAVED_UNITS_PATH} aria-current={units ? "page" : undefined}>
        Units ({unitCount})
      </Link>
    </nav>
  );
}

function FindForm({ matchId, loading, onFind }) {
  const [value, setValue] = useState(matchId);
  const id = value.trim();
  return (
    <form
      className="option-container"
      onSubmit={(e) => {
        e.preventDefault();
        if (id) onFind(id);
      }}
    >
      <input
        type="text"
        placeholder="Match ID"
        aria-label="Match ID"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="field-filter"
      />
      <button type="submit" disabled={loading || !id} className="scan-button">
        {loading ? (
          <Loader2 size={14} className="spin" style={{ animation: "spin 1s linear infinite" }} />
        ) : (
          <Search size={14} />
        )}
        {loading ? "looking up…" : "Look up"}
      </button>
    </form>
  );
}

/** Everything a match lookup can say other than "here's the match". */
function LookupStatus({ matchId, lookup }) {
  if (lookup.loading) return <MatchLoad />;
  const status = lookup.data?.status;
  if (status === "processing") {
    return (
      <div className="no-matches">
        {lookup.data.message}
        <button onClick={lookup.retry} className="scan-button" style={{ marginLeft: 10 }}>
          <RefreshCw size={14} /> Retry
        </button>
      </div>
    );
  }
  if (status === "notFound") {
    return <div className="no-matches">No match found with id &quot;{matchId}&quot;.</div>;
  }
  if (status === "insufficientData" || lookup.error) {
    return (
      <div className="no-matches">
        <a href={`https://gex.honu.pw/match/${matchId}`} target="_blank" rel="noreferrer">
          {lookup.data?.error ?? lookup.error}. prioritize gex processing here
        </a>
      </div>
    );
  }
  return null;
}

function listTitle(by, dir) {
  switch (by) {
    case "score":
      return dir === "desc" ? "Highest Scored Games" : "Lowest Scored Games";
    case "startTime":
      return dir === "desc" ? "Recent Games" : "Oldest Games";
    case "durationMinutes":
      return dir === "desc" ? "Longest Games" : "Shortest Games";
    default:
      return "Unknown Sorting";
  }
}

/** Tab/bookmark title for the current address. */
function pageTitle(route, openMatch) {
  const parts = [];
  if (route.guide) parts.push("Third-person chase cam for BAR");
  else if (route.defName) {
    parts.push(route.unitRef ? `${unitName(route.defName)} #${route.unitRef}` : unitName(route.defName));
  } else if (openMatch) parts.push(`${openMatch.map} ${openMatch.playerCount}p`);
  else if (route.units) parts.push("Saved units");
  else parts.push({ saved: "Saved", scan: "Scan", find: "Find", micro: "Micro Radar" }[route.mode]);
  return [...parts, "BAR Replay Radar"].join(" · ");
}
