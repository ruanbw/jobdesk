// Package agenttools 把应用内的「可被 Agent 操作的工作区」暴露成工具。
//
// 通道：应用内置一个 MCP stdio server（见 internal/agentmcp），pi 通过
// mcp.json 以 direct exposure 连接它；工具真正的实现留在 Go 这边，
// 因为数据（简历 / 模板 / 样式）和事件出口都在这边。前端只负责把当前
// 设计草稿同步上来，并订阅 chat:design 事件做实时预览。
//
// 设计工作区是「应用级」的：同一时间只有模板设计页会绑定它。写类工具必须由
// 绑定该草稿的那个会话发起（调用方工作区目录映射到会话 ID 后比对，fail-closed)，
// 主聊天页和嵌入面板都能操作同一份草稿的前提是它就是当前绑定会话。
package agenttools

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"jobdesk/internal/atomicfile"
	"jobdesk/internal/store"
)

// EventDesign 是设计工作区变化时发给前端的事件名（Wails）。
const EventDesign = "chat:design"

// EventDesignConfirm 是「等待用户确认落库」事件：工具调用本身不再直接写库，
// 先登记待确认项并发此事件，前端展示确认条，用户点确认后凭一次性令牌执行保存。
// 这样 JD/附件里的提示注入最多只能改预览草稿，落库必须经过真人点击。
const EventDesignConfirm = "chat:design-confirm"

const pendingConfirmTTL = 10 * time.Minute

// DesignBinding 是当前绑定的一份设计草稿。
// 前端在模板设计页打开时把简历、模板与当前样式同步上来；
// Agent 的写操作只改这份草稿并广播事件，落库要显式调用保存工具或由用户点保存。
type DesignBinding struct {
	SessionID     string              `json:"sessionId"`
	ResumeID      int64               `json:"resumeId"`
	ResumeName    string              `json:"resumeName"`
	TemplateID    string              `json:"templateId"`
	TemplateTitle string              `json:"templateTitle"`
	Style         store.TemplateStyle `json:"style"`
	Dirty         bool                `json:"dirty"`
	UpdatedAt     int64               `json:"updatedAt"`
	// Seq 单调递增序号：乐观锁用它（毫秒时间戳在同一毫秒内无法区分两次绑定）
	Seq uint64 `json:"-"`
}

// DesignState 是发给前端的事件负载（前端只关心样式与是否未保存）。
type DesignState struct {
	SessionID     string              `json:"sessionId"`
	ResumeID      int64               `json:"resumeId"`
	ResumeName    string              `json:"resumeName"`
	TemplateID    string              `json:"templateId"`
	TemplateTitle string              `json:"templateTitle"`
	Style         store.TemplateStyle `json:"style"`
	Dirty         bool                `json:"dirty"`
}

// Bridge 持有本机 API token 与设计工作区。
type Bridge struct {
	store   *store.Store
	baseURL string
	token   string

	mu      sync.Mutex
	designs map[string]*DesignBinding
	emit    func(string, any)
	// workspaces: 会话工作区目录 -> 会话 ID（由 chat 服务启动会话时登记），
	// 工具调用携带 sessionDir 时据此确认调用方会话，写类工具只许操作自己绑定的设计。
	workspaces map[string]string
	seqCounter uint64
	// pending 是当前唯一一条待确认落库请求（设计保存或存模板）；新请求直接覆盖旧请求。
	pending *pendingConfirm
}

/** pendingConfirm 是一次待确认落库的快照：token 一次性、seq 绑定发起时的草稿版本。 */
type pendingConfirm struct {
	token     string
	kind      string // design_save | template_save
	sessionID string
	seq       uint64
	title     string // template_save 的模板名
	style     store.TemplateStyle
	expiresAt int64
}

// NewBridge 生成一个随机 token（本机 API 用它区分 Agent 通道与普通请求）。
func NewBridge(st *store.Store) *Bridge {
	return &Bridge{
		store:      st,
		token:      randomToken(),
		designs:    map[string]*DesignBinding{},
		workspaces: map[string]string{},
	}
}

func randomToken() string {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		// 随机源失败时宁可让工具通道不可用（token 为空、Authorized 恒假），
		// 也不能降级成可预测的时间戳令牌还照常放行。
		return ""
	}
	return hex.EncodeToString(buf)
}

// BindWorkspace 登记会话工作区目录到会话 ID 的映射（chat 服务启动会话时调用）。
func (b *Bridge) BindWorkspace(sessionID, dir string) {
	dir = strings.TrimSpace(dir)
	if dir == "" || strings.TrimSpace(sessionID) == "" {
		return
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		dir = resolved
	}
	b.mu.Lock()
	if b.workspaces == nil {
		b.workspaces = map[string]string{}
	}
	b.workspaces[filepath.Clean(dir)] = sessionID
	b.mu.Unlock()
}

