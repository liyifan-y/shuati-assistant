-- 0003_discipline_hierarchy.sql — 四级目录：学科 → 平台 → 科目 → 章节
-- 旧数据全部归入默认学科「注册会计师」；原先全局共享的科目按平台各复制一份，
-- 每个平台拥有独立的科目列表（不再出现「加一个科目所有平台都一样」的问题）。
-- db.rs 的迁移执行器会在迁移期间临时关闭外键，提交前执行 PRAGMA foreign_key_check。

CREATE TABLE disciplines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_disciplines_name ON disciplines(name);

-- 默认学科承接所有既有平台与科目
INSERT INTO disciplines(id, name, sort_index, created_at, updated_at)
VALUES ('00000000-0000-4000-8000-000000000001', '注册会计师', 0,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

ALTER TABLE platforms ADD COLUMN discipline_id TEXT REFERENCES disciplines(id) ON DELETE RESTRICT;
UPDATE platforms SET discipline_id = '00000000-0000-4000-8000-000000000001' WHERE discipline_id IS NULL;
DROP INDEX IF EXISTS idx_platforms_name;
CREATE UNIQUE INDEX idx_platforms_discipline_name ON platforms(discipline_id, name);
CREATE INDEX idx_platforms_discipline_sort ON platforms(discipline_id, sort_index);

ALTER TABLE subjects ADD COLUMN platform_id TEXT REFERENCES platforms(id) ON DELETE CASCADE;
-- 先移除旧的全局名称唯一索引，否则复制同名科目会冲突
DROP INDEX IF EXISTS idx_subjects_name;

-- 为每个平台复制一份旧科目（旧科目 platform_id 为空）
INSERT INTO subjects(id, name, sort_index, platform_id, created_at, updated_at)
SELECT
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
  s.name, s.sort_index, p.id, s.created_at, s.updated_at
FROM platforms p CROSS JOIN subjects s
WHERE s.platform_id IS NULL;

-- 把每个资料引用的旧科目换成它所在平台的同名新科目
UPDATE materials
SET subject_id = (
  SELECT ns.id
  FROM subjects ns
  JOIN subjects os ON os.platform_id IS NULL AND os.name = ns.name
  WHERE ns.platform_id = materials.platform_id AND os.id = materials.subject_id
)
WHERE EXISTS (
  SELECT 1
  FROM subjects ns
  JOIN subjects os ON os.platform_id IS NULL AND os.name = ns.name
  WHERE ns.platform_id = materials.platform_id AND os.id = materials.subject_id
);

DELETE FROM subjects WHERE platform_id IS NULL;

CREATE UNIQUE INDEX idx_subjects_platform_name ON subjects(platform_id, name);
CREATE INDEX idx_subjects_platform_sort ON subjects(platform_id, sort_index);
