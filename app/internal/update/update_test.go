package update

import (
	"archive/zip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// testPubKeyB64 生成一对测试密钥并返回公钥的 base64（New 现在拒绝空公钥）。
func testPubKeyB64(t *testing.T) string {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(pub)
}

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
	runtimeZip := filepath.Join(dir, "runtime_0.2.0_darwin_arm64.zip")
	if err := os.WriteFile(runtimeZip, []byte("fake runtime"), 0o644); err != nil {
		t.Fatal(err)
	}

	raw, err := BuildManifest(ManifestOptions{
		Version:          "0.2.0",
		Notes:            "测试",
		BaseURL:          "https://example.test/download",
		RuntimeVersion:   "bun1.4.5+pi1.8.0",
		RuntimeArtifacts: []Artifact{{Platform: "darwin", Arch: "arm64", File: runtimeZip}},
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

	// 运行时段：版本标识 + 每平台每架构一份，与应用产物同一套签名
	if parsed.Runtime == nil || parsed.Runtime.Version != "bun1.4.5+pi1.8.0" {
		t.Fatalf("运行时段不对: %+v", parsed.Runtime)
	}
	if len(parsed.Runtime.Artifacts) != 1 || parsed.Runtime.Artifacts[0].Arch != "arm64" {
		t.Fatalf("运行时产物不对: %+v", parsed.Runtime.Artifacts)
	}

	art := parsed.Artifacts[0]
	if art.URL != "https://example.test/download/jobdesk_0.2.0_darwin_x86_64.zip" {
		t.Errorf("url = %q", art.URL)
	}
	if art.Size != int64(len(payload)) {
		t.Errorf("size = %d", art.Size)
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

	service, err := New("0.1.0", server.URL, base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey)), func(string, any) {}, nil)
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

	upToDate, err := New("0.2.0", server.URL, base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey)), func(string, any) {}, nil)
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

// ── 以下为运行时代码的测试，原 internal/update/runtime_test.go ──

// bunName 是运行时里 bun 可执行文件的名字（与 runtime.go 的约定一致）。
func bunName() string {
	if runtime.GOOS == "windows" {
		return "bun.exe"
	}
	return "bun"
}

// makeRuntimeZip 造一份 runtime/<bun> + runtime/pi/package.json 的 zip。
func makeRuntimeZip(t *testing.T, dir, bunContent string, extra map[string]string) string {
	t.Helper()
	p := filepath.Join(dir, "runtime.zip")
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	add := func(name, body string) {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	add("runtime/"+bunName(), bunContent)
	add("runtime/pi/package.json", `{"version":"1.8.0"}`)
	for name, body := range extra {
		add(name, body)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return p
}

// runtimeManifest 生成一份只含 runtime 段的清单，并对 digest 签名。
func runtimeManifest(t *testing.T, version, url, file string, key ed25519.PrivateKey) []byte {
	t.Helper()
	size, digest, err := hashFile(file)
	if err != nil {
		t.Fatal(err)
	}
	doc := manifest{
		SchemaVersion: 1,
		Version:       "0.2.0",
		Runtime: &manifestRuntime{
			Version: version,
			Artifacts: []manifestArtifact{{
				URL:           url,
				Filename:      filepath.Base(file),
				Filetype:      "zip",
				Size:          size,
				Platform:      runtime.GOOS,
				Arch:          runtime.GOARCH,
				DigestAlgo:    "sha256",
				Digest:        base64.StdEncoding.EncodeToString(digest[:]),
				SignatureAlgo: "ed25519",
				Signature:     base64.StdEncoding.EncodeToString(ed25519.Sign(key, digest[:])),
			}},
		},
	}
	canonical, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	doc.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, canonical))
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// seedRuntime 造一个“已装好”的运行时目录。
func seedRuntime(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "runtime")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, bunName()), []byte("old bun"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, runtimeVersionFile), []byte("bun0.0.1+pi0.0.1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestEnsureRuntimeSkipsSameVersion(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := seedRuntime(t)
	const version = "bun1.4.5+pi1.8.0"
	if err := os.WriteFile(filepath.Join(dir, runtimeVersionFile), []byte(version+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	downloads := 0
	archive := makeRuntimeZip(t, t.TempDir(), "same bun", nil)
	var base string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/runtime.zip") {
			downloads++
		}
		w.Write(runtimeManifest(t, version, base+"/runtime.zip", archive, priv))
	}))
	defer server.Close()
	base = server.URL

	got, err := EnsureRuntime(context.Background(), server.URL, pub, dir)
	if err != nil {
		t.Fatal(err)
	}
	if got != version {
		t.Errorf("返回版本 = %q，想要 %q", got, version)
	}
	if downloads != 0 {
		t.Errorf("版本一致时不该下载，实际下载了 %d 次", downloads)
	}
}