/** UnbindWorkspace 注销某会话的工作区登记（会话删除时调用）；此前映射只增不减，残留条目会误认已删会话为已知调用方。 */
func (b *Bridge) UnbindWorkspace(sessionID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for dir, id := range b.workspaces {
		if id == sessionID {
			delete(b.workspaces, dir)
		}
	}
}

func (b *Bridge) sessionForDir(dir string) string {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return ""
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		dir = resolved
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.workspaces[filepath.Clean(dir)]
}

// SetAPIBase 设置 MCP server 回调的本机地址，例如 http://127.0.0.1:7382。
func (b *Bridge) SetAPIBase(base string) {
	b.mu.Lock()
	b.baseURL = strings.TrimRight(strings.TrimSpace(base), "/")
	b.mu.Unlock()
}

// APIBase 返回本机 API 地址。
func (b *Bridge) APIBase() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.baseURL
}

// Token 返回工具通道的 Bearer token（写进 mcp.json 给 MCP server 用）。
func (b *Bridge) Token() string { return b.token }

// SetEmitter 注入事件出口（Wails app.Event.Emit）。
func (b *Bridge) SetEmitter(emit func(string, any)) {
	b.mu.Lock()
	b.emit = emit
	b.mu.Unlock()
}

// Authorized 校验 Authorization: Bearer <token>。
func (b *Bridge) Authorized(header string) bool {
	if b.token == "" {
		return false
	}
	header = strings.TrimSpace(header)
	if !strings.HasPrefix(header, "Bearer ") {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(strings.TrimSpace(header[len("Bearer "):])), []byte(b.token)) == 1
}

// BindDesign 记录/更新设计草稿。前端在样式变化时反复调用。
func (b *Bridge) BindDesign(sessionID string, resumeID int64, resumeName, templateID, templateTitle string, style store.TemplateStyle, dirty bool) error {
	sessionID = strings.TrimSpace(sessionID)
	if !validSessionID(sessionID) {
		return errors.New("无效的会话 ID")
	}
	style.Normalize()
	binding := &DesignBinding{
		SessionID:     sessionID,
		ResumeID:      resumeID,
		ResumeName:    strings.TrimSpace(resumeName),
		TemplateID:    strings.TrimSpace(templateID),
		TemplateTitle: strings.TrimSpace(templateTitle),
		Style:         style,
		Dirty:         dirty,
		UpdatedAt:     time.Now().UnixMilli(),
	}
	b.mu.Lock()
	b.seqCounter++
	binding.Seq = b.seqCounter
	b.designs[sessionID] = binding
	b.mu.Unlock()
	return nil
}

// UnbindDesign 在离开设计页时清掉绑定。
func (b *Bridge) UnbindDesign(sessionID string) error {
	b.mu.Lock()
	delete(b.designs, sessionID)
	if b.pending != nil && b.pending.sessionID == sessionID {
		b.pending = nil
	}
	b.mu.Unlock()
	return nil
}

/** registerPendingConfirm 登记一次待确认落库并通知前端展示确认条；旧的待确认直接作废。 */
func (b *Bridge) registerPendingConfirm(kind string, binding *DesignBinding, title string, style store.TemplateStyle) *pendingConfirm {
	pending := &pendingConfirm{
		token:     randomToken(),
		kind:      kind,
		sessionID: binding.SessionID,
		seq:       binding.Seq,
		title:     title,
		style:     style,
		expiresAt: time.Now().Add(pendingConfirmTTL).UnixMilli(),
	}
	b.mu.Lock()
	b.pending = pending
	emit := b.emit
	b.mu.Unlock()
	if emit != nil {
		emit(EventDesignConfirm, map[string]any{
			"token":         pending.token,
			"kind":          kind,
			"sessionId":     binding.SessionID,
			"resumeId":      binding.ResumeID,
			"resumeName":    binding.ResumeName,
			"templateTitle": binding.TemplateTitle,
			"title":         title,
		})
	}
	return pending
}

func (b *Bridge) takePendingConfirm(token string) (*pendingConfirm, error) {
	token = strings.TrimSpace(token)
	b.mu.Lock()
	defer b.mu.Unlock()
	pending := b.pending
	if pending == nil || token == "" || subtle.ConstantTimeCompare([]byte(token), []byte(pending.token)) != 1 {
		return nil, errors.New("确认已失效（令牌不匹配或已处理），请让 AI 重新发起保存")
	}
	// 令牌认领即消费：防重复点击/重放，执行失败后由模型重新发起
	b.pending = nil
	if time.Now().UnixMilli() > pending.expiresAt {
		return nil, errors.New("确认已过期，请让 AI 重新发起保存")
	}
	return pending, nil
}

