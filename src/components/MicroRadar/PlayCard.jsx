import { useEffect, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ExternalLink,
  MonitorPlay,
  Skull,
  Video,
} from "lucide-react";
import { getMatch } from "../../utils/api.js";
import { getMapImageUrl } from "../../utils/mapImages.js";
import {
  barLaunchUrl,
  fmtDuration,
  fmtInt,
  fmtNum,
  fmtPct,
  fmtTime,
  gamemodeLabel,
  isLauncherReady,
  matchFrames,
  originLabel,
  shotNotes,
  unitName,
} from "../../utils/microRadar.js";
import { unitCardId, unitElementId } from "../../utils/routes.js";
import {
  deleteSavedMatch,
  deleteSavedUnit,
  isMatchSaved,
  saveMatch,
  saveUnit,
  updateSavedUnit,
} from "../../utils/storage.js";
import { MatchCard } from "../MatchCard/MatchCard.jsx";
import { MatchLoad } from "../ui/MatchLoad.jsx";
import { UnitImage } from "./UnitImage.jsx";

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

/**
 * One unit play. `saved` is its saved record ({ casted, ... }) or null; `rank` is
 * left out where the card isn't part of a ranking.
 */
export function PlayCard({ play, rank, sortKey, saved, expanded, onToggle, onRemoved, onNeedLauncher }) {
  const cardId = unitCardId(play);
  const m = play.match ?? {};
  const color = play.color ?? (play.allyTeam === "A" ? "var(--color-close)" : "var(--color-combat)");
  const [copied, setCopied] = useState(false);
  const [saveError, setSaveError] = useState(false);

  function toggleSaved() {
    try {
      if (saved) {
        deleteSavedUnit(cardId);
        onRemoved?.();
      } else saveUnit(play);
      setSaveError(false);
    } catch {
      setSaveError(true); // storage full or blocked
    }
  }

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
    <li
      id={unitElementId(cardId)}
      className={`mr-play${expanded ? " expanded" : ""}${saved?.casted ? " casted" : ""}`}
    >
      <button className="mr-play-summary" onClick={onToggle} aria-expanded={expanded}>
        <div className="mr-play-media">
          <UnitImage defName={play.defName} className="mr-play-thumb" />
          {rank != null && <span className="mr-play-rank">#{rank}</span>}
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
            {saved?.casted && <span className="mr-casted-badge">Casted</span>}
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
        <button
          className={`mr-action${saved ? " mr-action-on" : ""}`}
          onClick={toggleSaved}
          aria-pressed={Boolean(saved)}
          title={saved ? "Remove from your Saved tab" : "Keep this unit in your Saved tab"}
        >
          {saved ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}
          {saveError ? "Couldn't save" : saved ? "Saved" : "Save"}
        </button>
        {saved && (
          <button
            className={`mr-action${saved.casted ? " mr-action-on" : ""}`}
            onClick={() => updateSavedUnit(cardId, { casted: !saved.casted })}
            aria-pressed={saved.casted}
            title={saved.casted ? "Mark as not casted yet" : "Mark as already casted"}
          >
            <Video size={13} /> {saved.casted ? "Casted" : "Mark casted"}
          </button>
        )}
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
