package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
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