func TestEnsureRuntimeInstalls(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := seedRuntime(t)
	const version = "bun1.4.5+pi1.8.0"

	archive := makeRuntimeZip(t, t.TempDir(), "new bun", nil)
	var base string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/latest.json"):
			w.Write(runtimeManifest(t, version, base+"/runtime.zip", archive, priv))
		case strings.HasSuffix(r.URL.Path, "/runtime.zip"):
			http.ServeFile(w, r, archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	base = server.URL

	got, err := EnsureRuntime(context.Background(), server.URL+"/latest.json", pub, dir)
	if err != nil {
		t.Fatal(err)
	}
	if got != version {
		t.Errorf("版本 = %q，想要 %q", got, version)
	}

	raw, err := os.ReadFile(filepath.Join(dir, bunName()))
	if err != nil {
		t.Fatalf("新运行时里没有 bun: %v", err)
	}
	if string(raw) != "new bun" {
		t.Errorf("bun 内容 = %q，想要 new bun", raw)
	}
	if v := RuntimeVersionIn(dir); v != version {
		t.Errorf("VERSION = %q，想要 %q", v, version)
	}
	if _, err := os.Stat(filepath.Join(dir, "pi", "package.json")); err != nil {
		t.Errorf("pi 没解出来: %v", err)
	}
	// 临时目录不应残留
	if _, err := os.Stat(dir + ".old"); !os.IsNotExist(err) {
		t.Error("旧的运行时目录应当被清掉")
	}
}

func TestEnsureRuntimeRejectsBadDigest(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := seedRuntime(t)

	archive := makeRuntimeZip(t, t.TempDir(), "new bun", nil)
	var base string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/latest.json"):
			// 清单按“另一个文件”签的摘要：与下载到的字节不符
			other := makeRuntimeZip(t, t.TempDir(), "something else", nil)
			w.Write(runtimeManifest(t, "bun9.9.9+pi9.9.9", base+"/runtime.zip", other, priv))
		case strings.HasSuffix(r.URL.Path, "/runtime.zip"):
			http.ServeFile(w, r, archive)
		}
	}))
	defer server.Close()
	base = server.URL

	if _, err := EnsureRuntime(context.Background(), server.URL+"/latest.json", pub, dir); err == nil {
		t.Fatal("摘要不符时应当报错")
	}
	raw, err := os.ReadFile(filepath.Join(dir, bunName()))
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "old bun" {
		t.Errorf("失败后不该动旧运行时，得到 %q", raw)
	}
}

func TestEnsureRuntimeRejectsBadSignature(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := seedRuntime(t)

	archive := makeRuntimeZip(t, t.TempDir(), "new bun", nil)
	var base string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/latest.json"):
			raw := runtimeManifest(t, "bun1.4.5+pi1.8.0", base+"/runtime.zip", archive, priv)
			var doc manifest
			if err := json.Unmarshal(raw, &doc); err != nil {
				t.Fatal(err)
			}
			// 换掉签名（长度合法但不是这把钥匙签的）
			doc.Runtime.Artifacts[0].Signature = base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize))
			out, _ := json.Marshal(doc)
			w.Write(out)
		case strings.HasSuffix(r.URL.Path, "/runtime.zip"):
			http.ServeFile(w, r, archive)
		}
	}))
	defer server.Close()
	base = server.URL

	if _, err := EnsureRuntime(context.Background(), server.URL+"/latest.json", pub, dir); err == nil {
		t.Fatal("签名无效时应当报错")
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, bunName())); string(raw) != "old bun" {
		t.Error("失败后不该动旧运行时")
	}
}