/** ConfirmPending 用户在前端点击「确认保存」后执行此前登记的落库（一次性令牌）。 */
func (b *Bridge) ConfirmPending(token string) error {
	pending, err := b.takePendingConfirm(token)
	if err != nil {
		return err
	}
	switch pending.kind {
	case "design_save":
		_, err := b.executeDesignSave(pending.sessionID, pending.seq)
		return err
	case "template_save":
		if b.store == nil {
			return errors.New("本地数据不可用")
		}
		saved, err := b.store.SaveResumeTemplate(store.ResumeTemplate{Title: pending.title, Style: pending.style})
		if err != nil {
			return err
		}
		binding := b.activeDesign()
		if binding != nil && binding.SessionID == pending.sessionID {
			b.notify("templates", binding)
		}
		_ = saved
		return nil
	default:
		return errors.New("未知的待确认操作")
	}
}

/** CancelPending 用户取消待确认落库。 */
func (b *Bridge) CancelPending(token string) error {
	_, err := b.takePendingConfirm(token)
	if err != nil {
		return err
	}
	return nil
}

// isNewerBinding 活跃绑定比较：UpdatedAt 为主、Seq 为次级（同毫秒内后绑定的 Seq 必然更大，
// 与 map 迭代顺序无关——此前同毫秒 tie 时胜者随机，跨会话校验会误放行/误拒）。
func isNewerBinding(a, b *DesignBinding) bool {
	if a.UpdatedAt != b.UpdatedAt {
		return a.UpdatedAt > b.UpdatedAt
	}
	return a.Seq > b.Seq
}

// activeDesign 返回最近绑定的设计草稿。设计页同一时间只开一个，
// 所以不需要会话 ID 也能定位；多窗口场景下取最新绑定即可。
func (b *Bridge) activeDesign() *DesignBinding {
	b.mu.Lock()
	defer b.mu.Unlock()
	var current *DesignBinding
	for _, binding := range b.designs {
		if current == nil || isNewerBinding(binding, current) {
			current = binding
		}
	}
	if current == nil {
		return nil
	}
	copied := *current
	return &copied
}

func (b *Bridge) notify(action string, binding *DesignBinding) {
	b.mu.Lock()
	emit := b.emit
	b.mu.Unlock()
	if emit == nil || binding == nil {
		return
	}
	emit(EventDesign, map[string]any{
		"sessionId": binding.SessionID,
		"action":    action,
		"design": DesignState{
			SessionID:     binding.SessionID,
			ResumeID:      binding.ResumeID,
			ResumeName:    binding.ResumeName,
			TemplateID:    binding.TemplateID,
			TemplateTitle: binding.TemplateTitle,
			Style:         binding.Style,
			Dirty:         binding.Dirty,
		},
	})
}

func (b *Bridge) updateDesign(callerSession string, mutate func(*DesignBinding) error) (*DesignBinding, error) {
	binding := b.activeDesign()
	if binding == nil {
		return nil, errors.New("当前没有绑定的设计工作区：请先让用户打开「简历 → 模板 → 设计参数」，再调整样式")
	}
	if callerSession == "" || callerSession != binding.SessionID {
		return nil, errors.New("该工具只能在绑定了设计工作区的会话中调用，请在设计页的 AI 助手中操作")
	}

	next := *binding
	if err := mutate(&next); err != nil {
		return nil, err
	}
	next.Style.Normalize()
	next.UpdatedAt = time.Now().UnixMilli()

	b.mu.Lock()
	// 持锁复核：绑定仍在、序号未变、且仍是当前活跃绑定（期间 BindDesign 切到别的会话则整体拒绝，
	// 防止改动落到新会话的草稿上——外层校验与这里的快照是同一临界区，不再有 TOCTOU 窗口）。
	var active *DesignBinding
	for _, candidate := range b.designs {
		if active == nil || isNewerBinding(candidate, active) {
			active = candidate
		}
	}
	if current := b.designs[binding.SessionID]; current != nil && current.Seq == binding.Seq && active != nil && active.SessionID == callerSession {
		b.seqCounter++
		next.Seq = b.seqCounter
		b.designs[binding.SessionID] = &next
	} else {
		b.mu.Unlock()
		return nil, errors.New("设计工作区已切换，本次调整未应用，请重试")
	}
	b.mu.Unlock()
	return &next, nil
}

// Call 执行一个工具。args 是模型给出的 JSON 参数。
func (b *Bridge) Call(tool string, args json.RawMessage) (any, error) {
	return b.CallFromSession(tool, args, "")
}

