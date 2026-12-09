package main

import (
	"log"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"jobdesk/internal/appcfg"
)

// 窗口尺寸策略。
//
// 默认 1100×780 放得下「图标栏 + 侧栏 + 工作区」三栏；小屏（1280×800 一类的
// 笔记本内屏、开缩放的外接屏）上要按可用工作区收敛，否则窗口会顶出屏幕，底部
// 的输入框和按钮点不到。最小尺寸是前端三栏布局的下限：再窄侧栏就把工作区挤成
// 一条缝，所以宁可不让窗口继续缩。
const (
	windowDefaultWidth  = 1100
	windowDefaultHeight = 780
	windowMinWidth      = 900
	windowMinHeight     = 560
	windowScreenMargin  = 48 // 与屏幕边缘的留白（工作区本身已扣掉菜单栏/Dock）

	// 拖动窗口每秒能触发上百个 move/resize 事件，攒一下再落盘。
	windowSaveDebounce = 500 * time.Millisecond

	// 恢复上次位置时，窗口至少要在这块屏幕上露出这么多，才算“还看得见”。
	// 拔掉外接屏后，保存的坐标会落在不存在的区域上。
	windowMinVisibleWidth  = 200
	windowMinVisibleHeight = 120
)

// newAppWindow 建主窗口：先隐藏，等平台报出屏幕信息再定尺寸、定位、显示，
// 避免先亮默认尺寸再跳一下。
func newAppWindow(app *application.App, providers *appcfg.ProviderStore) *application.WebviewWindow {
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "JobDesk · 求职台",
		Width:     windowDefaultWidth,
		Height:    windowDefaultHeight,
		MinWidth:  windowMinWidth,
		MinHeight: windowMinHeight,
		Hidden:    true,
		URL:       "/",
		// 自己管窗口形状：系统窗口的圆角在放大（zoom）时会变，内嵌圆角面板就会被裁出
		// 一个"小角"。frameless + 固定圆角让外轮廓恒定，四角只由这一层决定。
		Frameless: true,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 52,
			Backdrop:                application.MacBackdropTransparent,
			CornerType:              application.MacWindowCornerTypeRounded,
			CornerRadius:            16,
		},
	})

	// 屏幕数据要等平台启动完成才有，所以这里先建隐藏窗口，等 ApplicationStarted 再收尾。
	// sync.Once：ApplicationStarted 与 3 秒兜底定时器共用 reveal，双跑会重复 attach。
	var revealOnce sync.Once
	reveal := func() {
		revealOnce.Do(func() {
			applyWindowGeometry(window, providers)
			track := &windowStateTracker{window: window, providers: providers}
			track.attach()
			window.Show()
		})
	}
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		reveal()
	})
	// 兜底：平台事件没送到也要把窗口显示出来，无非是停在默认尺寸。
	time.AfterFunc(3*time.Second, func() {
		if !window.IsVisible() {
			reveal()
		}
	})

	return window
}

// applyWindowGeometry 决定窗口开在哪、多大：优先恢复上次的几何，但只在它仍落在
// 某块现有屏幕（还看得见、抓得住）时才用；否则按当前屏工作区收敛并居中。
//
// 不用 app.Screen.GetAll() 校验：v3.1.0 里屏幕缓存是懒加载的，启动早期拿到的是
// 空列表。window.GetScreen() 则每次现问平台，隐藏窗口也有值。
func applyWindowGeometry(window *application.WebviewWindow, providers *appcfg.ProviderStore) {
	saved := providers.LoadWindowState()
	if saved.Width > 0 && saved.Height > 0 {
		width, height := max(saved.Width, windowMinWidth), max(saved.Height, windowMinHeight)
		window.SetSize(width, height)
		window.SetPosition(saved.X, saved.Y)
		// 先摆上去再问“这块屏上看得见吗”：拔掉外接屏后，保存的坐标会落到不存在
		// 的区域上，这时 GetScreen() 拿不到屏幕，正好回退到自适应。
		if screen, err := window.GetScreen(); err == nil && screen != nil &&
			visibleOnScreen(saved.X, saved.Y, width, height, screen.WorkArea) {
			if saved.Maximised {
				window.Maximise()
			}
			return
		}
	}

	screen, err := window.GetScreen()
	if err != nil {
		screen = nil
	}
	window.SetSize(fitWindowSize(screen))
	window.Center()
}

