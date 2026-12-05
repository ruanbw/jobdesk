package store

import (
	"path/filepath"
	"testing"
)

func openTemp(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

func TestProviderLifecycle(t *testing.T) {
	st := openTemp(t)

	created, err := st.UpsertProvider(Provider{
		PresetID:     "deepseek",
		Name:         "DeepSeek",
		Kind:         "openai",
		BaseURL:      "https://api.deepseek.com/v1",
		APIKey:       "sk-test",
		Models:       []string{"deepseek-chat", "deepseek-reasoner"},
		DefaultModel: "deepseek-chat",
	})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	if created.ID == "" {
		t.Fatal("id 应自动生成")
	}

	list, err := st.ListProviders()
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %v, err = %v", list, err)
	}
	if list[0].DefaultModel != "deepseek-chat" || len(list[0].Models) != 2 {
		t.Errorf("读回不一致: %+v", list[0])
	}

	// 同一个 id 再存一次：更新而不是新增
	created.Name = "DeepSeek 官方"
	if _, err := st.UpsertProvider(created); err != nil {
		t.Fatalf("update: %v", err)
	}
	if list, _ := st.ListProviders(); len(list) != 1 || list[0].Name != "DeepSeek 官方" {
		t.Errorf("更新失败: %+v", list)
	}

	if err := st.SaveProviderModels(created.ID, []string{"deepseek-chat"}); err != nil {
		t.Fatalf("save models: %v", err)
	}
	if list, _ := st.ListProviders(); len(list[0].Models) != 1 {
		t.Errorf("模型缓存未更新: %+v", list[0].Models)
	}

	if err := st.DeleteProvider(created.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if list, _ := st.ListProviders(); len(list) != 0 {
		t.Errorf("删除后还剩 %d 条", len(list))
	}
}

func TestProviderRequiresBaseURL(t *testing.T) {
	st := openTemp(t)
	if _, err := st.UpsertProvider(Provider{Name: "x"}); err == nil {
		t.Fatal("缺 baseUrl 应报错")
	}
}
