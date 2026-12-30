//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func springBinary(headless bool) string {
	if headless {
		return "spring-headless.exe"
	}
	return "spring.exe"
}

// BAR's launcher installs to %LOCALAPPDATA%\Programs\Beyond-All-Reason by default and
// keeps its data in <install>\data (spring-launcher src/write_path.js).
func defaultDataDirs() []string {
	var dirs []string
	for _, base := range []string{os.Getenv("LOCALAPPDATA") + `\Programs`, os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)")} {
		if base != "" && base != `\Programs` {
			dirs = append(dirs, filepath.Join(base, "Beyond-All-Reason", "data"))
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "Documents", "Beyond All Reason"))
	}
	return dirs
}

func stableExePath() string {
	return filepath.Join(os.Getenv("LOCALAPPDATA"), "ReplayRadar", "micro-radar-launcher.exe")
}

// Per-user URL protocol registration (HKCU, no admin needed).
func registerScheme(exe string) error {
	key := `HKCU\Software\Classes\` + scheme
	cmds := [][]string{
		{"add", key, "/ve", "/d", "URL:Replay Radar Micro Radar", "/f"},
		{"add", key, "/v", "URL Protocol", "/d", "", "/f"},
		{"add", key + `\DefaultIcon`, "/ve", "/d", exe + ",0", "/f"},
		{"add", key + `\shell\open\command`, "/ve", "/d", `"` + exe + `" "%1"`, "/f"},
	}
	for _, args := range cmds {
		if out, err := exec.Command("reg", args...).CombinedOutput(); err != nil {
			return &regError{string(out), err}
		}
	}
	return nil
}

func unregisterScheme() error {
	out, err := exec.Command("reg", "delete", `HKCU\Software\Classes\`+scheme, "/f").CombinedOutput()
	if err != nil {
		return &regError{string(out), err}
	}
	return nil
}

type regError struct {
	out string
	err error
}

func (e *regError) Error() string { return e.err.Error() + ": " + e.out }

// notifyError: link launches on Windows always have a console, which stays open on
// errors, so there's nothing extra to do.
func notifyError(string) {}

// detach starts BAR without tying it to this console window.
func detach(cmd *exec.Cmd) {
	const createNewProcessGroup = 0x00000200
	const detachedProcess = 0x00000008
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNewProcessGroup | detachedProcess}
}

// runningBAR lists BAR lobby / engine processes.
func runningBAR() []string {
	out, err := exec.Command("tasklist", "/FO", "CSV", "/NH").Output()
	if err != nil {
		return nil
	}
	var procs []string
	for _, line := range strings.Split(string(out), "\n") {
		l := strings.ToLower(line)
		if strings.HasPrefix(l, `"spring.exe"`) || strings.HasPrefix(l, `"spring-headless.exe"`) ||
			strings.HasPrefix(l, `"beyond-all-reason.exe"`) {
			procs = append(procs, strings.TrimSpace(line))
		}
	}
	return procs
}

func memoryInfo() string { return "" }