// CallFromSession 与 Call 相同，但携带调用方会话工作区目录：
// 写类工具据此校验只操作自己会话绑定的设计稿，防跨会话误落库。
func (b *Bridge) CallFromSession(tool string, args json.RawMessage, sessionDir string) (any, error) {
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage("{}")
	}
	callerSession := b.sessionForDir(sessionDir)
	// 写类工具 fail-closed：调用方身份未知（sessionDir 无法映射到已注册工作区）或与当前绑定会话不一致，一律拒绝。
	// 此前 callerSession == "" 时整体放行，等于任何持令牌的本地调用方都能改/存设计稿。
	switch tool {
	case "resume_style_update", "resume_template_apply", "resume_design_save", "resume_template_save":
		binding := b.activeDesign()
		if callerSession == "" || binding == nil || binding.SessionID != callerSession {
			return nil, errors.New("该工具只能在绑定了设计工作区的会话中调用，请在设计页的 AI 助手中操作")
		}
	}

	switch tool {
	case "resume_style_get":
		return b.styleGet()
	case "resume_style_update":
		return b.styleUpdate(callerSession, args)
	case "resume_template_apply":
		return b.templateApply(callerSession, args)
	case "resume_design_save":
		return b.designSave(callerSession)
	case "resume_template_save":
		return b.templateSave(callerSession, args)
	default:
		return nil, fmt.Errorf("未知工具：%s", tool)
	}
}

// ---- 工具实现 ----

type templateBrief struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Builtin bool   `json:"builtin"`
}

type styleView struct {
	Bound         bool                `json:"bound"`
	ResumeID      int64               `json:"resumeId"`
	ResumeName    string              `json:"resumeName"`
	TemplateID    string              `json:"templateId"`
	TemplateTitle string              `json:"templateTitle"`
	Dirty         bool                `json:"dirty"`
	Style         store.TemplateStyle `json:"style"`
	Presets       []templateBrief     `json:"presets"`
	Templates     []templateBrief     `json:"templates"`
}

func (b *Bridge) templates() ([]templateBrief, []templateBrief) {
	presets := make([]templateBrief, 0, 8)
	for _, tpl := range store.BuiltinTemplates() {
		presets = append(presets, templateBrief{ID: tpl.Key, Title: tpl.Title, Builtin: true})
	}
	var mine []templateBrief
	if b.store != nil {
		if list, err := b.store.ListResumeTemplates(); err == nil {
			for _, tpl := range list {
				mine = append(mine, templateBrief{ID: strconv.FormatInt(tpl.ID, 10), Title: tpl.Title})
			}
		}
	}
	return presets, mine
}

func (b *Bridge) styleGet() (styleView, error) {
	presets, mine := b.templates()
	view := styleView{Presets: presets, Templates: mine}

	if binding := b.activeDesign(); binding != nil {
		return styleView{
			Bound:         true,
			ResumeID:      binding.ResumeID,
			ResumeName:    binding.ResumeName,
			TemplateID:    binding.TemplateID,
			TemplateTitle: binding.TemplateTitle,
			Dirty:         binding.Dirty,
			Style:         binding.Style,
			Presets:       presets,
			Templates:     mine,
		}, nil
	}

	// 没绑定也能读：取当前生效简历的已保存样式，方便模型先做方案。
	if b.store != nil {
		if resume, err := b.store.LatestResume(); err == nil && resume != nil {
			view.ResumeID = resume.ID
			view.ResumeName = strings.TrimSpace(resume.Name)
			view.TemplateID = resume.TemplateID
			view.Style = store.ResolveStyle(resume.TemplateID, resume.Style)
			if view.TemplateID != "" {
				view.TemplateTitle = titleOf(view.TemplateID, presets, mine)
			}
		}
	}
	return view, nil
}

func titleOf(id string, presets, mine []templateBrief) string {
	for _, tpl := range presets {
		if tpl.ID == id {
			return tpl.Title
		}
	}
	for _, tpl := range mine {
		if tpl.ID == id {
			return tpl.Title
		}
	}
	return id
}

// stylePatch 只带用户显式给出的字段；零值不会覆盖原值。
type stylePatch struct {
	NameAlign   *string  `json:"nameAlign"`
	NameSize    *float64 `json:"nameSize"`
	FontSize    *float64 `json:"fontSize"`
	LineHeight  *float64 `json:"lineHeight"`
	Heading     *string  `json:"heading"`
	EntryLayout *string  `json:"entryLayout"`
	EntryAccent *string  `json:"entryAccent"`
	Tags        *string  `json:"tags"`
	Bullet      *string  `json:"bullet"`
	MetaSep     *string  `json:"metaSep"`
	SectionGap  *float64 `json:"sectionGap"`
	MarginX     *float64 `json:"marginX"`
	MarginY     *float64 `json:"marginY"`
	TextColor   *string  `json:"textColor"`
	MutedColor  *string  `json:"mutedColor"`
	AccentColor *string  `json:"accentColor"`
}

type styleUpdateResult struct {
	Style   store.TemplateStyle `json:"style"`
	Changed []string            `json:"changed"`
	Note    string              `json:"note"`
}