// fitWindowSize 把默认尺寸收敛到主屏工作区内：大屏保持 1100×780，小屏按工作区
// 减去两侧留白，且不小于前端三栏布局能承受的最小尺寸。
func fitWindowSize(screen *application.Screen) (width, height int) {
	width, height = windowDefaultWidth, windowDefaultHeight
	if screen != nil && screen.WorkArea.Width > 0 && screen.WorkArea.Height > 0 {
		width = min(width, screen.WorkArea.Width-windowScreenMargin*2)
		height = min(height, screen.WorkArea.Height-windowScreenMargin*2)
	}
	return max(width, windowMinWidth), max(height, windowMinHeight)
}

// visibleOnScreen 判断保存的矩形是否还在这块屏幕的工作区里。只看“是否相交”不够：
// 露出一条边等于抓不到标题栏，所以要求露出一块能拖动的面积。
func visibleOnScreen(x, y, width, height int, area application.Rect) bool {
	overlapX := min(x+width, area.X+area.Width) - max(x, area.X)
	overlapY := min(y+height, area.Y+area.Height) - max(y, area.Y)
	return overlapX >= windowMinVisibleWidth && overlapY >= windowMinVisibleHeight
}

// windowStateTracker 把窗口几何防抖写进 appcfg，语义同 electron-window-state：
// 宽高始终是“还原后”的尺寸，最大化只额外记一个标志。
type windowStateTracker struct {
	window    *application.WebviewWindow
	providers *appcfg.ProviderStore

	mu     sync.Mutex
	timer  *time.Timer
	normal appcfg.WindowState // 最近一次还原态几何；最大化期间不清零
}

func (t *windowStateTracker) attach() {
	t.capture()
	t.window.OnWindowEvent(events.Common.WindowDidResize, func(*application.WindowEvent) { t.schedule() })
	t.window.OnWindowEvent(events.Common.WindowDidMove, func(*application.WindowEvent) { t.schedule() })
	t.window.OnWindowEvent(events.Common.WindowUnMaximise, func(*application.WindowEvent) { t.schedule() })
	// 最大化会带着一次 resize，但那一刻的 Size() 是整块屏幕，不能当还原尺寸存。
	t.window.OnWindowEvent(events.Common.WindowMaximise, func(*application.WindowEvent) {
		t.flush(true)
	})
	// 关窗只是收进托盘，几何得当场落下，别等 debounce。
	t.window.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		t.flush(false)
	})
}

// capture 记下当前还原态几何（全屏时 Size() 不可信，跳过）。
func (t *windowStateTracker) capture() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.captureLocked()
}

// captureLocked 调用方必须已持有 t.mu。
func (t *windowStateTracker) captureLocked() {
	if t.window.IsFullscreen() || t.window.IsMaximised() {
		return
	}
	width, height := t.window.Size()
	if width <= 0 || height <= 0 {
		return
	}
	x, y := t.window.Position()
	t.normal = appcfg.WindowState{Width: width, Height: height, X: x, Y: y}
}

func (t *windowStateTracker) flush(maximised bool) {
	// capture 与快照在同一把锁内完成：timer 已触发（Stop 返回 false）时，
	// closing 的 flush 与 timer 的 flush 并发读写 t.normal 会成竞态。
	t.mu.Lock()
	if t.timer != nil {
		t.timer.Stop()
		t.timer = nil
	}
	if t.window.IsFullscreen() {
		t.mu.Unlock()
		return
	}
	if !maximised {
		t.captureLocked()
	}
	state := t.normal
	state.Maximised = maximised
	t.mu.Unlock()

	if state.Width <= 0 || state.Height <= 0 {
		return
	}
	if err := t.providers.SaveWindowState(state); err != nil {
		log.Printf("保存窗口尺寸失败: %v", err)
	}
}

func (t *windowStateTracker) schedule() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.timer != nil {
		t.timer.Stop()
	}
	t.timer = time.AfterFunc(windowSaveDebounce, func() {
		t.mu.Lock()
		t.timer = nil
		t.mu.Unlock()
		if t.window.IsMaximised() {
			t.flush(true)
			return
		}
		t.flush(false)
	})
}
