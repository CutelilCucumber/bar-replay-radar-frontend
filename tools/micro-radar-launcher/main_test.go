package main

import (
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
	"time"
)

func TestParseWatchURL(t *testing.T) {
	o, err := parseWatchURL("barradar://watch?match=0824166b790d74bfb2255f79b042d651&unit=31771&created=2249&completed=2801&label=Graverobber+%2331771+%28PRO_Jamerz%29")
	if err != nil {
		t.Fatal(err)
	}
	want := watchOpts{matchID: "0824166b790d74bfb2255f79b042d651", unitID: 31771, created: 2249, completed: 2801, lead: 5, label: "Graverobber #31771 (PRO_Jamerz)"}
	if !reflect.DeepEqual(o, want) {
		t.Fatalf("got %+v\nwant %+v", o, want)
	}

	o, err = parseWatchURL("barradar://watch?match=x&unit=1&frame=900&lead=0&pause=0&chase=0")
	if err != nil || o.frame != 900 || o.lead != 0 || !o.noPause || !o.noChase {
		t.Fatalf("got %+v, %v", o, err)
	}

	if _, err := parseWatchURL("barradar://delete?match=x"); err == nil {
		t.Fatal("expected unsupported action error")
	}
}

func TestSkipFrame(t *testing.T) {
	cases := []struct {
		name string
		o    watchOpts
		want int
	}{
		{"lead before rollout", watchOpts{created: 2249, completed: 2801, lead: 5}, 2651},
		{"never before construction starts", watchOpts{created: 2700, completed: 2801, lead: 5}, 2701},
		{"commander spawned at frame 0", watchOpts{created: 0, completed: 0, lead: 5}, 1},
		{"explicit frame wins", watchOpts{frame: 1234, completed: 9000, lead: 5}, 1234},
	}
	for _, c := range cases {
		if got := c.o.skipFrame(); got != c.want {
			t.Errorf("%s: got %d want %d", c.name, got, c.want)
		}
	}
}

func TestLuaQuote(t *testing.T) {
	cases := map[string]string{
		`plain`:            `"plain"`,
		`say "hi" \o/`:     `"say \"hi\" \\o/"`,
		"line\nbreak\x01":  `"line\nbreak\001"`,
		"[DmE]Aslan · ünï": `"[DmE]Aslan · ünï"`, // UTF-8 passes through untouched
	}
	for in, want := range cases {
		if got := luaQuote(in); got != want {
			t.Errorf("luaQuote(%q) = %s, want %s", in, got, want)
		}
	}
}

func TestEngineDirNames(t *testing.T) {
	if got := engineDirNames("2026.09.03")[0]; got != "recoil_2026.09.03" {
		t.Errorf("got %s", got)
	}
	names := engineDirNames("2025.01.6")
	found := false
	for _, n := range names {
		if n == "rel2501.2025.01.6" {
			found = true
		}
	}
	if !found {
		t.Errorf("2025.01 naming missing from %v", names)
	}
}