func (b *Bridge) styleUpdate(callerSession string, args json.RawMessage) (styleUpdateResult, error) {
	var patch stylePatch
	if err := json.Unmarshal(args, &patch); err != nil {
		return styleUpdateResult{}, fmt.Errorf("参数格式不对：%w", err)
	}
	// 兼容 {"changes": {...}} 包装，方便模型按语义传参。
	var wrapped struct {
		Changes *stylePatch `json:"changes"`
	}
	if err := json.Unmarshal(args, &wrapped); err == nil && wrapped.Changes != nil && isEmptyPatch(patch) {
		patch = *wrapped.Changes
	}

	var changed []string
	next, err := b.updateDesign(callerSession, func(d *DesignBinding) error {
		var applyErr error
		changed, applyErr = applyStylePatch(&d.Style, patch)
		if applyErr != nil {
			return applyErr
		}
		if len(changed) == 0 {
			return errors.New("没有可应用的字段")
		}
		d.Dirty = true
		return nil
	})
	if err != nil {
		return styleUpdateResult{}, err
	}
	b.notify("style", next)
	return styleUpdateResult{
		Style:   next.Style,
		Changed: changed,
		Note:    "已实时应用到设计预览，尚未保存；需要落库时调用 resume_design_save",
	}, nil
}

func isEmptyPatch(p stylePatch) bool {
	return p.NameAlign == nil && p.NameSize == nil && p.FontSize == nil && p.LineHeight == nil &&
		p.Heading == nil && p.EntryLayout == nil && p.EntryAccent == nil && p.Tags == nil &&
		p.Bullet == nil && p.MetaSep == nil && p.SectionGap == nil && p.MarginX == nil &&
		p.MarginY == nil && p.TextColor == nil && p.MutedColor == nil && p.AccentColor == nil
}

func applyStylePatch(style *store.TemplateStyle, patch stylePatch) ([]string, error) {
	changed := make([]string, 0, 8)

	setEnum := func(label string, value *string, allowed []string, target *string) error {
		if value == nil {
			return nil
		}
		v := strings.TrimSpace(*value)
		for _, candidate := range allowed {
			if v == candidate {
				*target = v
				changed = append(changed, label)
				return nil
			}
		}
		return fmt.Errorf("%s 取值不合法：%q（允许 %s）", label, *value, strings.Join(allowed, " / "))
	}
	setNumber := func(label string, value *float64, min, max float64, target *float64) error {
		if value == nil {
			return nil
		}
		if *value < min || *value > max {
			return fmt.Errorf("%s 超出范围：%v（允许 %v ~ %v）", label, *value, min, max)
		}
		*target = *value
		changed = append(changed, label)
		return nil
	}
	setColor := func(label string, value *string, target *string) error {
		if value == nil {
			return nil
		}
		v := normalizeHex(*value)
		if v == "" {
			return fmt.Errorf("%s 需要是 #rrggbb 颜色，收到 %q", label, *value)
		}
		*target = v
		changed = append(changed, label)
		return nil
	}

	for _, err := range []error{
		setEnum("姓名对齐", patch.NameAlign, []string{"left", "center"}, &style.NameAlign),
		setNumber("姓名字号", patch.NameSize, 18, 24, &style.NameSize),
		setNumber("正文字号", patch.FontSize, 8.4, 10.4, &style.FontSize),
		setNumber("行高", patch.LineHeight, 1.35, 1.8, &style.LineHeight),
		setEnum("分区标题样式", patch.Heading, []string{"plain", "rule", "accentRule", "boxed"}, &style.Heading),
		setEnum("条目布局", patch.EntryLayout, []string{"inline", "stacked"}, &style.EntryLayout),
		setEnum("条目装饰", patch.EntryAccent, []string{"none", "rule", "band"}, &style.EntryAccent),
		setEnum("技能标签", patch.Tags, []string{"inline", "comma"}, &style.Tags),
		setEnum("要点符号", patch.Bullet, []string{"dot", "dash"}, &style.Bullet),
		setEnum("元信息分隔", patch.MetaSep, []string{"dot", "pipe"}, &style.MetaSep),
		setNumber("分区间距", patch.SectionGap, 2.5, 6.5, &style.SectionGap),
		setNumber("左右页边距", patch.MarginX, 12, 22, &style.MarginX),
		setNumber("上下页边距", patch.MarginY, 10, 20, &style.MarginY),
		setColor("正文色", patch.TextColor, &style.TextColor),
		setColor("次要色", patch.MutedColor, &style.MutedColor),
		setColor("强调色", patch.AccentColor, &style.AccentColor),
	} {
		if err != nil {
			return nil, err
		}
	}
	return changed, nil
}

func normalizeHex(value string) string {
	v := strings.TrimSpace(value)
	if len(v) == 4 && v[0] == '#' {
		// #abc 展开成 #aabbcc
		v = "#" + strings.Repeat(v[1:2], 2) + strings.Repeat(v[2:3], 2) + strings.Repeat(v[3:4], 2)
	}
	if len(v) != 7 || v[0] != '#' {
		return ""
	}
	for i := 1; i < len(v); i++ {
		c := v[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			continue
		}
		return ""
	}
	return strings.ToLower(v)
}

