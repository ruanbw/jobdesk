package appcfg

import (
	"os"
	"testing"
)

func TestWindowStateRoundTrip(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	if got := ps.LoadWindowState(); got != (WindowState{}) {
		t.Fatalf("没存过时应返回零值，实际 %+v", got)
	}

	saved := WindowState{Width: 1180, Height: 820, X: 120, Y: 60, Maximised: true}
	if err := ps.SaveWindowState(saved); err != nil {
		t.Fatalf("SaveWindowState: %v", err)
	}

	// 窗口几何单独一个文件：settings.json 整份重写不该把它冲掉
	if err := ps.SaveSettings(Settings{Theme: "dark"}); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}

	if got := ps.LoadWindowState(); got != saved {
		t.Fatalf("LoadWindowState = %+v，期望 %+v", got, saved)
	}
	if ps.Paths().WindowState == ps.Paths().Settings {
		t.Fatal("窗口几何不应写进 settings.json")
	}
}

func TestLoadWindowStateFallsBackOnBrokenFile(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	if err := os.WriteFile(ps.Paths().WindowState, []byte(`{"width":1180,`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := ps.LoadWindowState(); got != (WindowState{}) {
		t.Fatalf("损坏的文件应回退零值（再按屏幕自适应），实际 %+v", got)
	}

	// 尺寸为 0 的记录没意义，一样当没存过
	if err := os.WriteFile(ps.Paths().WindowState, []byte(`{"width":0,"height":0,"x":10,"y":10}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := ps.LoadWindowState(); got != (WindowState{}) {
		t.Fatalf("零尺寸应回退零值，实际 %+v", got)
	}
}
