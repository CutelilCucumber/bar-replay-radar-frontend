import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { loadUnitCard } from "../../utils/api.js";
import { useLinkedCard, useScrollToCard } from "../../utils/hooks.js";
import {
  SAVED_UNITS_PATH,
  openUnitCard,
  unitCardId,
  unitElementId,
} from "../../utils/routes.js";
import { getSavedUnits, updateSavedUnit } from "../../utils/storage.js";
import { MatchLoad } from "../ui/MatchLoad.jsx";
import { LauncherDialog } from "./LauncherDialog.jsx";
import { PlayCard } from "./PlayCard.jsx";
import "./MicroRadar.css";

const VIEWS = [
  { key: "all", label: "All", test: () => true },
  { key: "todo", label: "Not casted", test: (u) => !u.casted },
  { key: "casted", label: "Casted", test: (u) => u.casted },
];

/** Saved tab, units half: the Micro Radar cards kept for filming, and which are done. */
export function SavedUnits({ route, savedUnits }) {
  const navigate = useNavigate();
  const [view, setView] = useState("all");
  const [pendingLaunch, setPendingLaunch] = useState(null);

  const openId = openUnitCard(route);
  const isSaved = savedUnits.some((u) => unitCardId(u.play) === openId);
  const linked = useLinkedCard(openId && !isSaved ? openId : null, loadUnitCard);
  useScrollToCard(openId && unitElementId(openId));

  useEffect(() => {
    refreshPendingApm();
  }, []);

  const toggle = (id) =>
    navigate(id === openId ? SAVED_UNITS_PATH : `${SAVED_UNITS_PATH}/${id}`);

  // The open card stays put even when marking it casted takes it out of the current view.
  const { test } = VIEWS.find((v) => v.key === view);
  const shown = savedUnits.filter((u) => test(u) || unitCardId(u.play) === openId);

  const card = (play, saved) => {
    const id = unitCardId(play);
    return (
      <PlayCard
        key={id}
        play={play}
        saved={saved}
        expanded={id === openId}
        onToggle={() => toggle(id)}
        onRemoved={() => id === openId && navigate(SAVED_UNITS_PATH, { replace: true })}
        onNeedLauncher={setPendingLaunch}
      />
    );
  };

  return (
    <div className="mr-saved">
      {savedUnits.length > 0 && (
        <div className="mr-sortbar" role="toolbar" aria-label="Filter saved units">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              className={`mr-sort-chip${v.key === view ? " active" : ""}`}
              aria-pressed={v.key === view}
              onClick={() => setView(v.key)}
            >
              {v.label} ({savedUnits.filter(v.test).length})
            </button>
          ))}
        </div>
      )}

      {linked.loading && <MatchLoad />}
      {linked.error && <div className="no-matches">Couldn&apos;t open that unit: {linked.error}</div>}

      <ol className="mr-play-list">
        {linked.data && card(linked.data, null)}
        {shown.map((u) => card(u.play, u))}
      </ol>

      {savedUnits.length === 0 && !openId && (
        <div className="mr-saved-empty">
          No saved units yet. Press Save on a unit card in Micro to keep it here.
        </div>
      )}
      {savedUnits.length > 0 && shown.length === 0 && (
        <div className="mr-saved-empty">
          {view === "casted" ? "Nothing marked as casted yet." : "You've casted everything you saved."}
        </div>
      )}

      {pendingLaunch !== null && (
        <LauncherDialog launchUrl={pendingLaunch} onClose={() => setPendingLaunch(null)} />
      )}
    </div>
  );
}

/** Units saved before their match's orders were indexed would show "pending" APM forever. */
async function refreshPendingApm() {
  for (const { play } of getSavedUnits()) {
    if (play.commands != null) continue;
    const id = unitCardId(play);
    try {
      const latest = await loadUnitCard(id, { fresh: true });
      if (latest.commands != null) updateSavedUnit(id, { play: latest });
    } catch {
      // keep the saved copy; the next visit tries again
    }
  }
}