func (b *Bridge) templateApply(callerSession string, args json.RawMessage) (styleUpdateResult, error) {
	var body struct {
		TemplateID string `json:"templateId"`
		ID         string `json:"id"`
	}
	if err := json.Unmarshal(args, &body); err != nil {
		return styleUpdateResult{}, fmt.Errorf("参数格式不对：%w", err)
	}
	id := strings.TrimSpace(body.TemplateID)
	if id == "" {
		id = strings.TrimSpace(body.ID)
	}
	if id == "" {
		return styleUpdateResult{}, errors.New("缺少 templateId（可用预设如 preset:teal，或 resume_style_get 返回的用户模板 ID）")
	}

	title, style, err := b.resolveTemplate(id)
	if err != nil {
		return styleUpdateResult{}, err
	}

	next, err := b.updateDesign(callerSession, func(d *DesignBinding) error {
		d.Style = style
		d.TemplateID = id
		d.TemplateTitle = title
		d.Dirty = true
		return nil
	})
	if err != nil {
		return styleUpdateResult{}, err
	}
	b.notify("style", next)
	return styleUpdateResult{
		Style:   next.Style,
		Changed: []string{"整套模板：" + title},
		Note:    "已套用到设计预览，尚未保存；需要落库时调用 resume_design_save",
	}, nil
}

func (b *Bridge) resolveTemplate(id string) (string, store.TemplateStyle, error) {
	for _, tpl := range store.BuiltinTemplates() {
		if tpl.Key == id {
			return tpl.Title, tpl.Style, nil
		}
	}
	if b.store == nil {
		return "", store.TemplateStyle{}, fmt.Errorf("未知模板：%s", id)
	}
	numeric, err := strconv.ParseInt(id, 10, 64)
	if err != nil {
		return "", store.TemplateStyle{}, fmt.Errorf("未知模板：%s", id)
	}
	list, err := b.store.ListResumeTemplates()
	if err != nil {
		return "", store.TemplateStyle{}, err
	}
	for _, tpl := range list {
		if tpl.ID == numeric {
			return tpl.Title, store.ResolveStyle("", &tpl.Style), nil
		}
	}
	return "", store.TemplateStyle{}, fmt.Errorf("模板不存在：%s", id)
}

type designSaveResult struct {
	OK bool `json:"ok"`
	// Pending=true 表示已向用户发出确认请求、尚未落库（见 EventDesignConfirm）
	Pending       bool   `json:"pending,omitempty"`
	ResumeID      int64  `json:"resumeId"`
	TemplateID    string `json:"templateId"`
	TemplateTitle string `json:"templateTitle"`
	Note          string `json:"note"`
}

/** designSave 不再直接落库：登记待确认项并发事件，等用户在前端点击确认后
 *  ConfirmPending → executeDesignSave 才写入。提示注入最多驱动到「发起请求」，真人确认是唯一落库门。 */
func (b *Bridge) designSave(callerSession string) (designSaveResult, error) {
	binding := b.activeDesign()
	if binding == nil {
		return designSaveResult{}, errors.New("当前没有绑定的设计工作区，无法保存；请让用户打开「简历 → 模板 → 设计参数」")
	}
	if callerSession == "" || callerSession != binding.SessionID {
		return designSaveResult{}, errors.New("该保存只能在绑定了设计工作区的会话中调用，请在设计页的 AI 助手中操作")
	}
	if binding.ResumeID <= 0 {
		return designSaveResult{}, errors.New("当前没有选中的简历，无法保存设计")
	}
	if b.store == nil {
		return designSaveResult{}, errors.New("本地数据不可用")
	}
	b.registerPendingConfirm("design_save", binding, "", binding.Style)
	return designSaveResult{
		Pending: true,
		Note:    "已向用户发起保存确认，等待用户在设计页点击「确认保存」；未确认前不要声称已保存，也不要重复调用本工具。",
	}, nil
}

