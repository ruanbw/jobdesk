package config

import (
	"os"
	"path/filepath"
	"testing"
)

// 品牌改名（boss → JobDesk）后，旧的配置目录与数据库要自动搬到新名字下。
func TestLoadMigratesLegacyDirAndDB(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	base := filepath.Join(home, "Library", "Application Support")
	legacyDir := filepath.Join(base, legacyAppDirName)
	if err := os.MkdirAll(legacyDir, 0o755); err != nil {
		t.Fatalf("准备旧目录失败: %v", err)
	}
	legacyDB := filepath.Join(legacyDir, legacyDBFileName)
	if err := os.WriteFile(legacyDB, []byte("legacy"), 0o644); err != nil {
		t.Fatalf("准备旧数据库失败: %v", err)
	}

	cfg, err := Load(0)
	if err != nil {
		t.Fatalf("Load 失败: %v", err)
	}

	if want := filepath.Join(base, appDirName); cfg.Dir != want {
		t.Errorf("Dir = %q, 期望 %q", cfg.Dir, want)
	}
	if want := filepath.Join(base, appDirName, dbFileName); cfg.DBPath != want {
		t.Errorf("DBPath = %q, 期望 %q", cfg.DBPath, want)
	}
	body, err := os.ReadFile(cfg.DBPath)
	if err != nil {
		t.Fatalf("读取迁移后的数据库失败: %v", err)
	}
	if string(body) != "legacy" {
		t.Errorf("迁移后的内容 = %q", body)
	}
	if _, err := os.Stat(legacyDir); !os.IsNotExist(err) {
		t.Errorf("旧目录应已搬走，仍存在: %v", err)
	}
}

// 已有新目录时不要被旧目录覆盖。
func TestLoadKeepsExistingDir(t *testing.T) {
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
	legacyDir := filepath.Join(base, legacyAppDirName)
	if err := os.MkdirAll(legacyDir, 0o755); err != nil {
		t.Fatalf("准备旧目录失败: %v", err)
	}

	cfg, err := Load(0)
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
