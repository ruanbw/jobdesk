package appcfg

import (
	"encoding/json"
	"os"
)

// WindowState 是主窗口几何，语义同 electron-window-state / tauri-plugin-window-state：
// 记住上次的尺寸与位置，下次启动恢复。宽高始终是「还原后」的尺寸，最大化只额外
// 记一个标志——否则下次启动会把整块屏幕的尺寸当成窗口尺寸存下来。
//
// 单独一个文件、不塞进 settings.json：设置页每次保存都会整份重写 settings.json，
// 混在一起的话改个主题就把窗口几何冲掉（也会让用户手改的 JSON 多出字段）。
type WindowState struct {
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Maximised bool `json:"maximised"`
}

// LoadWindowState 读上一次的窗口几何。读不到或解析失败都回零值，
// 调用方据此回退到「按屏幕自适应」——为这点装饰性信息报错、挡住启动不值得。
func (p *ProviderStore) LoadWindowState() WindowState {
	raw, err := os.ReadFile(p.paths.WindowState)
	if err != nil {
		return WindowState{}
	}
	var state WindowState
	if err := json.Unmarshal(raw, &state); err != nil {
		return WindowState{}
	}
	if state.Width <= 0 || state.Height <= 0 {
		return WindowState{}
	}
	return state
}

func (p *ProviderStore) SaveWindowState(state WindowState) error {
	encoded, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return writeFileAtomic(p.paths.WindowState, append(encoded, '\n'), 0o600)
}
