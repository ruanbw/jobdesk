package update

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"bossapp/internal/store"
)

func TestBuildManifestSignsDigest(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	artifact := filepath.Join(dir, "boss_0.2.0_darwin_x86_64.zip")
	payload := []byte("fake zip payload")
	if err := os.WriteFile(artifact, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	raw, err := BuildManifest("0.2.0", "测试", "https://example.test/download", []Artifact{
		{Platform: "darwin", Arch: "amd64", File: artifact},
	}, priv)
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	var parsed manifest
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Version != "0.2.0" || len(parsed.Artifacts) != 1 {
		t.Fatalf("清单结构不对: %+v", parsed)
	}

	art := parsed.Artifacts[0]
	if art.URL != "https://example.test/download/boss_0.2.0_darwin_x86_64.zip" {
		t.Errorf("url = %q", art.URL)
	}
	if art.Size != int64(len(payload)) {
		t.Errorf("size = %d", art.Size)
	}

	digest, err := base64.StdEncoding.DecodeString(art.Digest)
	if err != nil {
		t.Fatal(err)
	}
	want := sha256.Sum256(payload)
	if string(digest) != string(want[:]) {
		t.Error("digest 与文件内容不符")
	}

	sig, err := base64.StdEncoding.DecodeString(art.Signature)
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(pub, digest, sig) {
		t.Error("签名校验失败（签名对象应是 sha256 digest）")
	}

	// 篡改文件后，旧签名必须对不上
	tampered := sha256.Sum256([]byte("tampered payload"))
	if ed25519.Verify(pub, tampered[:], sig) {
		t.Error("篡改后的 digest 竟然验签通过")
	}
}

func TestCheckAgainstManifest(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	artifact := filepath.Join(dir, "boss_0.2.0_darwin_amd64.zip")
	if err := os.WriteFile(artifact, []byte("payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	manifestJSON, err := BuildManifest("0.2.0", "修复若干问题", "", []Artifact{
		{Platform: "darwin", Arch: "amd64", File: artifact},
		{Platform: "darwin", Arch: "arm64", File: artifact},
	}, priv)
	if err != nil {
		t.Fatal(err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(manifestJSON)
	}))
	defer server.Close()

	service, err := New("0.1.0", server.URL, "", func(string, any) {}, nil)
	if err != nil {
		t.Fatalf("new: %v", err)
	}
	info, err := service.Check(context.Background())
	if err != nil {
		t.Fatalf("check: %v", err)
	}
	if !info.Available || info.Latest != "0.2.0" {
		t.Errorf("应发现 0.2.0，得到 %+v", info)
	}
	if info.Notes != "修复若干问题" {
		t.Errorf("notes = %q", info.Notes)
	}

	upToDate, err := New("0.2.0", server.URL, "", func(string, any) {}, nil)
	if err != nil {
		t.Fatal(err)
	}
	same, err := upToDate.Check(context.Background())
	if err != nil {
		t.Fatalf("check same: %v", err)
	}
	if same.Available {
		t.Errorf("同版本不该提示更新: %+v", same)
	}
}

func TestSettingsRoundTrip(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 默认值
	def := LoadSettings(st)
	if !def.AutoCheck || def.AutoDownload || def.IntervalHours != 6 {
		t.Errorf("默认设置不对: %+v", def)
	}

	want := Settings{AutoCheck: false, AutoDownload: true, IntervalHours: 24}
	if err := SaveSettings(st, want); err != nil {
		t.Fatalf("save: %v", err)
	}
	got := LoadSettings(st)
	if got != want {
		t.Errorf("读回 = %+v, want %+v", got, want)
	}

	// 频率越界要收敛
	if err := SaveSettings(st, Settings{AutoCheck: true, IntervalHours: 9999}); err != nil {
		t.Fatal(err)
	}
	if got := LoadSettings(st).IntervalHours; got != 168 {
		t.Errorf("上限应收到 168，得到 %d", got)
	}
	if err := SaveSettings(st, Settings{AutoCheck: true, IntervalHours: 0}); err != nil {
		t.Fatal(err)
	}
	if got := LoadSettings(st).Interval(); got != time.Hour {
		t.Errorf("下限应为 1 小时，得到 %v", got)
	}
}