func (b *Bridge) executeDesignSave(callerSession string, expectedSeq uint64) (designSaveResult, error) {
	// 持锁完成「校验序号 → 落库 → 回写」：期间 BindDesign（前端同步）被挡住，
	// 不会出现旧快照已落库后又把新草稿覆盖回 Dirty=true 的回写竞态。
	b.mu.Lock()
	var binding *DesignBinding
	for _, candidate := range b.designs {
		if binding == nil || isNewerBinding(candidate, binding) {
			binding = candidate
		}
	}
	if binding == nil {
		b.mu.Unlock()
		return designSaveResult{}, errors.New("当前没有绑定的设计工作区，无法保存；请让用户打开「简历 → 模板 → 设计参数」")
	}
	if callerSession == "" || callerSession != binding.SessionID {
		b.mu.Unlock()
		return designSaveResult{}, errors.New("该保存只能在绑定了设计工作区的会话中调用，请在设计页的 AI 助手中操作")
	}
	if expectedSeq != 0 && binding.Seq != expectedSeq {
		b.mu.Unlock()
		return designSaveResult{}, errors.New("草稿已变化，本次确认未应用，请让 AI 重新发起保存")
	}
	if binding.ResumeID <= 0 {
		b.mu.Unlock()
		return designSaveResult{}, errors.New("当前没有选中的简历，无法保存设计")
	}
	if b.store == nil {
		b.mu.Unlock()
		return designSaveResult{}, errors.New("本地数据不可用")
	}
	snapshot := *binding
	saved, err := b.store.SaveResumeDesign(snapshot.ResumeID, snapshot.TemplateID, snapshot.Style)
	if err != nil {
		b.mu.Unlock()
		return designSaveResult{}, err
	}
	b.seqCounter++
	binding.Dirty = false
	binding.UpdatedAt = time.Now().UnixMilli()
	binding.Seq = b.seqCounter
	result := *binding
	b.mu.Unlock()

	b.notify("saved", &result)

	name := result.ResumeName
	if name == "" && saved != nil {
		name = strings.TrimSpace(saved.Name)
	}
	return designSaveResult{
		OK:            true,
		ResumeID:      result.ResumeID,
		TemplateID:    result.TemplateID,
		TemplateTitle: result.TemplateTitle,
		Note:          fmt.Sprintf("已保存到简历「%s」的当前版本（内容未改动）", fallback(name, "当前简历")),
	}, nil
}

type templateSaveResult struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	Builtin bool   `json:"builtin"`
	// Pending=true 表示已向用户发出确认请求、尚未创建模板
	Pending bool   `json:"pending,omitempty"`
	Note    string `json:"note"`
}

func (b *Bridge) templateSave(callerSession string, args json.RawMessage) (templateSaveResult, error) {
	var body struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(args, &body); err != nil {
		return templateSaveResult{}, fmt.Errorf("参数格式不对：%w", err)
	}
	binding := b.activeDesign()
	if binding == nil {
		return templateSaveResult{}, errors.New("当前没有绑定的设计工作区，无法存为模板；请让用户打开「简历 → 模板 → 设计参数」")
	}
	if callerSession == "" || callerSession != binding.SessionID {
		return templateSaveResult{}, errors.New("该工具只能在绑定了设计工作区的会话中调用，请在设计页的 AI 助手中操作")
	}
	// 快照拷贝：后续读 Style 时不受期间 BindDesign 替换原对象的影响
	binding = func() *DesignBinding { cp := *binding; return &cp }()
	if b.store == nil {
		return templateSaveResult{}, errors.New("本地数据不可用")
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		baseTitle := strings.TrimSpace(binding.TemplateTitle)
		if baseTitle == "" {
			baseTitle = "我的模板"
		}
		title = baseTitle + "（AI 调整）"
	}
	// 与 design_save 同一确认门：先登记待确认并通知用户，确认后才创建模板
	b.registerPendingConfirm("template_save", binding, title, binding.Style)
	return templateSaveResult{
		Title:   title,
		Pending: true,
		Note:    "已向用户发起确认，等待用户点击确认后才会存为模板；未确认前不要声称已保存。",
	}, nil
}

// WriteDesignContext 把当前设计工作区写进会话目录的 context/design.md。
// 模型每次发消息前都能看到最新样式，不必先调 resume_style_get。
func (b *Bridge) WriteDesignContext(conversationDir string) error {
	contextDir := filepath.Join(conversationDir, "context")
	if err := os.MkdirAll(contextDir, 0o700); err != nil {
		return err
	}
	return atomicfile.WriteFile(filepath.Join(contextDir, "design.md"), []byte(b.designMarkdown()), 0o600)
}

