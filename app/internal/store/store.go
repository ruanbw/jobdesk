package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	_ "modernc.org/sqlite"
)

// 时间统一用毫秒，和扩展侧的 Date.now() 对齐。
const retentionDays = 30
const maxJobs = 200

type Job struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Salary      string   `json:"salary"`
	Company     string   `json:"company"`
	Meta        []string `json:"meta"`
	Tags        []string `json:"tags"`
	Description string   `json:"description"`
	URL         string   `json:"url"`
	Visits      int      `json:"visits"`
	FirstSeen   int64    `json:"firstSeen"`
	LastSeen    int64    `json:"lastSeen"`
}

type Section struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Text  string `json:"text"`
}

type Resume struct {
	Name     string    `json:"name"`
	Phone    string    `json:"phone"`
	Email    string    `json:"email"`
	Sections []Section `json:"sections"`
	Text     string    `json:"text"`
	URL      string    `json:"url"`
	SyncedAt int64     `json:"syncedAt"`
}

// Provider 是用户配置的一个模型平台（密钥按用户选择明文存库）
type Provider struct {
	ID           string   `json:"id"`
	PresetID     string   `json:"presetId"`
	Name         string   `json:"name"`
	Kind         string   `json:"kind"`
	BaseURL      string   `json:"baseUrl"`
	APIKey       string   `json:"apiKey"`
	Models       []string `json:"models"`
	DefaultModel string   `json:"defaultModel"`
	UpdatedAt    int64    `json:"updatedAt"`
}

type Store struct {
	db *sql.DB
}

const schema = `
CREATE TABLE IF NOT EXISTS jobs (
	id          TEXT PRIMARY KEY,
	title       TEXT NOT NULL DEFAULT '',
	salary      TEXT NOT NULL DEFAULT '',
	company     TEXT NOT NULL DEFAULT '',
	meta        TEXT NOT NULL DEFAULT '[]',
	tags        TEXT NOT NULL DEFAULT '[]',
	description TEXT NOT NULL DEFAULT '',
	url         TEXT NOT NULL DEFAULT '',
	visits      INTEGER NOT NULL DEFAULT 0,
	first_seen  INTEGER NOT NULL,
	last_seen   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS visits (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	job_id     TEXT NOT NULL,
	visited_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visits_job ON visits(job_id);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen DESC);
CREATE TABLE IF NOT EXISTS settings (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS conversations (
	id         TEXT PRIMARY KEY,
	title      TEXT NOT NULL DEFAULT '',
	model      TEXT NOT NULL DEFAULT '',
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
	id            TEXT PRIMARY KEY,
	preset_id     TEXT NOT NULL DEFAULT '',
	name          TEXT NOT NULL DEFAULT '',
	kind          TEXT NOT NULL DEFAULT 'openai',
	base_url      TEXT NOT NULL DEFAULT '',
	api_key       TEXT NOT NULL DEFAULT '',
	models        TEXT NOT NULL DEFAULT '[]',
	default_model TEXT NOT NULL DEFAULT '',
	updated_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resumes (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	name      TEXT NOT NULL DEFAULT '',
	phone     TEXT NOT NULL DEFAULT '',
	email     TEXT NOT NULL DEFAULT '',
	sections  TEXT NOT NULL DEFAULT '[]',
	text      TEXT NOT NULL DEFAULT '',
	url       TEXT NOT NULL DEFAULT '',
	synced_at INTEGER NOT NULL
);
`

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) UpsertJob(job Job) error {
	if job.ID == "" {
		return errors.New("job.id 不能为空")
	}
	now := nowMillis()
	if job.FirstSeen == 0 {
		job.FirstSeen = now
	}
	if job.LastSeen == 0 {
		job.LastSeen = now
	}
	meta, _ := json.Marshal(orEmpty(job.Meta))
	tags, _ := json.Marshal(orEmpty(job.Tags))

	// 抓空的字段不覆盖库里的旧值
	_, err := s.db.Exec(`
INSERT INTO jobs (id, title, salary, company, meta, tags, description, url, visits, first_seen, last_seen)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	title       = CASE WHEN excluded.title <> '' THEN excluded.title ELSE jobs.title END,
	salary      = CASE WHEN excluded.salary <> '' THEN excluded.salary ELSE jobs.salary END,
	company     = CASE WHEN excluded.company <> '' THEN excluded.company ELSE jobs.company END,
	meta        = CASE WHEN excluded.meta <> '[]' THEN excluded.meta ELSE jobs.meta END,
	tags        = CASE WHEN excluded.tags <> '[]' THEN excluded.tags ELSE jobs.tags END,
	description = CASE WHEN excluded.description <> '' THEN excluded.description ELSE jobs.description END,
	url         = CASE WHEN excluded.url <> '' THEN excluded.url ELSE jobs.url END,
	last_seen   = excluded.last_seen`,
		job.ID, job.Title, job.Salary, job.Company, string(meta), string(tags), job.Description, job.URL, job.FirstSeen, job.LastSeen)
	return err
}

