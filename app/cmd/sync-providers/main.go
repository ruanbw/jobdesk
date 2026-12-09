// Regenerates internal/llm/catalog.json from models.dev, the open provider
// catalogue that opencode/pi/mosaic build their pickers from.
//
//	go run ./cmd/sync-providers            # download and rewrite the file
//	go run ./cmd/sync-providers -offline   # reuse /tmp/models-dev-api.json
//
// models.dev carries id, name, docs, env var names, an `api` base URL and the
// @ai-sdk/* package per vendor. Providers whose URL is a template (Azure
// resource names, Bedrock regions) or that need more than a key are dropped:
// this app talks to one base URL with one key, nothing else.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"
)

const source = "https://models.dev/api.json"

// models.dev leaves `api` out when the vendor's own SDK knows the URL.
var knownBaseURLs = map[string]string{
	"openai":     "https://api.openai.com/v1",
	"anthropic":  "https://api.anthropic.com",
	"google":     "https://generativelanguage.googleapis.com/v1beta",
	"xai":        "https://api.x.ai/v1",
	"groq":       "https://api.groq.com/openai/v1",
	"mistral":    "https://api.mistral.ai/v1",
	"cerebras":   "https://api.cerebras.ai/v1",
	"deepinfra":  "https://api.deepinfra.com/v1/openai",
	"perplexity": "https://api.perplexity.ai",
	"togetherai": "https://api.together.xyz/v1",
	"aihubmix":   "https://aihubmix.com/v1",
	"venice":     "https://api.venice.ai/api/v1",
	"vercel":     "https://ai-gateway.vercel.sh/v1",
}

// Vendors that need a resource name, a region, SigV4, or a non-Key protocol.
var skip = map[string]bool{
	"amazon-bedrock": true, "azure": true, "azure-cognitive-services": true,
	"google-vertex": true, "google-vertex-anthropic": true, "watsonx": true,
	"sap-ai-core": true, "salad-cloud": true, "gitlab": true,
	"cloudflare-ai-gateway": true, "cloudflare-workers-ai": true,
	"snowflake-cortex": true, "databricks": true, "neon": true,
	"infomaniak": true, "cohere": true, "qvac": true,
}

var nativeKinds = map[string]string{
	"openai":    "openai",
	"anthropic": "anthropic",
	"google":    "gemini",
}

// How the picker orders things: these come first, in this order, then A–Z.
var popular = []string{
	"openai", "anthropic", "google", "deepseek", "openrouter",
	"moonshotai", "moonshotai-cn", "zhipuai", "alibaba", "alibaba-cn",
	"minimax", "minimax-cn", "xiaomi", "stepfun", "siliconflow",
}

type preset struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	BaseURL string   `json:"baseUrl"`
	Env     []string `json:"env,omitempty"`
	Doc     string   `json:"doc,omitempty"`
}

type catalog struct {
	Source    string   `json:"source"`
	SyncedAt  string   `json:"syncedAt"`
	Providers []preset `json:"providers"`
}

type upstream struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	API  string   `json:"api"`
	Doc  string   `json:"doc"`
	Env  []string `json:"env"`
}

func main() {
	offline := flag.Bool("offline", false, "reuse /tmp/models-dev-api.json")
	out := flag.String("out", "internal/llm/catalog.json", "output file")
	flag.Parse()

	data, err := load(*offline)
	if err != nil {
		fmt.Fprintln(os.Stderr, "读取 models.dev 失败:", err)
		os.Exit(1)
	}

	var raw map[string]upstream
	if err := json.Unmarshal(data, &raw); err != nil {
		fmt.Fprintln(os.Stderr, "解析 models.dev 失败:", err)
		os.Exit(1)
	}

	providers := make([]preset, 0, len(raw))
	for id, up := range raw {
		if skip[id] {
			continue
		}
		baseURL := up.API
		if baseURL == "" {
			baseURL = knownBaseURLs[id]
		}
		if baseURL == "" {
			continue
		}
		kind, ok := nativeKinds[id]
		if !ok {
			kind = "openai"
		}
		name := up.Name
		if name == "" {
			name = id
		}
		providers = append(providers, preset{ID: id, Name: name, Kind: kind, BaseURL: baseURL, Env: up.Env, Doc: up.Doc})
	}

	rank := func(id string) int {
		for i, p := range popular {
			if p == id {
				return i
			}
		}
		return len(popular)
	}
	sort.Slice(providers, func(i, j int) bool {
		ri, rj := rank(providers[i].ID), rank(providers[j].ID)
		if ri != rj {
			return ri < rj
		}
		return providers[i].Name < providers[j].Name
	})

	result := catalog{Source: source, SyncedAt: time.Now().Format("2006-01-02"), Providers: providers}
	encoded, err := json.MarshalIndent(result, "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, "编码失败:", err)
		os.Exit(1)
	}
	if err := os.WriteFile(*out, append(encoded, '\n'), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "写入失败:", err)
		os.Exit(1)
	}
	fmt.Printf("已写入 %s：%d 个平台\n", *out, len(providers))
}

func load(offline bool) ([]byte, error) {
	const dump = "/tmp/models-dev-api.json"
	if offline {
		return os.ReadFile(dump)
	}

	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Get(source)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20+1))
	if err != nil {
		return nil, err
	}
	if len(body) > 32<<20 {
		return nil, fmt.Errorf("响应超过 32MB 上限")
	}
	// 写缓存走同目录临时文件 + rename：不跟随预置在 /tmp 的符号链接覆盖任意文件
	if tmp, err := os.CreateTemp(filepath.Dir(dump), ".models-dev-*.json"); err == nil {
		if _, err := tmp.Write(body); err == nil {
			_ = tmp.Chmod(0o600)
			if err := tmp.Close(); err == nil {
				_ = os.Rename(tmp.Name(), dump)
			} else {
				_ = os.Remove(tmp.Name())
			}
		} else {
			_ = tmp.Close()
			_ = os.Remove(tmp.Name())
		}
	}
	return body, nil
}
