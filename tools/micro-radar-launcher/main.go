// micro-radar-launcher opens a Beyond All Reason replay at a specific unit's moment.
//
// It backs the "Watch in BAR" button in Replay Radar's Micro Radar: the site links to
// barradar://watch?match=<id>&unit=<unitID>&created=<frame>&completed=<frame>&label=...,
// the OS hands that link to this program, and it
//
//  1. downloads the replay into BAR's demos/ folder (if it isn't there already),
//  2. makes sure the replay's engine, game version and map are installed, using the
//     pr-downloader that ships with BAR (the same tool BAR's own launcher uses),
//  3. writes LuaUI/Config/micro_radar_target.lua for the Micro Radar Jump widget, and
//  4. starts the engine on the replay exactly like BAR's launcher does
//     (spring --write-dir <data> --isolation <demo>).
//
// The widget then fast-forwards (`skip f<frame>`) and locks the camera onto the unit.
//
// `micro-radar-launcher install` copies this binary somewhere stable, installs the
// widget and registers the barradar:// link handler. Run without arguments, it installs
// (so double-clicking the .exe is enough on Windows).
package main

import (
	"bufio"
	"compress/gzip"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

//go:embed micro_radar_jump.lua
var widgetSource []byte

const (
	version        = "1.0.4"
	scheme         = "barradar"
	replayAPI      = "https://api.bar-rts.com/replays/"
	replayStorage  = "https://storage.uk.cloud.ovh.net/v1/AUTH_10286efc0d334efd917d476d7183232e/BAR/demos/"
	widgetFileName = "micro_radar_jump.lua"
	targetRelPath  = "LuaUI/Config/micro_radar_target.lua"
	userAgent      = "micro-radar-launcher/" + version + " (Replay Radar; https://bar-replay-radar.vercel.app)"
	fps            = 30
)

var httpClient = &http.Client{Timeout: 10 * time.Minute}

func main() {
	args := os.Args[1:]
	var err error
	pause := false // keep the window open before exiting so the user can read it
	stopLog := func() {}

	switch {
	case len(args) == 0:
		// Double-clicked (Windows): install, then keep the console open.
		pause = runtime.GOOS == "windows"
		err = runInstall(nil)
	case strings.HasPrefix(strings.ToLower(args[0]), scheme+":"):
		// Launched by the OS link handler, in a console (Windows) or terminal window
		// (Linux, Terminal=true). Everything is also logged, and the window stays open
		// only on failure.
		stopLog = startLinkLog()
		err = runFromURL(args[0])
		if err != nil {
			pause = runtime.GOOS == "windows" || stdinIsTerminal()
			if !pause {
				notifyError(err.Error())
			}
		}
	default:
		switch args[0] {
		case "install":
			err = runInstall(args[1:])
		case "uninstall":
			err = runUninstall(args[1:])
		case "watch":
			err = runWatch(args[1:])
		case "where":
			err = runWhere(args[1:])
		case "logs":
			err = runLogs(args[1:])
		case "version", "--version", "-v":
			fmt.Println("micro-radar-launcher", version)
		case "help", "--help", "-h":
			usage()
		default:
			usage()
			err = fmt.Errorf("unknown command %q", args[0])
		}
	}

	if err != nil {
		fmt.Fprintln(os.Stderr, "\nError:", err)
	}
	stopLog()
	if pause {
		if p := logPath(); p != "" && err != nil {
			fmt.Println("\nFull log:", p)
		}
		fmt.Print("\nPress Enter to close...")
		bufio.NewReader(os.Stdin).ReadString('\n')
	}
	if err != nil {
		os.Exit(1)
	}
}

func stdinIsTerminal() bool {
	st, err := os.Stdin.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}

func logPath() string {
	dir, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "replay-radar", "launcher.log")
}

