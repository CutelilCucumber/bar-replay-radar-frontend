//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func springBinary(headless bool) string {
	if headless {
		return "spring-headless"
	}
	return "spring"
}

// BAR's launcher (AppImage) uses $XDG_STATE_HOME/Beyond All Reason, falling back to an
// older ~/Documents/Beyond All Reason if that exists (spring-launcher src/write_path.js).
func defaultDataDirs() []string {
	home, _ := os.UserHomeDir()
	var dirs []string
	if xdg := os.Getenv("XDG_STATE_HOME"); xdg != "" {
		dirs = append(dirs, filepath.Join(xdg, "Beyond All Reason"))
	}
	return append(dirs,
		filepath.Join(home, ".local", "state", "Beyond All Reason"),
		filepath.Join(home, "Documents", "Beyond All Reason"),
	)
}

func stableExePath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "bin", "micro-radar-launcher")
}

const desktopFile = "replay-radar-micro-radar.desktop"

func applicationsDir() string {
	if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
		return filepath.Join(xdg, "applications")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "share", "applications")
}

// Registers barradar:// with the desktop (freedesktop x-scheme-handler).
func registerScheme(exe string) error {
	dir := applicationsDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	entry := fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=Replay Radar Micro Radar launcher
Comment=Opens Beyond All Reason replays at a Micro Radar unit
Exec="%s" %%u
Terminal=true
NoDisplay=true
MimeType=x-scheme-handler/%s;
`, exe, scheme)
	if err := os.WriteFile(filepath.Join(dir, desktopFile), []byte(entry), 0o644); err != nil {
		return err
	}
	if out, err := exec.Command("xdg-mime", "default", desktopFile, "x-scheme-handler/"+scheme).CombinedOutput(); err != nil {
		return fmt.Errorf("xdg-mime: %v: %s", err, out)
	}
	_ = exec.Command("update-desktop-database", dir).Run()
	return nil
}

func unregisterScheme() error {
	return os.Remove(filepath.Join(applicationsDir(), desktopFile))
}

// notifyError surfaces a failure when there's no terminal to show it in.
func notifyError(msg string) {
	_ = exec.Command("notify-send", "-a", "Micro Radar", "Micro Radar launcher", msg).Run()
}

// detach starts BAR in its own session so it outlives this process.
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

// runningBAR lists BAR lobby / engine processes (Linux; empty elsewhere).
func runningBAR() []string {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	self := os.Getpid()
	var out []string
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == self {
			continue
		}
		raw, err := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline"))
		if err != nil || len(raw) == 0 {
			continue
		}
		args := strings.Split(strings.TrimRight(string(raw), "\x00"), "\x00")
		base := filepath.Base(args[0])
		switch {
		case base == "spring" || base == "spring-headless" || base == "spring-dedicated" || base == "recoil-main",
			strings.Contains(args[0], "Beyond-All-Reason"):
			cmd := strings.Join(args, " ")
			if len(cmd) > 200 {
				cmd = cmd[:200] + "..."
			}
			out = append(out, fmt.Sprintf("pid %d: %s", pid, cmd))
		}
	}
	return out
}

func memoryInfo() string {
	raw, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return ""
	}
	kv := map[string]int{}
	for _, line := range strings.Split(string(raw), "\n") {
		var key string
		var kb int
		if n, _ := fmt.Sscanf(line, "%s %d", &key, &kb); n == 2 {
			kv[strings.TrimSuffix(key, ":")] = kb
		}
	}
	gb := func(k string) float64 { return float64(kv[k]) / 1024 / 1024 }
	return fmt.Sprintf("%.1f GB available of %.1f GB, swap %.1f GB free of %.1f GB",
		gb("MemAvailable"), gb("MemTotal"), gb("SwapFree"), gb("SwapTotal"))
}
