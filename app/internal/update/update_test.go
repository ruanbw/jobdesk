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
)

func TestBuildManifestSignsDigest(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	artifact := filepath.Join(dir, "jobdesk_0.2.0_darwin_x86_64.zip")
	payload := []byte("fake zip payload")
	if err := os.WriteFile(artifact, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	raw, err := BuildManifest(ManifestOptions{
		Version:        "0.2.0",
		Notes:          "测试",
		BaseURL:        "https://example.test/download",
		RuntimeVersion: "bun1.4.5+pi1.8.0",
		Mirrors:        []string{"https://ghfast.top/"},
	}, []Artifact{
		{Platform: "darwin", Arch: "amd64", File: artifact},
		{Platform: "windows", Arch: "amd64", File: artifact},
	}, priv)
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	var parsed manifest
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Version != "0.2.0" || len(parsed.Artifacts) != 2 {
		t.Fatalf("清单结构不对: %+v", parsed)
	}
	if parsed.RuntimeVersion != "bun1.4.5+pi1.8.0" {
		t.Errorf("runtimeVersion = %q", parsed.RuntimeVersion)
	}

	art := parsed.Artifacts[0]
	if art.URL != "https://example.test/download/jobdesk_0.2.0_darwin_x86_64.zip" {
		t.Errorf("url = %q", art.URL)
	}
	if art.Size != int64(len(payload)) {
		t.Errorf("size = %d", art.Size)
	}
	if len(art.Mirrors) != 1 || art.Mirrors[0] != "https://ghfast.top/" {
		t.Errorf("mirrors = %v", art.Mirrors)
	}
	if parsed.Artifacts[1].Platform != "windows" {
		t.Errorf("Windows 产物没进清单: %+v", parsed.Artifacts[1])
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
	artifact := filepath.Join(dir, "jobdesk_0.2.0_darwin_amd64.zip")
	if err := os.WriteFile(artifact, []byte("payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	manifestJSON, err := BuildManifest(ManifestOptions{Version: "0.2.0", Notes: "修复若干问题"}, []Artifact{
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