func TestContentDetection(t *testing.T) {
	dir := t.TempDir()
	mustWrite := func(rel, content string) {
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite("maps/entrenched_plains_v2.sd7", "")
	if !mapInstalled(dir, "Entrenched_Plains_V2") || mapInstalled(dir, "Isidis crack 1.1") {
		t.Error("map detection")
	}
	if !looksLikeDataDir(dir) == true {
		// maps/ alone isn't a marker; add one
	}
	mustWrite("engine/recoil_2026.09.03/"+springBinary(false), "")
	if !looksLikeDataDir(dir) || findEngine(dir, "2026.09.03") == "" || findEngine(dir, "2026.11.13") != "" {
		t.Error("engine detection")
	}
}

func writeGzip(t *testing.T, p string, payload []byte) {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(payload)
	zw.Close()
	if err := os.WriteFile(p, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestCheckDemo(t *testing.T) {
	dir := t.TempDir()
	payload := bytes.Repeat([]byte("demo frame data "), 5000)
	good := filepath.Join(dir, "good.sdfz")
	writeGzip(t, good, payload)
	st, _ := os.Stat(good)

	orig := remoteSize
	defer func() { remoteSize = orig }()

	remoteSize = func(string) int64 { return st.Size() }
	if ok, rep := checkDemo(good, "good.sdfz"); !ok {
		t.Errorf("intact replay reported damaged: %s", rep)
	}
	remoteSize = func(string) int64 { return 0 } // server unreachable: judge by gzip alone
	if ok, rep := checkDemo(good, "good.sdfz"); !ok {
		t.Errorf("intact replay reported damaged without server size: %s", rep)
	}
	remoteSize = func(string) int64 { return st.Size() + 10 }
	if ok, _ := checkDemo(good, "good.sdfz"); ok {
		t.Error("size mismatch not detected")
	}

	raw, _ := os.ReadFile(good)
	cut := filepath.Join(dir, "cut.sdfz")
	os.WriteFile(cut, raw[:len(raw)/2], 0o644)
	remoteSize = func(string) int64 { return 0 }
	if ok, rep := checkDemo(cut, "cut.sdfz"); ok {
		t.Errorf("truncated replay passed: %s", rep)
	}
	empty := filepath.Join(dir, "empty.sdfz")
	os.WriteFile(empty, nil, 0o644)
	if ok, _ := checkDemo(empty, "empty.sdfz"); ok {
		t.Error("empty replay passed")
	}
}

func TestRunDirsAndSessionLogs(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache) // os.UserCacheDir on Linux
	t.Setenv("HOME", cache)           // and on macOS
	if runtime.GOOS == "windows" {
		t.Skip("UserCacheDir comes from %LocalAppData%")
	}
	data := t.TempDir()
	os.MkdirAll(filepath.Join(data, "LuaUI", "Config"), 0o755)

	prev := newRunDir()
	if prev == "" {
		t.Fatal("no run dir")
	}
	os.WriteFile(filepath.Join(prev, "target.lua"), []byte(`return { gameID = "AB12cd", unitID = 1 }`), 0o644)
	later := time.Now().Add(2 * time.Second)
	writeLogs := func(content string) {
		for _, f := range []string{"infolog.txt", filepath.FromSlash(widgetLogRel)} {
			p := filepath.Join(data, f)
			os.WriteFile(p, []byte(content), 0o644)
			os.Chtimes(p, later, later)
		}
	}
	// a normal game played after the replay overwrote the logs: not this run's
	writeLogs("[Micro Radar] not a replay")
	if got := collectSessionLogs(data, ""); got != "" {
		t.Fatalf("another session's logs were filed under %q", got)
	}
	// the BAR session launched by `prev` writes its logs afterwards
	writeLogs("[Micro Radar] target: match=ab12cd")
	time.Sleep(1100 * time.Millisecond) // next run gets a later name
	cur := newRunDir()
	if got := collectSessionLogs(data, cur); got != prev {
		t.Fatalf("logs saved into %q, want previous run %q", got, prev)
	}
	for _, f := range []string{"infolog.txt", "widget.log"} {
		if !fileExists(filepath.Join(prev, f)) {
			t.Errorf("%s not saved", f)
		}
	}
	if fileExists(filepath.Join(cur, "infolog.txt")) {
		t.Error("logs copied into the current run")
	}

	// logs older than the newest other run belong to an earlier session: don't attribute them
	old := time.Now().Add(-time.Hour)
	os.Chtimes(filepath.Join(data, "infolog.txt"), old, old)
	os.Chtimes(filepath.Join(data, filepath.FromSlash(widgetLogRel)), old, old)
	if got := collectSessionLogs(data, ""); got != "" {
		t.Errorf("stale logs attributed to %q", got)
	}

	for i := 0; i < runsKept+3; i++ {
		newRunDir()
	}
	if n := len(listRuns()); n > runsKept {
		t.Errorf("%d run folders kept, want at most %d", n, runsKept)
	}
}
