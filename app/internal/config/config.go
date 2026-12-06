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
)

func Dir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, appDirName)
	return dir, os.MkdirAll(dir, 0o755)
}

func Load(port int) (*Config, error) {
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