func (b *Bridge) designMarkdown() string {
	view, _ := b.styleGet()
	presets, mine := b.templates()

	var sb strings.Builder
	sb.WriteString("# 简历模板设计工作区\n\n")
	if view.Bound {
		sb.WriteString(fmt.Sprintf("- 绑定状态：已绑定（简历：%s / 模板：%s）\n", fallback(view.ResumeName, "未命名"), fallback(view.TemplateTitle, view.TemplateID)))
		if view.Dirty {
			sb.WriteString("- 当前有未保存的设计改动（实时预览已生效，数据库未写入）\n")
		} else {
			sb.WriteString("- 当前设计与已保存版本一致\n")
		}
		sb.WriteString("- 可以直接用 mcp__jobdesk__resume_style_update / mcp__jobdesk__resume_template_apply 调整，改动会实时出现在设计预览里；用户确认后再 mcp__jobdesk__resume_design_save 落库。\n")
	} else {
		sb.WriteString("- 绑定状态：未绑定。用户没有停留在「简历 → 模板 → 设计参数」页面时，写类工具会返回错误，需要先让用户打开该页面。\n")
		if view.ResumeID > 0 {
			sb.WriteString(fmt.Sprintf("- 读取到当前简历「%s」已保存的样式（只读参考）。\n", fallback(view.ResumeName, "未命名")))
		}
	}

	sb.WriteString("\n## 当前样式参数\n\n")
	sb.WriteString("| 字段 | 当前值 | 允许取值 / 范围 | 说明 |\n| --- | --- | --- | --- |\n")
	values := styleFieldValues(view.Style)
	for _, doc := range styleFieldDocs {
		sb.WriteString(fmt.Sprintf("| `%s`（%s） | `%v` | %s | %s |\n", doc.key, doc.label, values[doc.key], doc.allowed, doc.note))
	}

	sb.WriteString("\n## 内置模板（resume_template_apply 可直接用这些 ID）\n\n")
	for _, tpl := range presets {
		sb.WriteString(fmt.Sprintf("- `%s`：%s\n", tpl.ID, tpl.Title))
	}
	if len(mine) > 0 {
		sb.WriteString("\n## 我的模板\n\n")
		for _, tpl := range mine {
			sb.WriteString(fmt.Sprintf("- `%s`：%s\n", tpl.ID, tpl.Title))
		}
	}

	sb.WriteString("\n## 工具\n\n")
	sb.WriteString("- `mcp__jobdesk__resume_style_update`：只传要改的字段（如 {\"accentColor\":\"#2563eb\",\"heading\":\"accentRule\"}），其余保持不动。\n")
	sb.WriteString("- `mcp__jobdesk__resume_template_apply`：整套换成某个模板的样式。\n")
	sb.WriteString("- `mcp__jobdesk__resume_design_save`：把当前设计草稿写入当前简历（用户要「保存」时再调）。\n")
	sb.WriteString("- `mcp__jobdesk__resume_template_save`：把当前设计存成「我的模板」，需要 title。\n")

	return sb.String()
}

type styleFieldDoc struct {
	key     string
	label   string
	allowed string
	note    string
}

var styleFieldDocs = []styleFieldDoc{
	{"nameAlign", "姓名对齐", "left / center", "姓名一行的对齐方式"},
	{"nameSize", "姓名字号", "18 ~ 24（pt）", "姓名文字大小"},
	{"fontSize", "正文字号", "8.4 ~ 10.4（pt）", "其余字号都由它派生"},
	{"lineHeight", "行高", "1.35 ~ 1.8", "正文行间距倍数"},
	{"heading", "分区标题样式", "plain / rule / accentRule / boxed", "plain=仅标题，rule=细线，accentRule=强调色细线，boxed=色块标题"},
	{"entryLayout", "条目布局", "inline / stacked", "inline=单行（时间右对齐），stacked=两行（时间在标题下）"},
	{"entryAccent", "条目装饰", "none / rule / band", "none=无，rule=细分隔线，band=标题底色"},
	{"tags", "技能标签", "inline / comma", "inline=圆点连排，comma=顿号连排"},
	{"bullet", "要点符号", "dot / dash", "经历要点的符号"},
	{"metaSep", "元信息分隔", "dot / pipe", "公司/时间等信息的间隔符"},
	{"sectionGap", "分区间距", "2.5 ~ 6.5（mm）", "各分区之间的留白"},
	{"marginX", "左右页边距", "12 ~ 22（mm）", "纸张左右边距"},
	{"marginY", "上下页边距", "10 ~ 20（mm）", "纸张上下边距"},
	{"textColor", "正文色", "#rrggbb", "正文文字颜色"},
	{"mutedColor", "次要色", "#rrggbb", "时间、次要信息与细线颜色"},
	{"accentColor", "强调色", "#rrggbb", "强调线、标题底色与标签颜色"},
}

func styleFieldValues(style store.TemplateStyle) map[string]any {
	return map[string]any{
		"nameAlign":   style.NameAlign,
		"nameSize":    style.NameSize,
		"fontSize":    style.FontSize,
		"lineHeight":  style.LineHeight,
		"heading":     style.Heading,
		"entryLayout": style.EntryLayout,
		"entryAccent": style.EntryAccent,
		"tags":        style.Tags,
		"bullet":      style.Bullet,
		"metaSep":     style.MetaSep,
		"sectionGap":  style.SectionGap,
		"marginX":     style.MarginX,
		"marginY":     style.MarginY,
		"textColor":   style.TextColor,
		"mutedColor":  style.MutedColor,
		"accentColor": style.AccentColor,
	}
}

func validSessionID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, r := range id {
		ok := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
		if !ok {
			return false
		}
	}
	return true
}

func fallback(value, def string) string {
	if strings.TrimSpace(value) == "" {
		return def
	}
	return strings.TrimSpace(value)
}