func (s *Store) AddVisit(jobID string, at int64) error {
	if at == 0 {
		at = nowMillis()
	}
	if _, err := s.db.Exec(`INSERT INTO visits (job_id, visited_at) VALUES (?, ?)`, jobID, at); err != nil {
		return err
	}
	_, err := s.db.Exec(`UPDATE jobs SET visits = visits + 1, last_seen = ? WHERE id = ?`, at, jobID)
	return err
}

func (s *Store) ListJobs(limit int) ([]Job, error) {
	if limit <= 0 || limit > maxJobs {
		limit = maxJobs
	}
	rows, err := s.db.Query(`
SELECT id, title, salary, company, meta, tags, description, url, visits, first_seen, last_seen
FROM jobs ORDER BY last_seen DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	jobs := make([]Job, 0, limit)
	for rows.Next() {
		var job Job
		var meta, tags string
		if err := rows.Scan(&job.ID, &job.Title, &job.Salary, &job.Company, &meta, &tags,
			&job.Description, &job.URL, &job.Visits, &job.FirstSeen, &job.LastSeen); err != nil {
			return nil, err
		}
		json.Unmarshal([]byte(meta), &job.Meta)
		json.Unmarshal([]byte(tags), &job.Tags)
		jobs = append(jobs, job)
	}
	return jobs, rows.Err()
}

func (s *Store) SaveResume(resume Resume) error {
	if resume.SyncedAt == 0 {
		resume.SyncedAt = nowMillis()
	}
	sections, _ := json.Marshal(orEmptySections(resume.Sections))
	_, err := s.db.Exec(`
INSERT INTO resumes (name, phone, email, sections, text, url, synced_at)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		resume.Name, resume.Phone, resume.Email, string(sections), resume.Text, resume.URL, resume.SyncedAt)
	return err
}

