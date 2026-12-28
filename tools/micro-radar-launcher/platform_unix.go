//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
