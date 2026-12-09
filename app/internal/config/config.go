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
	// 已存在的旧目录也要收紧（库里有简历联系方式）；收紧失败向上抛，别带着宽权限继续跑
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", err
	}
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
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if token, ok, err := readExistingAPIToken(path); err != nil {
		return "", err
	} else if ok {
		return token, nil
	}

	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("生成连接令牌失败: %w", err)
	}
	token := hex.EncodeToString(buf)
	// 排他创建：两个实例同时首启时只有一个写者，失败方回读胜者令牌——保证内存中的令牌与文件/界面展示一致。
	// 此前普通 WriteFile 并发写会截断竞争、后写者胜出，败者进程仍用自己那份与文件不一致的令牌。
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		if os.IsExist(err) {
			if existing, ok, readErr := readExistingAPIToken(path); readErr != nil {
				return "", readErr
			} else if ok {
				return existing, nil
			}
			// 文件存在但内容不可用（旧版本写坏/被截断）：覆盖重建并收紧权限
			if writeErr := os.WriteFile(path, []byte(token+"\n"), 0o600); writeErr != nil {
				return "", writeErr
			}
			if chmodErr := os.Chmod(path, 0o600); chmodErr != nil {
				return "", fmt.Errorf("收紧连接令牌文件权限失败: %w", chmodErr)
			}
			return token, nil
		}
		return "", err
	}
	if _, err := f.WriteString(token + "\n"); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	return token, nil
}

// readExistingAPIToken 读取已存令牌并收紧文件权限（旧文件可能宽权限预置）；内容短于 32 或为空视为不可用。
func readExistingAPIToken(path string) (string, bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", false, nil
		}
		return "", false, err
	}
	token := strings.TrimSpace(string(raw))
	if len(token) < 32 {
		return "", false, nil
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return "", false, fmt.Errorf("收紧连接令牌文件权限失败: %w", err)
	}
	return token, true, nil
}