func TestUnzipRuntimeRejectsTraversal(t *testing.T) {
	dir := t.TempDir()
	archive := makeRuntimeZip(t, dir, "bun", map[string]string{"runtime/../evil.txt": "x"})
	if err := unzipRuntime(archive, filepath.Join(dir, "out")); err == nil {
		t.Fatal("越界路径应当被拒绝")
	}
	if _, err := os.Stat(filepath.Join(dir, "evil.txt")); !os.IsNotExist(err) {
		t.Error("越界文件被写出来了")
	}
}

func TestEnsureRuntimeNeedsInstalledRuntime(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	// 目录里没有 bun（thin 包：没有内置副本可复制）：应去清单自举。
	// 这里清单没有 runtime 段，所以拿不到可装的包、保持现状（不下载、不报错）。
	unsigned := manifest{SchemaVersion: 1, Version: "0.2.0", Artifacts: []manifestArtifact{}}
	canonical, _ := json.MarshalIndent(unsigned, "", "  ")
	unsigned.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, canonical))
	rawManifest, _ := json.Marshal(unsigned)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(rawManifest)
	}))
	defer server.Close()
	dir := filepath.Join(t.TempDir(), "runtime")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	got, err := EnsureRuntime(context.Background(), server.URL+"/latest.json", pub, dir)
	if err != nil {
		t.Fatal(err)
	}
	if got != "" {
		t.Errorf("清单没有 runtime 段时应当什么都不做，得到 %q", got)
	}
}

func TestRuntimeVersionIn(t *testing.T) {
	dir := t.TempDir()
	if v := RuntimeVersionIn(dir); v != "" {
		t.Errorf("没有文件时应当返回空，得到 %q", v)
	}
	if err := os.WriteFile(filepath.Join(dir, runtimeVersionFile), []byte(" bun1.0.0+pi1.0.0 \n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if v := RuntimeVersionIn(dir); v != "bun1.0.0+pi1.0.0" {
		t.Errorf("版本 = %q", v)
	}
}

func TestVerifyArtifact(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("runtime bytes")
	sum := sha256.Sum256(body)
	a := manifestArtifact{
		DigestAlgo:    "sha256",
		Digest:        base64.StdEncoding.EncodeToString(sum[:]),
		SignatureAlgo: "ed25519",
		Signature:     base64.StdEncoding.EncodeToString(ed25519.Sign(priv, sum[:])),
	}
	if err := verifyArtifact(a, sum, pub); err != nil {
		t.Fatalf("合法摘要+签名应当通过: %v", err)
	}
	other := sha256.Sum256([]byte("other"))
	if err := verifyArtifact(a, other, pub); err == nil {
		t.Error("摘要不符应当失败")
	}
	bad := a
	bad.SignatureAlgo = "rsa"
	if err := verifyArtifact(bad, sum, pub); err == nil {
		t.Error("不认识的签名算法应当失败")
	}
}

// 版本地板比对：无数字的「版本」不能绕过/毒化地板；超长数字段不溢出成负数翻转序关系。
func TestCompareRuntimeVersionsEdgeCases(t *testing.T) {
	if got := compareRuntimeVersions("bun999999999", "bun1.2.3"); got <= 0 {
		t.Errorf("大数字段应判更大，得到 %d", got)
	}
	if got := compareRuntimeVersions("nodigits", "bun1.2.3"); got >= 0 {
		t.Errorf("无数字版本应判更老（被地板拒绝），得到 %d", got)
	}
	if got := compareRuntimeVersions("bun1.2.3", "nodigits"); got <= 0 {
		t.Errorf("有数字版本应判比无数字更新，得到 %d", got)
	}
	huge := "bun" + strings.Repeat("9", 40) + "+pi1"
	if got := compareRuntimeVersions(huge, "bun1.0.0"); got <= 0 {
		t.Errorf("超长数字段饱和后仍应判更大，得到 %d", got)
	}
}

// 下载限长：清单声明超过绝对上限时请求前拒绝；expectedSize=0 用绝对上限流式截断。
func TestDownloadToRejectsOversizedExpected(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("payload"))
	}))
	defer server.Close()

	f, err := os.CreateTemp(t.TempDir(), "dl-*")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := downloadTo(context.Background(), server.URL+"/x.zip", f, maxRuntimeDownloadBytes+1); err == nil {
		t.Fatal("清单声明超过绝对上限应直接拒绝")
	}
}

