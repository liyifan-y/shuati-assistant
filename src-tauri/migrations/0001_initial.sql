-- 0001_initial.sql — CPA 本地刷题初始 schema
-- 约定：ID 为 UUID 字符串；时间为 UTC RFC 3339；PDF 页码从 1 开始。
-- 迁移由 db.rs 在事务中执行，失败自动回滚；schema_migrations 记录已应用版本。

CREATE TABLE platforms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_platforms_name ON platforms(name);

CREATE TABLE subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_subjects_name ON subjects(name);

CREATE TABLE materials (
  id TEXT PRIMARY KEY,
  platform_id TEXT NOT NULL REFERENCES platforms(id) ON DELETE RESTRICT,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_materials_parent ON materials(platform_id, subject_id, sort_index);

CREATE TABLE source_documents (
  id TEXT PRIMARY KEY,
  material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('question', 'answer', 'mixed')),
  file_name TEXT NOT NULL,
  stored_rel_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 0,
  document_type TEXT NOT NULL DEFAULT 'text' CHECK (document_type IN ('text', 'scanned', 'mixed')),
  encrypted INTEGER NOT NULL DEFAULT 0,
  preflight_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_sources_material ON source_documents(material_id);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  page_start INTEGER NOT NULL CHECK (page_start >= 1),
  page_end INTEGER NOT NULL CHECK (page_end >= page_start),
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chapters_material ON chapters(material_id, sort_index);

-- 逐页文本缓存：PDF 原生文本层或 OCR 文本（from_ocr = 1）
CREATE TABLE page_texts (
  source_id TEXT NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  text TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  from_ocr INTEGER NOT NULL DEFAULT 0,
  ocr_quality REAL,
  ocr_quality_label TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, page_number)
);

-- 解析任务
CREATE TABLE parse_jobs (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  options_json TEXT NOT NULL,
  current_block INTEGER NOT NULL DEFAULT 0,
  total_blocks INTEGER NOT NULL DEFAULT 0,
  completed_blocks INTEGER NOT NULL DEFAULT 0,
  failed_blocks INTEGER NOT NULL DEFAULT 0,
  suspicious_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_yuan REAL NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_parse_jobs_chapter ON parse_jobs(chapter_id, created_at);

CREATE TABLE parse_blocks (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES parse_jobs(id) ON DELETE CASCADE,
  block_index INTEGER NOT NULL,
  page_start INTEGER NOT NULL CHECK (page_start >= 1),
  page_end INTEGER NOT NULL CHECK (page_end >= page_start),
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
  cache_key TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  cache_hit INTEGER NOT NULL DEFAULT 0,
  question_count INTEGER NOT NULL DEFAULT 0,
  suspicious_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  raw_response TEXT,
  parsed_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, block_index)
);
CREATE INDEX idx_parse_blocks_job ON parse_blocks(job_id, block_index);

-- 块级缓存：key 覆盖源文件 hash、页范围/文本 hash、提示词版本、schema 版本、provider/model/参数
CREATE TABLE parse_cache (
  cache_key TEXT PRIMARY KEY,
  raw_response TEXT NOT NULL,
  parsed_json TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 题目（软删除：deleted_at 非空即视为删除，保留答题历史）
CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  display_no TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('single_choice', 'multiple_choice', 'unsupported')),
  stem TEXT NOT NULL,
  correct_keys_json TEXT NOT NULL DEFAULT '[]',
  explanation TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'confirmed', 'flagged')),
  warnings_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'ai',
  origin_job_id TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_questions_chapter ON questions(chapter_id, sort_index);
CREATE INDEX idx_questions_status ON questions(review_status);

CREATE TABLE question_options (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (question_id, key)
);

CREATE TABLE question_sources (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('question', 'answer', 'mixed')),
  page_start INTEGER NOT NULL CHECK (page_start >= 1),
  page_end INTEGER NOT NULL CHECK (page_end >= page_start),
  excerpt TEXT,
  origin TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_question_sources_question ON question_sources(question_id);

-- 已校对/合并/回滚等历史快照
CREATE TABLE question_versions (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  origin TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_question_versions_question ON question_versions(question_id, revision);

-- 重解析/重跑产生的新候选版本，等待用户对比选用，不覆盖原题
CREATE TABLE question_candidates (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  job_id TEXT,
  block_id TEXT,
  display_no TEXT NOT NULL,
  kind TEXT NOT NULL,
  stem TEXT NOT NULL,
  options_json TEXT NOT NULL,
  correct_keys_json TEXT NOT NULL,
  explanation TEXT,
  warnings_json TEXT NOT NULL,
  confidence REAL,
  sources_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'adopted', 'discarded')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_question_candidates_question ON question_candidates(question_id, status);

-- 练习
CREATE TABLE practice_sessions (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('practice', 'random', 'wrong_only', 'tag_only')),
  filter_json TEXT NOT NULL,
  target_count INTEGER,
  question_ids_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'abandoned')),
  current_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_sessions_status ON practice_sessions(status, updated_at);

CREATE TABLE attempts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_keys_json TEXT NOT NULL,
  is_correct INTEGER NOT NULL,
  question_revision INTEGER NOT NULL DEFAULT 0,
  answered_at TEXT NOT NULL,
  UNIQUE (session_id, question_id)
);
CREATE INDEX idx_attempts_question ON attempts(question_id);
CREATE INDEX idx_attempts_session ON attempts(session_id);

-- 错题：只维护当前复习状态；每次作答历史在 attempts
CREATE TABLE wrong_items (
  question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  wrong_count INTEGER NOT NULL DEFAULT 0,
  first_wrong_at TEXT NOT NULL,
  last_wrong_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'mastered', 'removed')),
  reason_tags_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

-- 标记：与错题状态互相独立
CREATE TABLE question_tags (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  tag TEXT NOT NULL CHECK (tag IN ('important', 'doubtful', 'mastered')),
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (question_id, tag)
);

-- OCR 任务与逐页结果
CREATE TABLE ocr_jobs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
  page_numbers_json TEXT NOT NULL,
  total_pages INTEGER NOT NULL DEFAULT 0,
  completed_pages INTEGER NOT NULL DEFAULT 0,
  failed_pages INTEGER NOT NULL DEFAULT 0,
  current_page INTEGER,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_ocr_jobs_source ON ocr_jobs(source_id, created_at);

CREATE TABLE ocr_page_results (
  source_id TEXT NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  text TEXT NOT NULL,
  blocks_json TEXT NOT NULL,
  avg_confidence REAL NOT NULL,
  char_count INTEGER NOT NULL,
  garbled_ratio REAL NOT NULL,
  quality TEXT NOT NULL CHECK (quality IN ('good', 'fair', 'poor')),
  quality_reasons_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_id, page_number)
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