// startLinkLog tees stdout/stderr (including pr-downloader's output) into this run's
// folder (runs/<time>/launcher.log) and <cache>/replay-radar/launcher.log, so a link
// launch can be diagnosed afterwards. The returned func flushes it and restores the
// original streams.
func startLinkLog() func() {
	runDir = newRunDir()
	paths := []string{logPath()}
	if runDir != "" {
		paths = append(paths, filepath.Join(runDir, "launcher.log"))
	}
	var files []io.Writer
	var closers []*os.File
	for _, p := range paths {
		if p == "" || os.MkdirAll(filepath.Dir(p), 0o755) != nil {
			continue
		}
		f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			continue
		}
		fmt.Fprintf(f, "%s micro-radar-launcher %s %s\n", time.Now().Format(time.RFC3339), version, strings.Join(os.Args[1:], " "))
		files = append(files, f)
		closers = append(closers, f)
	}
	if len(files) == 0 {
		return func() {}
	}
	closeAll := func() {
		for _, f := range closers {
			f.Close()
		}
	}
	r, w, err := os.Pipe()
	if err != nil {
		closeAll()
		return func() {}
	}
	origOut, origErr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = w, w
	done := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.MultiWriter(append([]io.Writer{origOut}, files...)...), r)
		close(done)
	}()
	return func() {
		w.Close()
		<-done
		os.Stdout, os.Stderr = origOut, origErr
		closeAll()
	}
}

func usage() {
	fmt.Print(`micro-radar-launcher ` + version + ` — open a BAR replay at a Micro Radar unit

Usage:
  micro-radar-launcher install [--data DIR]     install the widget + barradar:// link handler
  micro-radar-launcher uninstall [--data DIR]   remove them again
  micro-radar-launcher watch --match ID --unit UNIT_ID (--frame F | --completed F [--created F])
                             [--lead SECONDS] [--label TEXT] [--no-pause] [--data DIR]
  micro-radar-launcher where [--data DIR]       show the BAR folders that were detected
  micro-radar-launcher logs [--data DIR]        save the last BAR session's logs, list recent launches
  micro-radar-launcher "barradar://watch?match=...&unit=...&completed=..."

The BAR data folder is auto-detected; override it with --data or the BAR_DATA_DIR
environment variable. "install" remembers it for link launches.
`)
}

// ---------------------------------------------------------------------------
// config (remembers the data dir chosen at install time)
// ---------------------------------------------------------------------------

type config struct {
	DataDir string `json:"dataDir"`
}

func configPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "replay-radar", "launcher.json")
}

func loadConfig() config {
	var c config
	if p := configPath(); p != "" {
		if b, err := os.ReadFile(p); err == nil {
			_ = json.Unmarshal(b, &c)
		}
	}
	return c
}

func saveConfig(c config) error {
	p := configPath()
	if p == "" {
		return errors.New("no user config directory")
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(p, b, 0o644)
}

// ---------------------------------------------------------------------------
// BAR install discovery
// ---------------------------------------------------------------------------

func looksLikeDataDir(dir string) bool {
	if dir == "" {
		return false
	}
	for _, marker := range []string{"engine", "springsettings.cfg", "packages"} {
		if _, err := os.Stat(filepath.Join(dir, marker)); err == nil {
			return true
		}
	}
	return false
}

// resolveDataDir picks BAR's data/write folder: flag > BAR_DATA_DIR > saved config >
// the folders BAR's launcher itself uses (see spring-launcher src/write_path.js).
func resolveDataDir(flagValue string) (string, error) {
	if flagValue != "" {
		if !looksLikeDataDir(flagValue) {
			return "", fmt.Errorf("%s doesn't look like a BAR data folder (no engine/ or springsettings.cfg)", flagValue)
		}
		return flagValue, nil
	}
	candidates := []string{os.Getenv("BAR_DATA_DIR"), loadConfig().DataDir}
	candidates = append(candidates, defaultDataDirs()...)
	for _, c := range candidates {
		if looksLikeDataDir(c) {
			return c, nil
		}
	}
	return "", fmt.Errorf("couldn't find your Beyond All Reason data folder; pass --data <folder> "+
		"(the folder that contains engine/, maps/ and demos/). Looked in:\n  %s",
		strings.Join(nonEmpty(candidates), "\n  "))
}

func nonEmpty(xs []string) []string {
	var out []string
	for _, x := range xs {
		if x != "" {
			out = append(out, x)
		}
	}
	return out
}

// Engine folders are named the way BYAR-Chobby asks the launcher for them
// (LuaMenu/widgets/gui_steam_coop_handler.lua): "recoil_<version>" for current
// engines, "rel2501.<version>" for the 2025.01 series, lowercase.
func engineDirNames(engineVersion string) []string {
	v := strings.ToLower(strings.TrimSpace(engineVersion))
	names := []string{"recoil_" + v}
	if m := regexp.MustCompile(`^\d\d(\d\d)\.(\d\d)`).FindStringSubmatch(v); m != nil && strings.HasPrefix(v, "2025.01") {
		names = append(names, "rel"+m[1]+m[2]+"."+v)
	}
	names = append(names, v, strings.ReplaceAll(v, "bar105", "bar"))
	return names
}

func findEngine(dataDir, engineVersion string) string {
	bin := springBinary(false)
	for _, name := range engineDirNames(engineVersion) {
		dir := filepath.Join(dataDir, "engine", name)
		if fileExists(filepath.Join(dir, bin)) {
			return dir
		}
	}
	// Fallback: any engine folder whose name ends with the version.
	entries, _ := os.ReadDir(filepath.Join(dataDir, "engine"))
	for _, e := range entries {
		if e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), strings.ToLower(engineVersion)) {
			dir := filepath.Join(dataDir, "engine", e.Name())
			if fileExists(filepath.Join(dir, bin)) {
				return dir
			}
		}
	}
	return ""
}