// 重定向：https→http 降级与跳到回环 http 都应被逐跳复查拦下。
func TestSafeDownloadClientRejectsDowngradeRedirect(t *testing.T) {
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("insecure"))
	}))
	defer plain.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, plain.URL+"/file", http.StatusFound)
	}))
	defer redirector.Close()

	// 起点本身是 http 回环（允许），再跳到另一个 http 回环——降级规则针对 https 起点；
	// 这里以 https 起点经自签不可用例行（httptest TLS 证书不受信），只验证逐跳检查函数本身拒绝 http 目标 from https via。
	via := []*http.Request{{URL: mustParseURL(t, "https://example.test/a.zip")}}
	req := httptest.NewRequest(http.MethodGet, plain.URL+"/file", nil)
	client := safeDownloadClient()
	if client.CheckRedirect == nil {
		t.Fatal("缺少 CheckRedirect")
	}
	if err := client.CheckRedirect(req, via); err == nil {
		t.Fatal("https→http 降级重定向应被拒绝")
	}
	_ = redirector
}

func mustParseURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

// 整份清单签名：构建出的清单必须能验过；改版本号或产物 URL 都要验不过
// （此前签名只覆盖 digest，控制清单者可把旧产物重排进新版本号冒充新版反复降级）。
func TestManifestSignatureCoversMetadata(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	artifact := filepath.Join(dir, "jobdesk.zip")
	if err := os.WriteFile(artifact, []byte("pkg"), 0o644); err != nil {
		t.Fatal(err)
	}
	raw, err := BuildManifest(ManifestOptions{
		Version: "0.2.0", BaseURL: "https://example.test/dl",
	}, []Artifact{{Platform: "darwin", Arch: "arm64", File: artifact}}, priv)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := verifyManifestSignature(raw, pub)
	if err != nil {
		t.Fatalf("合法清单应验过: %v", err)
	}
	if doc.Version != "0.2.0" {
		t.Fatalf("Version = %q", doc.Version)
	}

	// 篡改版本号（模拟重排旧产物冒充 999.0.0）
	var tampered manifest
	if err := json.Unmarshal(raw, &tampered); err != nil {
		t.Fatal(err)
	}
	tampered.Version = "999.0.0"
	tamperedRaw, _ := json.Marshal(tampered)
	if _, err := verifyManifestSignature(tamperedRaw, pub); err == nil {
		t.Fatal("改版本号的清单应验不过")
	}

	// 篡改产物 URL 指向攻击者服务器
	var tampered2 manifest
	if err := json.Unmarshal(raw, &tampered2); err != nil {
		t.Fatal(err)
	}
	tampered2.Artifacts[0].URL = "https://evil.example/pkg.zip"
	tampered2Raw, _ := json.Marshal(tampered2)
	if _, err := verifyManifestSignature(tampered2Raw, pub); err == nil {
		t.Fatal("改产物 URL 的清单应验不过")
	}

	// 未签名清单（旧格式）直接拒绝
	if _, err := verifyManifestSignature([]byte(`{"schemaVersion":1,"version":"0.2.0","artifacts":[]}`), pub); err == nil {
		t.Fatal("无签名清单应被拒绝")
	}
}
