import { useEffect, useState } from "react";
import { ChevronLeft, ClipboardCopy, Download, MonitorPlay } from "lucide-react";
import { LAUNCHER_RELEASES_URL, WIDGET_DOWNLOAD, detectPlatform } from "../../utils/microRadar.js";

const FOLDERS = [
  {
    key: "windows",
    label: "Windows",
    path: "%LOCALAPPDATA%\\Programs\\Beyond-All-Reason\\data\\LuaUI\\Widgets",
    hint: "Paste it into the File Explorer address bar and press Enter.",
  },
  {
    key: "linux",
    label: "Linux",
    path: "~/.local/state/Beyond All Reason/LuaUI/Widgets",
    hint: "The .local folder is hidden, so turn on hidden files in your file manager.",
  },
];

const CONTROLS = [
  ["Ctrl + F", "Follow the selected unit, or stop following"],
  ["Mouse wheel", "Move the camera closer or further away"],
  ["Shift + wheel", "Raise or lower the camera"],
  ["Ctrl + H", "Interface: minimap, HP bars and ranks → nothing → everything"],
];

/** Standalone how-to for the chase cam widget, linkable as /?guide=chase-cam. */
export function ChaseCamGuide({ onClose }) {
  const platform = detectPlatform();
  const folders = [...FOLDERS].sort((a, b) => (b.key === platform) - (a.key === platform));

  useEffect(() => {
    const previous = document.title;
    document.title = "Third-person chase cam for BAR · Replay Radar";
    window.scrollTo(0, 0);
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <article className="mr-guide">
      <button className="mr-action mr-guide-back" onClick={onClose}>
        <ChevronLeft size={13} /> Browse unit plays
      </button>

      <h2>Film any unit in third person</h2>
      <p>
        This free widget for Beyond All Reason puts the camera behind a unit and turns it
        toward whatever the unit is shooting at or heading for. It works in replays and
        while spectating, not in games you&apos;re playing.
      </p>

      <h3>Set it up</h3>
      <ol className="mr-guide-steps">
        <li>
          <h4>Download the widget</h4>
          <a className="scan-button mr-guide-download" href={WIDGET_DOWNLOAD}>
            <Download size={14} /> micro_radar_jump.lua
          </a>
          {platform === "mobile" && (
            <p className="mr-guide-hint">You&apos;ll need it on the computer you play BAR on.</p>
          )}
        </li>
        <li>
          <h4>Move it into BAR&apos;s Widgets folder</h4>
          {folders.map((f) => (
            <FolderPath key={f.key} folder={f} />
          ))}
          <p className="mr-guide-hint">
            These are the usual locations. If there&apos;s no Widgets folder inside LuaUI,
            create one.
          </p>
        </li>
        <li>
          <h4>Open a replay and follow a unit</h4>
          <p>
            Start the replay, click a unit, then press <kbd>Ctrl</kbd> + <kbd>F</kbd>. If BAR
            was already running, restart it first.
          </p>
          <p className="mr-guide-hint">
            Nothing happens? Press <kbd>F11</kbd> in game, search for “Micro Radar Jump” and
            switch it on.
          </p>
        </li>
      </ol>

      <h3>Controls</h3>
      <table className="mr-guide-controls">
        <tbody>
          {CONTROLS.map(([keys, what]) => (
            <tr key={keys}>
              <th scope="row">{keys}</th>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        When the unit dies, the camera pulls out to show the whole map and the replay keeps
        playing. Scroll to take the camera back, or press <kbd>Ctrl</kbd> + <kbd>F</kbd> to
        leave the view.
      </p>

      <h3>Find a unit worth filming</h3>
      <p>
        Micro Radar ranks individual units by damage, kills, XP and more, and shows when each
        one was on the field and who built it.
      </p>
      <button className="mr-action mr-action-primary" onClick={onClose}>
        <MonitorPlay size={13} /> Pick a unit
      </button>
      <p className="mr-guide-hint">
        Want replays to open at the right moment for you? The optional{" "}
        <a href={LAUNCHER_RELEASES_URL} target="_blank" rel="noreferrer">
          Micro Radar launcher
        </a>{" "}
        adds that, and installs this widget too.
      </p>

      <h3>Recording tips</h3>
      <ul className="mr-guide-tips">
        <li>Speed up the replay to reach the action, then go back to 1x before you record.</li>
        <li>
          In OBS, record the game&apos;s sound with one source only. Capturing it twice, or
          recording while your PC is busy exporting a video, can cause crackling.
        </li>
        <li>Turn off cursor capture in OBS so your mouse stays out of the shot.</li>
      </ul>
    </article>
  );
}

function FolderPath({ folder }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(folder.path);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mr-guide-folder">
      <span className="mr-guide-os">{folder.label}</span>
      <code>{folder.path}</code>
      <button className="mr-action" onClick={copy} aria-label={`Copy the ${folder.label} folder path`}>
        <ClipboardCopy size={12} /> {copied ? "Copied!" : "Copy"}
      </button>
      <span className="mr-guide-hint">{folder.hint}</span>
    </div>
  );
}
