package config

import (
	"os"
	"path/filepath"
)

type Config struct {
	Dir    string
	DBPath string
	Port   int
}

const (
	appDirName = "jobdesk-app"
	dbFileName = "jobdesk.db"

	// 品牌改名前的名字，用于一次性迁移旧数据
	legacyAppDirName = "boss-app"
	legacyDBFileName = "boss.db"
)

// Dir 返回 ~/Library/Application Support/jobdesk-app
func Dir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, appDirName)
	// 从 boss 改名过来：整目录搬过去，本地岗位/简历库不丢
	if _, statErr := os.Stat(dir); os.IsNotExist(statErr) {
		if legacy := filepath.Join(base, legacyAppDirName); exists(legacy) {
			_ = os.Rename(legacy, dir)
		}
	}
	return dir, os.MkdirAll(dir, 0o755)
}

func Load(port int) (*Config, error) {
	dir, err := Dir()
	if err != nil {
		return nil, err
	}
	dbPath := filepath.Join(dir, dbFileName)
	if _, statErr := os.Stat(dbPath); os.IsNotExist(statErr) {
		if legacy := filepath.Join(dir, legacyDBFileName); exists(legacy) {
			_ = os.Rename(legacy, dbPath)
		}
	}
	return &Config{
		Dir:    dir,
		DBPath: dbPath,
		Port:   port,
	}, nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