func (s *Store) LatestResume() (*Resume, error) {
	var resume Resume
	var sections string
	err := s.db.QueryRow(`
SELECT name, phone, email, sections, text, url, synced_at
FROM resumes ORDER BY synced_at DESC LIMIT 1`).
		Scan(&resume.Name, &resume.Phone, &resume.Email, &sections, &resume.Text, &resume.URL, &resume.SyncedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	json.Unmarshal([]byte(sections), &resume.Sections)
	return &resume, nil
}

// Prune 保留最近 30 天、最多 200 条岗位
func (s *Store) Prune(now time.Time) error {
	cutoff := now.AddDate(0, 0, -retentionDays).UnixMilli()
	if _, err := s.db.Exec(`DELETE FROM visits WHERE visited_at < ?`, cutoff); err != nil {
		return err
	}
	if _, err := s.db.Exec(`DELETE FROM jobs WHERE last_seen < ?`, cutoff); err != nil {
		return err
	}
	_, err := s.db.Exec(`
DELETE FROM jobs WHERE id NOT IN (
	SELECT id FROM jobs ORDER BY last_seen DESC LIMIT ?
)`, maxJobs)
	return err
}

func nowMillis() int64 { return time.Now().UnixMilli() }

func orEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func orEmptySections(values []Section) []Section {
	if values == nil {
		return []Section{}
	}
	return values
}

func newID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

func (s *Store) ListProviders() ([]Provider, error) {
	rows, err := s.db.Query(`
SELECT id, preset_id, name, kind, base_url, api_key, models, default_model, updated_at
FROM providers ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	providers := make([]Provider, 0, 8)
	for rows.Next() {
		var p Provider
		var models string
		if err := rows.Scan(&p.ID, &p.PresetID, &p.Name, &p.Kind, &p.BaseURL, &p.APIKey, &models, &p.DefaultModel, &p.UpdatedAt); err != nil {
			return nil, err
		}
		json.Unmarshal([]byte(models), &p.Models)
		providers = append(providers, p)
	}
	return providers, rows.Err()
}

// UpsertProvider 保存平台配置；id 为空时新建
func (s *Store) UpsertProvider(p Provider) (Provider, error) {
	if p.BaseURL == "" {
		return p, errors.New("baseUrl 不能为空")
	}
	if p.ID == "" {
		p.ID = newID()
	}
	if p.Kind == "" {
		p.Kind = "openai"
	}
	p.UpdatedAt = nowMillis()

	models, _ := json.Marshal(orEmpty(p.Models))
	_, err := s.db.Exec(`
INSERT INTO providers (id, preset_id, name, kind, base_url, api_key, models, default_model, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	preset_id     = excluded.preset_id,
	name          = excluded.name,
	kind          = excluded.kind,
	base_url      = excluded.base_url,
	api_key       = excluded.api_key,
	models        = excluded.models,
	default_model = excluded.default_model,
	updated_at    = excluded.updated_at`,
		p.ID, p.PresetID, p.Name, p.Kind, p.BaseURL, p.APIKey, string(models), p.DefaultModel, p.UpdatedAt)
	return p, err
}

func (s *Store) DeleteProvider(id string) error {
	_, err := s.db.Exec(`DELETE FROM providers WHERE id = ?`, id)
	return err
}

// SaveProviderModels 缓存拉到的模型列表
func (s *Store) SaveProviderModels(id string, models []string) error {
	encoded, _ := json.Marshal(orEmpty(models))
	_, err := s.db.Exec(`UPDATE providers SET models = ?, updated_at = ? WHERE id = ?`, string(encoded), nowMillis(), id)
	return err
}

// Conversation 是一个聊天会话；真正的消息历史存在 pi 的 session 里
type Conversation struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Model     string `json:"model"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
}

func (s *Store) ListConversations() ([]Conversation, error) {
	rows, err := s.db.Query(`
SELECT id, title, model, created_at, updated_at FROM conversations ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]Conversation, 0, 8)
	for rows.Next() {
		var c Conversation
		if err := rows.Scan(&c.ID, &c.Title, &c.Model, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		list = append(list, c)
	}
	return list, rows.Err()
}

func (s *Store) CreateConversation(title, model string) (Conversation, error) {
	now := nowMillis()
	c := Conversation{ID: newID(), Title: title, Model: model, CreatedAt: now, UpdatedAt: now}
	_, err := s.db.Exec(`INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
		c.ID, c.Title, c.Model, c.CreatedAt, c.UpdatedAt)
	return c, err
}

func (s *Store) RenameConversation(id, title string) error {
	_, err := s.db.Exec(`UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?`, title, nowMillis(), id)
	return err
}

func (s *Store) TouchConversation(id string) error {
	_, err := s.db.Exec(`UPDATE conversations SET updated_at = ? WHERE id = ?`, nowMillis(), id)
	return err
}

func (s *Store) DeleteConversation(id string) error {
	_, err := s.db.Exec(`DELETE FROM conversations WHERE id = ?`, id)
	return err
}

// Setting 读一个设置项；不存在时返回 fallback。
func (s *Store) Setting(key, fallback string) string {
	var value string
	if err := s.db.QueryRow(`SELECT value FROM settings WHERE key = ?`, key).Scan(&value); err != nil {
		return fallback
	}
	if value == "" {
		return fallback
	}
	return value
}

func (s *Store) SetSetting(key, value string) error {
	_, err := s.db.Exec(`
INSERT INTO settings (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}
