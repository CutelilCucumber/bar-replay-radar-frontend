package main

// Diagnostics: every launch gets its own folder under <cache>/replay-radar/runs/ with
//
//	launcher.log  what the launcher did (also copied to <cache>/replay-radar/launcher.log)
//	target.lua    the jump target handed to the widget
//	engine.log    BAR's console output for that session (GUI launches)
//	infolog.txt   BAR's infolog, saved on the NEXT launch (BAR overwrites it each start)
//	widget.log    the widget's own log (flushed line by line), saved the same way
//
// `micro-radar-launcher logs` saves the last session's infolog/widget log right away.

import (
	"compress/gzip"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	runsKept      = 20
	runTimeLayout = "20060102-150405"
	widgetLogRel  = "LuaUI/Config/micro_radar_log.txt"
)

// runDir is this launch's diagnostics folder ("" if it couldn't be created).
var runDir string

func runsRoot() string {
	dir, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "replay-radar", "runs")
}

// newRunDir creates this launch's folder and prunes old ones.
func newRunDir() string {
	root := runsRoot()
	if root == "" {
		return ""
	}
	name := time.Now().Format(runTimeLayout)
	p := filepath.Join(root, name)
	for i := 2; fileExists(p); i++ { // two launches in the same second
		p = filepath.Join(root, fmt.Sprintf("%s-%d", name, i))
	}
	if os.MkdirAll(p, 0o755) != nil {
		return ""
	}
	runs := listRuns()
	for len(runs) > runsKept {
		os.RemoveAll(filepath.Join(root, runs[0]))
		runs = runs[1:]
	}
	return p
}

// listRuns returns run folder names, oldest first.
func listRuns() []string {
	entries, _ := os.ReadDir(runsRoot())
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names) // timestamp names sort chronologically
	return names
}

func runStart(name string) time.Time {
	t, err := time.ParseInLocation(runTimeLayout, name[:min(len(name), len(runTimeLayout))], time.Local)
	if err != nil {
		return time.Time{}
	}
	return t
}

// collectSessionLogs copies BAR's infolog and the widget log into the newest run folder
// other than `except`, if they belong to the BAR session it launched: written after the
// run started, and mentioning its match id (the widget logs it), so a game played in
// between isn't filed under the replay. Returns the folder, or "" if nothing was saved.
func collectSessionLogs(dataDir, except string) string {
	runs := listRuns()
	for i := len(runs) - 1; i >= 0; i-- {
		dir := filepath.Join(runsRoot(), runs[i])
		if dir == except {
			continue
		}
		start := runStart(runs[i])
		matchID := runMatchID(dir)
		saved := false
		for _, f := range []struct{ src, dst string }{
			{filepath.Join(dataDir, "infolog.txt"), "infolog.txt"},
			{filepath.Join(dataDir, filepath.FromSlash(widgetLogRel)), "widget.log"},
		} {
			st, err := os.Stat(f.src)
			if err != nil || st.ModTime().Before(start) {
				continue
			}
			if matchID != "" {
				if content, err := os.ReadFile(f.src); err != nil || !strings.Contains(strings.ToLower(string(content)), matchID) {
					continue
				}
			}
			if copyFile(f.src, filepath.Join(dir, f.dst)) == nil {
				saved = true
			}
		}
		if saved {
			return dir
		}
		return ""
	}
	return ""
}

var gameIDLine = regexp.MustCompile(`gameID = "([0-9a-fA-F]+)"`)

// runMatchID reads the match id from the run's copy of the target file.
func runMatchID(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, "target.lua"))
	if err != nil {
		return ""
	}
	if m := gameIDLine.FindSubmatch(raw); m != nil {
		return strings.ToLower(string(m[1]))
	}
	return ""
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return err
}

// checkDemo reports whether a downloaded replay is intact: it must gunzip cleanly and
// (when the server answers) be exactly as large as the server's copy.
func checkDemo(demoPath, fileName string) (ok bool, report string) {
	st, err := os.Stat(demoPath)
	if err != nil {
		return false, err.Error()
	}
	report = fmt.Sprintf("%d bytes, modified %s", st.Size(), st.ModTime().Format("2006-01-02 15:04"))
	ok = true
	if f, err := os.Open(demoPath); err == nil {
		zr, zerr := gzip.NewReader(f)
		if zerr == nil {
			n, cerr := io.Copy(io.Discard, zr)
			if cerr != nil {
				ok, report = false, report+fmt.Sprintf(", gzip BROKEN after %d bytes: %v", n, cerr)
			} else {
				report += fmt.Sprintf(", gzip ok (%d bytes unpacked)", n)
			}
		} else {
			ok, report = false, report+", not a gzip file: "+zerr.Error()
		}
		f.Close()
	}
	if remote := remoteSize(fileName); remote > 0 {
		if remote != st.Size() {
			ok = false
			report += fmt.Sprintf(", server copy is %d bytes (MISMATCH)", remote)
		} else {
			report += ", matches server copy"
		}
	}
	return ok, report
}

// remoteSize is the server copy's size in bytes, 0 if unknown (a var so tests can stub it).
var remoteSize = func(fileName string) int64 {
	req, err := http.NewRequest("HEAD", replayStorage+url.PathEscape(fileName), nil)
	if err != nil {
		return 0
	}
	req.Header.Set("User-Agent", userAgent)
	res, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return 0
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0
	}
	return res.ContentLength
}

// printEnvironment logs things that could make a launch misbehave.
func printEnvironment() {
	if procs := runningBAR(); len(procs) > 0 {
		fmt.Println("Already running:")
		for _, p := range procs {
			fmt.Println("  ", p)
		}
	} else {
		fmt.Println("No other BAR/engine processes running")
	}
	if mem := memoryInfo(); mem != "" {
		fmt.Println("Memory:", mem)
	}
}

func runLogs(args []string) error {
	fs := flag.NewFlagSet("logs", flag.ContinueOnError)
	dataFlag := fs.String("data", "", "BAR data folder")
	if err := fs.Parse(args); err != nil {
		return err
	}
	dataDir, err := resolveDataDir(*dataFlag)
	if err != nil {
		return err
	}
	if dir := collectSessionLogs(dataDir, ""); dir != "" {
		fmt.Println("Saved the last BAR session's logs into", dir)
	}
	runs := listRuns()
	if len(runs) == 0 {
		fmt.Println("No launches recorded yet in", runsRoot())
		return nil
	}
	for _, r := range runs[max(0, len(runs)-5):] {
		dir := filepath.Join(runsRoot(), r)
		entries, _ := os.ReadDir(dir)
		var files []string
		for _, e := range entries {
			files = append(files, e.Name())
		}
		fmt.Printf("%s  %s\n", dir, strings.Join(files, " "))
	}
	return nil
}
