package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// 主屏工作区取 1440×875（1440×900 的屏扣掉菜单栏与 Dock 后的常见值）。
func testArea() application.Rect {
	return application.Rect{X: 0, Y: 25, Width: 1440, Height: 875}
}

func TestFitWindowSize(t *testing.T) {
	tests := []struct {
		name   string
		screen *application.Screen
		width  int
		height int
	}{
		{
			name:   "拿不到屏幕信息时用默认尺寸",
			screen: nil,
			width:  windowDefaultWidth,
			height: windowDefaultHeight,
		},
		{
			name:   "大屏保持默认尺寸",
			screen: &application.Screen{WorkArea: application.Rect{X: 0, Y: 25, Width: 1920, Height: 1055}},
			width:  windowDefaultWidth,
			height: windowDefaultHeight,
		},
		{
			// 1280×800 的笔记本内屏：高先撞上工作区，宽度仍是默认
			name:   "1280x800 内屏按工作区收高度",
			screen: &application.Screen{WorkArea: application.Rect{X: 0, Y: 25, Width: 1280, Height: 775}},
			width:  1100,
			height: 775 - windowScreenMargin*2,
		},
		{
			name:   "宽高都收",
			screen: &application.Screen{WorkArea: application.Rect{X: 0, Y: 25, Width: 1024, Height: 700}},
			width:  1024 - windowScreenMargin*2,
			height: 700 - windowScreenMargin*2,
		},
		{
			// 比最小尺寸还小的屏：宁可放到最小尺寸，也不让三栏布局被压扁
			name:   "极小屏兜到最小尺寸",
			screen: &application.Screen{WorkArea: application.Rect{X: 0, Y: 25, Width: 800, Height: 500}},
			width:  windowMinWidth,
			height: windowMinHeight,
		},
		{
			name:   "工作区尺寸为 0 时不做收敛",
			screen: &application.Screen{},
			width:  windowDefaultWidth,
			height: windowDefaultHeight,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			width, height := fitWindowSize(test.screen)
			if width != test.width || height != test.height {
				t.Fatalf("fitWindowSize() = %d×%d，期望 %d×%d", width, height, test.width, test.height)
			}
		})
	}
}

func TestVisibleOnScreen(t *testing.T) {
	tests := []struct {
		name   string
		x, y   int
		width  int
		height int
		want   bool
	}{
		{name: "完全在屏里", x: 100, y: 100, width: 1100, height: 780, want: true},
		{name: "正好贴住左上角", x: 0, y: 25, width: 1100, height: 780, want: true},
		{name: "一半在屏左外但还抓得住", x: -600, y: 100, width: 1100, height: 780, want: true},
		{name: "只剩一条边在屏外", x: -1000, y: 100, width: 1100, height: 780, want: false},
		{name: "只剩标题栏一条缝", x: 100, y: 25 - 740, width: 1100, height: 780, want: false},
		{name: "整块落在屏右侧外", x: 1600, y: 100, width: 1100, height: 780, want: false},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := visibleOnScreen(test.x, test.y, test.width, test.height, testArea())
			if got != test.want {
				t.Fatalf("visibleOnScreen(%d,%d %d×%d) = %v，期望 %v", test.x, test.y, test.width, test.height, got, test.want)
			}
		})
	}
}
