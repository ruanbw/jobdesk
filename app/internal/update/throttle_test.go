package update

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// withTempAppDir 把状态文件目录换成临时目录，返回恢复函数。
func withTempAppDir(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	prev := appDir
	appDir = func() (string, error) { return dir, nil }
	t.Cleanup(func() { appDir = prev })
}

func TestFetchOpen(t *testing.T) {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	cases := []struct {
		name string
		last time.Time
		want bool
	}{
		{"从没自动下过", time.Time{}, true},
		{"刚下过", now.Add(-time.Hour), false},
		{"差一分钟满 24 小时", now.Add(-FetchEvery + time.Minute), false},
		{"满 24 小时", now.Add(-FetchEvery), true},
		{"记录来自未来（时钟被回调过）", now.Add(48 * time.Hour), true},
	}
	for _, c := range cases {
		if got := FetchOpen(c.last, now); got != c.want {
			t.Errorf("%s: FetchOpen = %v, 想要 %v", c.name, got, c.want)
		}
	}
}

func TestFetchedAtRoundTrip(t *testing.T) {
	withTempAppDir(t)

	if !FetchedAt().IsZero() {
		t.Fatal("没有记录时应当是零值")
	}
	at := time.Now().Add(-3 * time.Hour).UTC().Truncate(time.Second)
	NoteFetched(at)
	if got := FetchedAt(); !got.Equal(at) {
		t.Errorf("FetchedAt = %v, 想要 %v", got, at)
	}
	// 读不出来的记录按“没下过”处理，不能让更新永远被挡住
	p, err := fetchedPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("{不是 json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !FetchedAt().IsZero() {
		t.Error("坏掉的记录应当按零值处理")
	}
}

func TestBlockedRoundTrip(t *testing.T) {
	withTempAppDir(t)

	if b := ReadBlocked("0.1.0"); b != nil {
		t.Fatalf("没有记录时应当返回 nil: %+v", b)
	}

	NoteBlocked("0.2.0", "签名不符")
	b := ReadBlocked("0.1.0")
	if b == nil || b.Version != "0.2.0" || b.Reason != "签名不符" {
		t.Fatalf("记录不对: %+v", b)
	}

	// current 追平之后记录作废，并且文件要清掉（否则会把下一个版本也挡掉）
	if b := ReadBlocked("0.2.0"); b != nil {
		t.Errorf("current 追平后应当作废，得到 %+v", b)
	}
	if p, err := blockedPath(); err == nil {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Error("作废的记录文件应当被删掉")
		}
	}

	NoteBlocked("0.2.0", "目录不可写")
	ClearBlocked()
	if b := ReadBlocked("0.1.0"); b != nil {
		t.Errorf("ClearBlocked 之后应当为 nil，得到 %+v", b)
	}
}

func TestNewerVersion(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"0.2.0", "0.1.0", true},
		{"0.1.0", "0.2.0", false},
		{"0.1.0", "0.1.0", false},
		{"0.1.10", "0.1.9", true},
		{"0.2.0-beta.1", "0.2.0", false},
		{"0.2.0", "0.2.0-beta.1", true},
		{"不是版本", "0.1.0", false},
	}
	for _, c := range cases {
		if got := newerVersion(c.a, c.b); got != c.want {
			t.Errorf("newerVersion(%q, %q) = %v, 想要 %v", c.a, c.b, got, c.want)
		}
	}
}

func TestCheckReportsBlocked(t *testing.T) {
	withTempAppDir(t)

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	artifact := filepath.Join(t.TempDir(), "jobdesk_0.2.0_darwin_arm64.zip")
	if err := os.WriteFile(artifact, []byte("payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	raw, err := BuildManifest(ManifestOptions{Version: "0.2.0"}, []Artifact{
		{Platform: "darwin", Arch: "amd64", File: artifact},
		{Platform: "darwin", Arch: "arm64", File: artifact},
	}, priv)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(raw)
	}))
	defer server.Close()

	service, err := New("0.1.0", server.URL, base64.StdEncoding.EncodeToString(pub), func(string, any) {}, nil)
	if err != nil {
		t.Fatal(err)
	}

	// 没有记录：只是“有新版”
	info, err := service.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !info.Available || info.Blocked != "" {
		t.Fatalf("首次检查不该带阻断信息: %+v", info)
	}

	// 记下这个版本装不上之后，检查结果要带上原因（界面据此说“装不上”，而不是“已是最新”）
	NoteBlocked("0.2.0", "签名不符")
	info, err = service.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if info.Blocked != "签名不符" {
		t.Errorf("blocked = %q，想要「签名不符」", info.Blocked)
	}
	if b := service.Blocked(); b == nil || b.Version != "0.2.0" {
		t.Errorf("service.Blocked() = %+v", b)
	}
	service.Retry()
	if b := service.Blocked(); b != nil {
		t.Errorf("Retry 之后应为 nil，得到 %+v", b)
	}
}
