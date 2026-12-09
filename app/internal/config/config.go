package config

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	Dir    string
	DBPath string
	Port   int
}

const (
	appDirName = "jobdesk-app"
	dbFileName = "jobdesk.db"
)

func Dir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, appDirName)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	// 已存在的旧目录也要收紧（库里有简历联系方式）
	_ = os.Chmod(dir, 0o700)
	return dir, nil
}

func Load(port int) (*Config, error) {
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be between 1 and 65535", port)
	}
	dir, err := Dir()
	if err != nil {
		return nil, err
	}
	dbPath := filepath.Join(dir, dbFileName)
	return &Config{
		Dir:    dir,
		DBPath: dbPath,
		Port:   port,
	}, nil
}

// APITokenFileName 是本机 API 连接令牌的文件名（位于配置目录，0600）。
const APITokenFileName = "api-token"

// LoadOrCreateAPIToken 读取（或首次生成）本机 API 连接令牌。
// 扩展凭它调用 /api/*：没有令牌时，任意本机进程/浏览器扩展都能读简历、
// 改设置、消耗模型额度。令牌在桌面端「设置」里展示，用户复制到扩展设置中。
func LoadOrCreateAPIToken(dir string) (string, error) {
	path := filepath.Join(dir, APITokenFileName)
	if raw, err := os.ReadFile(path); err == nil {
		if token := strings.TrimSpace(string(raw)); len(token) >= 32 {
			return token, nil
		}
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("生成连接令牌失败: %w", err)
	}
	token := hex.EncodeToString(buf)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(token+"\n"), 0o600); err != nil {
		return "", err
	}
	return token, nil
}
