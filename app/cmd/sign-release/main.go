// sign-release 生成更新清单（含 sha256 + ed25519 签名），也负责生成密钥对。
//
// 生成密钥（一次）：
//
//	go run ./cmd/sign-release -genkey dist/keys
//
// 生成清单：
//
//	go run ./cmd/sign-release -key dist/keys/signing.key -version 0.2.0 \
//	  -base-url https://github.com/ruanbw/jobdesk/releases/download/v0.2.0 \
//	  -out dist/release/latest.json \
//	  darwin/amd64/dist/release/jobdesk_0.2.0_darwin_x86_64.zip \
//	  darwin/arm64/dist/release/jobdesk_0.2.0_darwin_arm64.zip
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"jobdesk/internal/update"
)

func main() {
	genkey := flag.String("genkey", "", "生成密钥对到该目录")
	keyPath := flag.String("key", "", "ed25519 私钥（PKCS8 PEM）")
	version := flag.String("version", "", "版本号，例如 0.2.0")
	notes := flag.String("notes", "", "更新说明")
	baseURL := flag.String("base-url", "", "产物下载地址前缀")
	out := flag.String("out", "latest.json", "清单输出路径")
	runtimeVersion := flag.String("runtime-version", "", "内置运行时标识（bun+pi），有运行时产物时必填")
	flag.Parse()

	if *genkey != "" {
		if err := generateKeypair(*genkey); err != nil {
			fmt.Fprintln(os.Stderr, "生成密钥失败:", err)
			os.Exit(1)
		}
		return
	}

	if *keyPath == "" || *version == "" || flag.NArg() == 0 {
		fmt.Fprintln(os.Stderr, "用法: sign-release -key <pem> -version <ver> [-base-url URL] [-notes 文本] [-runtime-version 文本] -out latest.json platform/arch/file... [runtime/platform/arch/file...]")
		os.Exit(2)
	}

	key, err := loadKey(*keyPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "读取私钥失败:", err)
		os.Exit(1)
	}

	var artifacts, runtimeArtifacts []update.Artifact
	for _, arg := range flag.Args() {
		// runtime 产物写成 runtime/<platform>/<arch>/<file>：
		// 与应用包同一套字段，但另立一段（更新包只换程序，运行时靠它自己拉）
		if rest, ok := strings.CutPrefix(arg, "runtime/"); ok {
			parts := strings.SplitN(rest, "/", 3)
			if len(parts) != 3 {
				fmt.Fprintf(os.Stderr, "运行时产物应为 runtime/platform/arch/file，收到 %q\n", arg)
				os.Exit(2)
			}
			runtimeArtifacts = append(runtimeArtifacts, update.Artifact{Platform: parts[0], Arch: parts[1], File: parts[2]})
			continue
		}
		parts := strings.SplitN(arg, "/", 3)
		if len(parts) != 3 {
			fmt.Fprintf(os.Stderr, "产物参数应为 platform/arch/file，收到 %q\n", arg)
			os.Exit(2)
		}
		artifacts = append(artifacts, update.Artifact{Platform: parts[0], Arch: parts[1], File: parts[2]})
	}
	if len(runtimeArtifacts) > 0 && *runtimeVersion == "" {
		fmt.Fprintln(os.Stderr, "给了运行时产物却没给 -runtime-version：客户端靠它判断要不要重装运行时")
		os.Exit(2)
	}

	manifest, err := update.BuildManifest(update.ManifestOptions{
		Version:          *version,
		Notes:            *notes,
		BaseURL:          *baseURL,
		RuntimeVersion:   *runtimeVersion,
		RuntimeArtifacts: runtimeArtifacts,
	}, artifacts, key)
	if err != nil {
		fmt.Fprintln(os.Stderr, "生成清单失败:", err)
		os.Exit(1)
	}
	if err := os.WriteFile(*out, append(manifest, '\n'), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "写入清单失败:", err)
		os.Exit(1)
	}
	fmt.Printf("已写入 %s（%d 个产物，%d 个运行时）\n", *out, len(artifacts), len(runtimeArtifacts))
}

// stringList 是可重复的字符串 flag（-runtime-version 之外的扩展位）。
type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }

func (s *stringList) Set(v string) error {
	v = strings.TrimSpace(v)
	if v == "" {
		return fmt.Errorf("镜像前缀不能为空")
	}
	*s = append(*s, v)
	return nil
}

func generateKeypair(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return err
	}
	keyPath := filepath.Join(dir, "signing.key")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: encoded}), 0o600); err != nil {
		return err
	}

	pubB64 := base64.StdEncoding.EncodeToString(pub)
	if err := os.WriteFile(filepath.Join(dir, "signing.pub"), []byte(pubB64+"\n"), 0o644); err != nil {
		return err
	}

	fmt.Printf("私钥: %s（保密，放进 CI secret）\n公钥: %s\n", keyPath, pubB64)
	return nil
}

func loadKey(path string) (ed25519.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, fmt.Errorf("不是 PEM 文件")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("不是 ed25519 私钥")
	}
	return key, nil
}
