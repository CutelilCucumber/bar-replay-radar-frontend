import { useEffect, useRef } from "react";
import { MonitorPlay, X } from "lucide-react";
import {
  CHECKSUMS_DOWNLOAD,
  LAUNCHER_DOWNLOADS,
  detectPlatform,
  setLauncherReady,
} from "../../utils/microRadar.js";

/** "Watch in BAR" setup dialog. */
export function LauncherDialog({ launchUrl, onClose }) {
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
                      download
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
              this computer yet. To verify a download, compare it with the{" "}
              <a href={CHECKSUMS_DOWNLOAD} download="SHA256SUMS.txt">
                checksums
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
