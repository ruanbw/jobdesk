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

// Dir 返回 ~/Library/Application Support/boss-app
func Dir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "boss-app")
	return dir, os.MkdirAll(dir, 0o755)
}

func Load(port int) (*Config, error) {
	dir, err := Dir()
	if err != nil {
		return nil, err
	}
	return &Config{
		Dir:    dir,
		DBPath: filepath.Join(dir, "boss.db"),
		Port:   port,
	}, nil
}
