# Micro Radar launcher + BAR widget

Backs the **Watch in BAR** button on Micro Radar plays: one click downloads the replay,
opens it in Beyond All Reason, fast-forwards to the unit and locks the camera onto it.

## For users

1. Download `micro-radar-launcher.exe` (Windows) or `micro-radar-launcher-linux-amd64`
   from Replay Radar (*Watch in BAR* on any Micro Radar unit card offers it).
2. Run it once (double-click on Windows; `./micro-radar-launcher-linux-amd64 install` on Linux).
   It finds your BAR folder, installs the **Micro Radar Jump** widget, and registers
   `barradar://` links. It copies itself to `%LOCALAPPDATA%\ReplayRadar\` / `~/.local/bin/`,
   so the download can be deleted afterwards.
3. Click **Watch in BAR** on any play. Your browser asks once whether to open the launcher.

Windows SmartScreen may warn about an unsigned download: *More info → Run anyway*.

If your BAR folder isn't found, pass it explicitly — it's the folder containing `engine/`,
`maps/` and `demos/`:

```
micro-radar-launcher install --data "D:\Games\Beyond-All-Reason\data"
```

Other commands: `watch` (same as a link, from a terminal; `--no-launch` only downloads
the replay and its content), `where` (show what was detected), `logs` (see below),
`uninstall`.

Link launches show their progress in a console (Windows) or terminal window (Linux),
which stays open if something fails. The last run is also logged to
`%LOCALAPPDATA%\replay-radar\launcher.log` / `~/.cache/replay-radar/launcher.log`.

### Diagnostics

Each launch keeps its own folder (the last 20) under
`~/.cache/replay-radar/runs/<date-time>/` (Windows: `%LOCALAPPDATA%\replay-radar\runs\`):

| file | what |
|---|---|
| `launcher.log` | the launcher's steps, other BAR processes already running, free memory, and a check of the replay file (gzip intact, same size as the server's copy; a damaged one is downloaded again) |
| `target.lua` | the jump target handed to the widget |
| `engine.log` | BAR's console output for that session, including crash backtraces |
| `infolog.txt`, `widget.log` | BAR's infolog and the widget's own log (`LuaUI/Config/micro_radar_log.txt`, flushed line by line so it survives a hang or a killed game). BAR overwrites these on every start, so they're saved into the folder on the **next** launch, or right away with `micro-radar-launcher logs` |

The widget logs its version, the replay and target it saw, the skip it sent, a heartbeat
with the game frame, speed, pause state and the demo server's frame every 3 s until it
arrives (then every 30 s), and engine events (`GamePreload`, `GameStart`, `GamePaused`,
`GameProgress`, `GameOver`).

## What happens on a click

| Step | How |
|---|---|
| Replay info | `https://api.bar-rts.com/replays/<id>` → file name, engine, game version, map |
| Replay file | BAR's public replay storage → `<data>/demos/` (skipped if already there) |
| Engine | if the replay's engine isn't installed: the RecoilEngine GitHub release archive BAR's launcher uses, unpacked with 7-Zip (BAR's bundled copy on Windows, `7z` on Linux) |
| Game/map | BAR's bundled `pr-downloader` with BAR's CDN settings (same as BAR's launcher), only for what's missing. The first replay of a new game version is ~2 GB |
| Target | `<data>/LuaUI/Config/micro_radar_target.lua`: unit id, frame, one-time token |
| Launch | `<data>/engine/recoil_<ver>/spring --write-dir <data> --isolation <demo>`, identical to BAR's launcher |

In game, the widget (`micro_radar_jump.lua`) checks the replay is the one requested,
sends `skip f<frame>` (the engine simulates up to that frame without drawing), then
selects the unit, starts the chase cam and pauses. Selecting the
unit also makes BAR's *Spectate Selected* widget switch to that player's view. Each target
is used once, so opening the same replay later from BAR's replay list plays normally.

## Chase cam

A third-person camera behind the unit that turns toward whatever the unit is doing, so
you see where it's headed and what it's shooting. It aims at, in order:

1. what its weapons are firing at (including auto-targeting, not just attack orders)
2. its current order's target or destination (move, fight, attack, repair, reclaim, build...)
3. the direction it's travelling
4. the direction it's facing

The camera rides rigidly on the position the engine draws the unit at (interpolated
between sim frames, like the renderer), so even fast aircraft stay steady in frame;
only turns and zoom are smoothed, so target switches don't whip the camera around. It
stays above the terrain. While it's on:

| Input | Does |
|---|---|
| `Ctrl+F` | toggle the chase cam (on the selected unit; any replay or while spectating) |
| `Ctrl+H` | interface, following a unit or not: minimap, HP bars and XP ranks (default) → nothing → full interface |
| mouse wheel | distance |
| `Shift` + mouse wheel | height |

**Clean view.** While chasing, the interface is hidden (the engine's `hideinterface`,
the same switch as BAR's `Ctrl+F7`/`F5`) and the widget keeps just the minimap (the
engine's own, at the position of BAR's), unit HP bars and XP rank chevrons (BAR's icons,
drawn at the right end of the bars). The unit is deselected, and
BAR's world overlays (selection circles, rank icons, name tags, order effects) hide too. The interface comes back when the
chase ends. If you'd already hidden it yourself, it's left as you set it.

Distance, height and the interface choice are remembered. On-screen hints are brief
(at most 4 s in clean view).

**When the unit dies,** the camera pulls out over 4 s to the whole map, straight down and
north up, and holds there while the replay keeps playing. The clean view stays on and no
text is shown, so a recording can run on. Scroll the wheel to take the camera back, or
`Ctrl+F` to leave the view (with a unit selected, it starts chasing that one).

 Add `chase=0` to a link (or `--no-chase`) for the
engine's plain tracking instead.

BAR's built-in alternative is *Settings → Control → Camera: First person* plus `/track`:
the engine then follows behind the unit, but only along its body heading, which for
turreted units never points at what they're shooting.

**The jump waits for the recording to start playing.** BAR's replay server first waits
for the recorded players (~35 s after launch when a slot never connects), and a skip sent
before that gets lost. The widget shows "jumping to … once the replay starts", then skips
as soon as BAR prints `Beginning demo playback`, recorded pregame included.

**Fast-forwarding isn't instant.** BAR replays have no keyframes, so the engine simulates
every frame up to the target. Early-game units take seconds; a unit 25 minutes into a
16-player game can take several minutes, depending on your CPU.

The jump lands 5 seconds before the unit rolls out (`lead=` in the link changes that).
Unit IDs are deterministic in replays, so the ID Replay Radar got from gex is the same unit.

## Developing

```
./build.sh          # vet, test, build dist/ for Windows + Linux
go test ./...
```

`--headless` on `watch` runs `spring-headless` in the foreground, and `--debug-widget`
makes the widget log its chase-cam focus decisions to the infolog. Together they were used
to verify the whole chain against real replays (download → content → skip → chase). It needs ~5 GB RAM
for a large team game.