// findPrDownloader looks where BAR keeps it: next to the launcher (<install>/bin on
// Windows) and inside every engine folder (engine releases bundle it).
func findPrDownloader(dataDir string) string {
	name := "pr-downloader"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	candidates := []string{filepath.Join(filepath.Dir(dataDir), "bin", name)}
	entries, _ := os.ReadDir(filepath.Join(dataDir, "engine"))
	for i := len(entries) - 1; i >= 0; i-- { // newest engine names sort last
		if entries[i].IsDir() {
			candidates = append(candidates, filepath.Join(dataDir, "engine", entries[i].Name(), name))
		}
	}
	for _, c := range candidates {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// ---------------------------------------------------------------------------
// content checks (skip pr-downloader when things are already installed)
// ---------------------------------------------------------------------------

// gameInstalled reads the rapid version indexes (rapid/*/*/versions.gz lines are
// "tag,hash,deps,name") and checks the matching packages/<hash>.sdp exists.
func gameInstalled(dataDir, gameVersion string) bool {
	indexes, _ := filepath.Glob(filepath.Join(dataDir, "rapid", "*", "*", "versions.gz"))
	for _, idx := range indexes {
		f, err := os.Open(idx)
		if err != nil {
			continue
		}
		zr, err := gzip.NewReader(f)
		if err != nil {
			f.Close()
			continue
		}
		sc := bufio.NewScanner(zr)
		sc.Buffer(make([]byte, 1024*1024), 1024*1024)
		for sc.Scan() {
			parts := strings.Split(sc.Text(), ",")
			if len(parts) >= 4 && parts[3] == gameVersion {
				if fileExists(filepath.Join(dataDir, "packages", parts[1]+".sdp")) {
					zr.Close()
					f.Close()
					return true
				}
			}
		}
		zr.Close()
		f.Close()
	}
	return false
}

var nonAlnum = regexp.MustCompile(`[^a-z0-9]+`)

func normalizeName(s string) string {
	return nonAlnum.ReplaceAllString(strings.ToLower(s), "")
}

// mapInstalled is a filename heuristic: map archives are named after the map
// ("Entrenched_Plains_V2" -> entrenched_plains_v2.sd7). A miss just means
// pr-downloader gets asked, which is harmless.
func mapInstalled(dataDir, mapName string) bool {
	want := normalizeName(mapName)
	entries, _ := os.ReadDir(filepath.Join(dataDir, "maps"))
	for _, e := range entries {
		name := e.Name()
		ext := strings.ToLower(filepath.Ext(name))
		if ext != ".sd7" && ext != ".sdz" {
			continue
		}
		if normalizeName(strings.TrimSuffix(name, filepath.Ext(name))) == want {
			return true
		}
	}
	return false
}

// BAR's launcher points pr-downloader at BAR's own CDN (BYAR-Chobby dist_cfg/config.json
// "env_variables"); without these it searches the old springrts repos, which don't
// carry BAR's game versions.
var prdEnv = map[string]string{
	"PRD_RAPID_REPO_MASTER":  "https://repos-cdn.beyondallreason.dev/repos.gz",
	"PRD_HTTP_SEARCH_URL":    "https://files-cdn.beyondallreason.dev/find",
	"PRD_RAPID_USE_STREAMER": "false",
}

func runPrDownloader(prd, dataDir string, args ...string) error {
	full := append([]string{"--filesystem-writepath", dataDir}, args...)
	fmt.Printf("  running pr-downloader %s\n", strings.Join(args, " "))
	cmd := exec.Command(prd, full...)
	cmd.Env = os.Environ()
	for k, v := range prdEnv {
		if os.Getenv(k) == "" {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

// engineArchiveURL is the RecoilEngine release asset BAR's launcher installs
// (BYAR-Chobby dist_cfg/config.json "resources").
func engineArchiveURL(engineVersion string) string {
	osName := "linux"
	if runtime.GOOS == "windows" {
		osName = "windows"
	}
	v := strings.ToLower(strings.TrimSpace(engineVersion))
	return fmt.Sprintf("https://github.com/beyond-all-reason/RecoilEngine/releases/download/%s/recoil_%s_amd64-%s.7z", v, v, osName)
}

// find7z looks for 7-Zip: the copy bundled inside BAR's own install on Windows
// (spring-launcher uses the 7zip-bin package), then whatever is on PATH.
func find7z(dataDir string) string {
	if runtime.GOOS == "windows" {
		bundled := filepath.Join(filepath.Dir(dataDir), "resources", "app.asar.unpacked", "node_modules", "7zip-bin", "win", "x64", "7za.exe")
		if fileExists(bundled) {
			return bundled
		}
		for _, p := range []string{os.Getenv("ProgramFiles") + `\7-Zip\7z.exe`, os.Getenv("ProgramFiles(x86)") + `\7-Zip\7z.exe`} {
			if fileExists(p) {
				return p
			}
		}
	}
	for _, name := range []string{"7z", "7za", "7zz", "7zr"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	return ""
}

func downloadEngine(dataDir, engineVersion string) (string, error) {
	archiveURL := engineArchiveURL(engineVersion)
	dest := filepath.Join(dataDir, "engine", "recoil_"+strings.ToLower(strings.TrimSpace(engineVersion)))
	manual := fmt.Sprintf("download %s and extract it into %s, then try again", archiveURL, dest)

	sevenZip := find7z(dataDir)
	if sevenZip == "" {
		return "", fmt.Errorf("engine %s isn't installed and no 7-Zip was found to unpack it. Install 7-Zip, or %s",
			engineVersion, manual)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "engine"), 0o755); err != nil {
		return "", err
	}
	archive := dest + ".7z.part"
	res, err := httpGet(archiveURL)
	if err != nil {
		return "", fmt.Errorf("engine %s isn't available to download (%v); %s", engineVersion, err, manual)
	}
	f, err := os.Create(archive)
	if err != nil {
		res.Body.Close()
		return "", err
	}
	n, err := io.Copy(f, res.Body)
	res.Body.Close()
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	defer os.Remove(archive)
	if err != nil {
		return "", fmt.Errorf("downloading engine: %w", err)
	}
	fmt.Printf("  downloaded %.1f MB, unpacking ...\n", float64(n)/1e6)

	partial := dest + ".partial"
	os.RemoveAll(partial)
	cmd := exec.Command(sevenZip, "x", "-y", "-o"+partial, archive)
	if out, err := cmd.CombinedOutput(); err != nil {
		os.RemoveAll(partial)
		return "", fmt.Errorf("unpacking engine with %s: %v\n%s", sevenZip, err, out)
	}
	if !fileExists(filepath.Join(partial, springBinary(false))) {
		os.RemoveAll(partial)
		return "", fmt.Errorf("the engine archive didn't contain %s; %s", springBinary(false), manual)
	}
	if err := os.Rename(partial, dest); err != nil {
		return "", err
	}
	return dest, nil
}

// ---------------------------------------------------------------------------
// replay metadata + download
// ---------------------------------------------------------------------------

type replayMeta struct {
	ID            string `json:"id"`
	FileName      string `json:"fileName"`
	EngineVersion string `json:"engineVersion"`
	GameVersion   string `json:"gameVersion"`
	Map           struct {
		ScriptName string `json:"scriptName"`
	} `json:"Map"`
	HostSettings struct {
		MapName string `json:"mapname"`
	} `json:"hostSettings"`
}

func (m replayMeta) mapName() string {
	if m.HostSettings.MapName != "" {
		return m.HostSettings.MapName
	}
	return m.Map.ScriptName
}

func httpGet(u string) (*http.Response, error) {
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("%s: HTTP %d", u, res.StatusCode)
	}
	return res, nil
}

var matchIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{32}$`)

func fetchReplayMeta(matchID string) (replayMeta, error) {
	var meta replayMeta
	if !matchIDPattern.MatchString(matchID) {
		return meta, fmt.Errorf("%q isn't a replay id (expected 32 hex characters)", matchID)
	}
	res, err := httpGet(replayAPI + matchID)
	if err != nil {
		return meta, fmt.Errorf("looking up replay: %w", err)
	}
	defer res.Body.Close()
	if err := json.NewDecoder(res.Body).Decode(&meta); err != nil {
		return meta, fmt.Errorf("reading replay info: %w", err)
	}
	if meta.FileName == "" || meta.EngineVersion == "" {
		return meta, errors.New("the BAR replay API returned no file for this match")
	}
	return meta, nil
}

func downloadReplay(meta replayMeta, demoPath string) error {
	if err := os.MkdirAll(filepath.Dir(demoPath), 0o755); err != nil {
		return err
	}
	res, err := httpGet(replayStorage + url.PathEscape(meta.FileName))
	if err != nil {
		return fmt.Errorf("downloading replay: %w", err)
	}
	defer res.Body.Close()
	tmp := demoPath + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	n, err := io.Copy(f, res.Body)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return fmt.Errorf("downloading replay: %w", err)
	}
	fmt.Printf("  downloaded %.1f MB\n", float64(n)/1e6)
	return os.Rename(tmp, demoPath)
}

// ---------------------------------------------------------------------------
// target file for the widget
// ---------------------------------------------------------------------------

type target struct {
	MatchID  string
	DemoFile string
	UnitID   int
	Frame    int
	Label    string
	Note     string
	Pause    bool
	Chase    bool
	Debug    bool
}

// luaQuote produces a Lua 5.1 string literal (no \x or \u escapes in 5.1).
func luaQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, c := range []byte(s) {
		switch {
		case c == '"' || c == '\\':
			b.WriteByte('\\')
			b.WriteByte(c)
		case c == '\n':
			b.WriteString(`\n`)
		case c < 0x20 || c == 0x7f:
			fmt.Fprintf(&b, `\%03d`, c)
		default:
			b.WriteByte(c)
		}
	}
	b.WriteByte('"')
	return b.String()
}

func randomToken() string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func writeTarget(dataDir string, t target) (string, error) {
	p := filepath.Join(dataDir, filepath.FromSlash(targetRelPath))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return "", err
	}
	content := fmt.Sprintf(`-- Written by micro-radar-launcher %s for the Micro Radar Jump widget. Safe to delete.
return {
	version = 1,
	token = %s,
	gameID = %s,
	demoFile = %s,
	unitID = %d,
	frame = %d,
	label = %s,
	note = %s,
	pause = %t,
	chase = %t,
	debug = %t,
}
`, version, luaQuote(randomToken()), luaQuote(t.MatchID), luaQuote(t.DemoFile), t.UnitID, t.Frame,
		luaQuote(t.Label), luaQuote(t.Note), t.Pause, t.Chase, t.Debug)
	return p, os.WriteFile(p, []byte(content), 0o644)
}

func installWidget(dataDir string) (string, error) {
	dir := filepath.Join(dataDir, "LuaUI", "Widgets")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(dir, widgetFileName)
	return p, os.WriteFile(p, widgetSource, 0o644)
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

type watchOpts struct {
	dataDir    string
	matchID    string
	unitID     int
	frame      int
	created    int
	completed  int
	lead       int
	label      string
	noPause    bool
	noChase    bool
	debug      bool // widget logs chase-cam decisions to infolog (testing)
	noDownload bool
	noLaunch   bool // fetch replay + content and write the target, but don't start BAR
	headless   bool // development: run spring-headless in the foreground
}

// skipFrame lands a few seconds before the unit rolls out, but never before its
// construction started (it must exist so the camera can lock on).
func (o watchOpts) skipFrame() int {
	if o.frame > 0 {
		return o.frame
	}
	f := o.completed - o.lead*fps
	if o.created > 0 && f <= o.created {
		f = o.created + 1
	}
	if f < 1 {
		f = 1
	}
	return f
}

func runWatch(args []string) error {
	fs := flag.NewFlagSet("watch", flag.ContinueOnError)
	var o watchOpts
	fs.StringVar(&o.dataDir, "data", "", "BAR data folder")
	fs.StringVar(&o.matchID, "match", "", "replay / match id")
	fs.IntVar(&o.unitID, "unit", 0, "unit id to follow")
	fs.IntVar(&o.frame, "frame", 0, "exact frame to jump to (overrides --completed/--lead)")
	fs.IntVar(&o.created, "created", 0, "frame the unit's construction started")
	fs.IntVar(&o.completed, "completed", 0, "frame the unit was finished")
	fs.IntVar(&o.lead, "lead", 5, "seconds before the unit finishes to start watching")
	fs.StringVar(&o.label, "label", "", "banner text shown in game")
	fs.BoolVar(&o.noPause, "no-pause", false, "keep playing on arrival instead of pausing")
	fs.BoolVar(&o.noChase, "no-chase", false, "plain camera tracking on arrival instead of the chase cam")
	fs.BoolVar(&o.debug, "debug-widget", false, "make the widget log its chase-cam decisions (testing)")
	fs.BoolVar(&o.noDownload, "no-download", false, "never run pr-downloader")
	fs.BoolVar(&o.noLaunch, "no-launch", false, "only download the replay and its content (prefetch), don't start BAR")
	fs.BoolVar(&o.headless, "headless", false, "run spring-headless in the foreground (testing)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	return watch(o)
}

func runFromURL(raw string) error {
	o, err := parseWatchURL(raw)
	if err != nil {
		return err
	}
	return watch(o)
}

// parseWatchURL turns barradar://watch?match=&unit=&created=&completed=&lead=&label=&pause=
// into watch options.
func parseWatchURL(raw string) (watchOpts, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return watchOpts{}, fmt.Errorf("bad link %q: %w", raw, err)
	}
	action := u.Host
	if action == "" {
		action = strings.Trim(u.Opaque+u.Path, "/")
	}
	if action != "watch" {
		return watchOpts{}, fmt.Errorf("unsupported link action %q", action)
	}
	q := u.Query()
	num := func(key string) int {
		n, _ := strconv.Atoi(q.Get(key))
		return n
	}
	o := watchOpts{
		matchID:   q.Get("match"),
		unitID:    num("unit"),
		frame:     num("frame"),
		created:   num("created"),
		completed: num("completed"),
		lead:      5,
		label:     q.Get("label"),
		noPause:   q.Get("pause") == "0",
		noChase:   q.Get("chase") == "0",
	}
	if q.Has("lead") {
		o.lead = num("lead")
	}
	return o, nil
}

func watch(o watchOpts) error {
	// Frames may legitimately all be 0: commanders spawn on frame 0, so the jump is
	// simply to the start of the game.
	if o.matchID == "" || o.unitID <= 0 {
		return errors.New("need a match id and a unit id (--match, --unit)")
	}
	dataDir, err := resolveDataDir(o.dataDir)
	if err != nil {
		return err
	}
	fmt.Println("BAR data folder:", dataDir)
	if runDir == "" {
		runDir = newRunDir()
	}
	if runDir != "" {
		fmt.Println("Diagnostics folder:", runDir)
	}
	if dir := collectSessionLogs(dataDir, runDir); dir != "" {
		fmt.Println("Saved the previous BAR session's infolog/widget log into", dir)
	}
	printEnvironment()

	fmt.Println("Looking up replay", o.matchID, "...")
	meta, err := fetchReplayMeta(o.matchID)
	if err != nil {
		return err
	}
	fmt.Printf("  %s\n  engine %s · %s · map %s\n", meta.FileName, meta.EngineVersion, meta.GameVersion, meta.mapName())

	demoPath := filepath.Join(dataDir, "demos", meta.FileName)
	if fileExists(demoPath) {
		ok, report := checkDemo(demoPath, meta.FileName)
		fmt.Println("Replay already downloaded:", report)
		if !ok {
			fmt.Println("The local replay looks damaged, downloading it again ...")
			if err := downloadReplay(meta, demoPath); err != nil {
				return err
			}
			_, report = checkDemo(demoPath, meta.FileName)
			fmt.Println("  replay:", report)
		}
	} else {
		fmt.Println("Downloading replay ...")
		if err := downloadReplay(meta, demoPath); err != nil {
			return err
		}
		_, report := checkDemo(demoPath, meta.FileName)
		fmt.Println("  replay:", report)
	}

	engineDir := findEngine(dataDir, meta.EngineVersion)
	if engineDir == "" {
		// BAR's CDN doesn't serve engines through pr-downloader, and BAR's lobby
		// doesn't fetch old engines for replays either; get the release archive
		// BAR's launcher installs from (RecoilEngine on GitHub).
		fmt.Printf("Engine %s isn't installed, downloading it ...\n", meta.EngineVersion)
		dir, err := downloadEngine(dataDir, meta.EngineVersion)
		if err != nil {
			return err
		}
		engineDir = dir
	}

	prd := findPrDownloader(dataDir)
	if !o.noDownload {
		var dl []string
		if !gameInstalled(dataDir, meta.GameVersion) {
			dl = append(dl, "--download-game", meta.GameVersion)
		}
		if m := meta.mapName(); m != "" && !mapInstalled(dataDir, m) {
			dl = append(dl, "--download-map", m)
		}
		if len(dl) > 0 {
			if prd == "" {
				fmt.Println("  (pr-downloader not found, so missing game/map content can't be fetched automatically)")
			} else {
				fmt.Println("Fetching missing content (the first replay of a new game version is ~2 GB) ...")
				if err := runPrDownloader(prd, dataDir, dl...); err != nil {
					fmt.Println("  pr-downloader reported a problem:", err)
				}
			}
		}
	}

	widgetPath, err := installWidget(dataDir)
	if err != nil {
		return fmt.Errorf("installing widget: %w", err)
	}
	frame := o.skipFrame()
	label := o.label
	if label == "" {
		label = fmt.Sprintf("unit #%d", o.unitID)
	}
	targetPath, err := writeTarget(dataDir, target{
		MatchID:  strings.ToLower(o.matchID),
		DemoFile: meta.FileName,
		UnitID:   o.unitID,
		Frame:    frame,
		Label:    label,
		Note:     fmt.Sprintf("jumped to %s", clock(frame)),
		Pause:    !o.noPause,
		Chase:    !o.noChase,
		Debug:    o.debug,
	})
	if err != nil {
		return fmt.Errorf("writing target: %w", err)
	}
	if runDir != "" {
		_ = copyFile(targetPath, filepath.Join(runDir, "target.lua"))
	}
	fmt.Printf("Widget: %s\nTarget: unit #%d at %s (frame %d) -> %s\n", widgetPath, o.unitID, clock(frame), frame, targetPath)

	if o.noLaunch {
		fmt.Println("Everything is downloaded (--no-launch, not starting BAR).")
		return nil
	}

	bin := filepath.Join(engineDir, springBinary(o.headless))
	cmdArgs := []string{"--write-dir", dataDir, "--isolation", demoPath}
	fmt.Printf("Starting %s %s\n", bin, strings.Join(cmdArgs, " "))
	cmd := exec.Command(bin, cmdArgs...)
	cmd.Dir = engineDir
	if o.headless {
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}
	detach(cmd)
	// BAR's console output goes to this run's engine.log (infolog.txt gets overwritten
	// by the next launch).
	var engineLog *os.File
	if runDir != "" {
		if f, err := os.Create(filepath.Join(runDir, "engine.log")); err == nil {
			engineLog = f
			cmd.Stdout, cmd.Stderr = f, f
			fmt.Println("BAR output:", f.Name())
		}
	}
	err = cmd.Start()
	if engineLog != nil {
		engineLog.Close() // the engine has its own handle now
	}
	if err != nil {
		return fmt.Errorf("starting BAR: %w", err)
	}
	_ = cmd.Process.Release()
	fmt.Println("BAR is starting. The replay will fast-forward to the unit, then pause with the chase cam on (Ctrl+F toggles it).")
	time.Sleep(2 * time.Second)
	return nil
}

func clock(frame int) string {
	s := frame / fps
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

func runWhere(args []string) error {
	fs := flag.NewFlagSet("where", flag.ContinueOnError)
	dataFlag := fs.String("data", "", "BAR data folder")
	if err := fs.Parse(args); err != nil {
		return err
	}
	dataDir, err := resolveDataDir(*dataFlag)
	if err != nil {
		return err
	}
	fmt.Println("data folder:   ", dataDir)
	fmt.Println("pr-downloader: ", orNone(findPrDownloader(dataDir)))
	entries, _ := os.ReadDir(filepath.Join(dataDir, "engine"))
	for _, e := range entries {
		if e.IsDir() {
			fmt.Println("engine:        ", e.Name())
		}
	}
	fmt.Println("widget:        ", orNone(existing(filepath.Join(dataDir, "LuaUI", "Widgets", widgetFileName))))
	fmt.Println("config:        ", configPath())
	return nil
}

func existing(p string) string {
	if fileExists(p) {
		return p
	}
	return ""
}

func orNone(s string) string {
	if s == "" {
		return "(not found)"
	}
	return s
}

func runInstall(args []string) error {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	dataFlag := fs.String("data", "", "BAR data folder")
	if err := fs.Parse(args); err != nil {
		return err
	}
	fmt.Println("Micro Radar launcher", version, "— install")
	dataDir, err := resolveDataDir(*dataFlag)
	if err != nil {
		return err
	}
	fmt.Println("BAR data folder:", dataDir)

	exe, err := installSelf()
	if err != nil {
		return fmt.Errorf("copying launcher: %w", err)
	}
	fmt.Println("Launcher:", exe)

	widgetPath, err := installWidget(dataDir)
	if err != nil {
		return fmt.Errorf("installing widget: %w", err)
	}
	fmt.Println("Widget:", widgetPath)

	if err := registerScheme(exe); err != nil {
		return fmt.Errorf("registering %s:// links: %w", scheme, err)
	}
	fmt.Printf("Registered %s:// links\n", scheme)

	if err := saveConfig(config{DataDir: dataDir}); err != nil {
		fmt.Println("  (couldn't save config:", err, ")")
	}
	fmt.Println("\nDone. Use the \"Watch in BAR\" button on any Micro Radar play.")
	return nil
}

func runUninstall(args []string) error {
	fs := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	dataFlag := fs.String("data", "", "BAR data folder")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := unregisterScheme(); err != nil {
		fmt.Println("  couldn't remove link handler:", err)
	}
	if dataDir, err := resolveDataDir(*dataFlag); err == nil {
		for _, p := range []string{
			filepath.Join(dataDir, "LuaUI", "Widgets", widgetFileName),
			filepath.Join(dataDir, filepath.FromSlash(targetRelPath)),
		} {
			if os.Remove(p) == nil {
				fmt.Println("removed", p)
			}
		}
	}
	if p := configPath(); p != "" {
		os.Remove(p)
	}
	fmt.Println("Uninstalled. You can delete the launcher binary itself:", stableExePath())
	return nil
}

// installSelf copies the running binary to a stable per-user location, so the link
// handler keeps working after the download is moved or deleted.
func installSelf() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	self, _ = filepath.EvalSymlinks(self)
	dst := stableExePath()
	if same, _ := filepath.Abs(self); same == dst {
		return dst, nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	src, err := os.Open(self)
	if err != nil {
		return "", err
	}
	defer src.Close()
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, src); err != nil {
		out.Close()
		return "", err
	}
	if err := out.Close(); err != nil {
		return "", err
	}
	return dst, os.Rename(tmp, dst)
}
