package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadKeepsExistingDB(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	base := filepath.Join(home, "Library", "Application Support")
	newDir := filepath.Join(base, appDirName)
	if err := os.MkdirAll(newDir, 0o755); err != nil {
		t.Fatalf("准备新目录失败: %v", err)
	}
	newDB := filepath.Join(newDir, dbFileName)
	if err := os.WriteFile(newDB, []byte("current"), 0o644); err != nil {
		t.Fatalf("准备新数据库失败: %v", err)
	}
	cfg, err := Load(7382)
	if err != nil {
		t.Fatalf("Load 失败: %v", err)
	}
	body, err := os.ReadFile(cfg.DBPath)
	if err != nil {
		t.Fatalf("读取数据库失败: %v", err)
	}
	if string(body) != "current" {
		t.Errorf("数据库内容 = %q, 期望保留现有数据", body)
	}
}
