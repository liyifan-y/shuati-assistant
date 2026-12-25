#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
直接把「斯尔《只做好题》」系列的题目册（OCR 文本层 PDF）与答案册 PDF 解析成题库并写入本地 SQLite。

用法（示例）：
  python scripts/ingest_siyer_bank.py \
      --question-pdf "题目ocr.pdf" --answer-pdf "答案.pdf" \
      --platform 斯尔 --subject 会计 --material 会计练习 \
      --db "D:/课程/CPA/cpa刷题/cpa-study.db" --apply

说明：
  - 默认 dry-run，只解析和质检并打印统计，不写数据库；加 --apply 才写入。
  - 目录按 平台 → 科目 → 章节：脚本替换该「资料」下原有的章节与题目（内部资料容器对界面不可见）。
  - 写入前自动把数据库备份到数据目录 backups/cpa-direct-import-<时间>.db。
  - 请先关闭 CPA Study 应用再执行 --apply（脚本会尝试加写锁，失败会报错）。
  - 解析规则针对斯尔《只做好题》排版：题号 `章.题`（如 1.1、13.49）、单选/多选题各 4 个选项、
    答案册每道题以「斯尔解析」开头并紧跟答案字母与解析正文。若格式不符会报错而不是写入脏数据。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pymupdf as fitz

# ---------------------------------------------------------------------------
# 文本解析
# ---------------------------------------------------------------------------

CN_DIGITS = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}
CN_NUM_CHARS = '零一二三四五六七八九十'


def cn_to_int(s: str) -> int:
    if s == '十':
        return 10
    if '十' in s:
        a, b = s.split('十', 1)
        return (CN_DIGITS.get(a, 1) if a else 1) * 10 + (CN_DIGITS.get(b, 0) if b else 0)
    return CN_DIGITS.get(s, 0)


def int_to_cn(n: int) -> str:
    if n <= 10:
        return CN_NUM_CHARS[n]
    if n < 20:
        return '十' + CN_NUM_CHARS[n - 10]
    tens, ones = divmod(n, 10)
    return CN_NUM_CHARS[tens] + '十' + (CN_NUM_CHARS[ones] if ones else '')


CH_RE = re.compile(r'^第([一二三四五六七八九十]+)章(?:\s+|$)(.*)$')
RUN_HDR_RE = re.compile(r'^第[一二三四五六七八九十]+章\s*[|｜]')
SECTION_RE = re.compile(r'^(?:[一二三四五六七八九十]+\s*[、.．]\s*)?\s*(单项选择题|多项选择题|计算分析题|综合题|简答题|案例分析题|计算问答题)\s*$')
QNUM_RE = re.compile(r'^(\d{1,2})\.(\d{1,2})(?:\s+|$)(.*)$')
OPT_RE = re.compile(r'^([A-D])\s*[.．、]\s*(.*)$')


def is_furniture(s: str) -> bool:
    if s.startswith('新浪微博@') or s.startswith('买新课加VX') or s.startswith('只做好题·会计'):
        return True
    return re.fullmatch(r'·\s*\d+\s*·', s) is not None


def raw_lines(doc, p: int):
    return [l.strip() for l in doc[p].get_text('text').splitlines() if l.strip()]


def sec_kind(s: str):
    m = SECTION_RE.match(s.replace('\u3000', ' ').replace('\t', ' ').strip())
    if not m:
        return None
    t = m.group(1)
    if t == '单项选择题':
        return 'single_choice'
    if t == '多项选择题':
        return 'multiple_choice'
    return 'other'


def find_q_chapters(doc):
    starts = []
    for p in range(doc.page_count):
        ls = raw_lines(doc, p)
        if len(ls) < 4:
            continue
        for idx, l in enumerate(ls[:6]):
            if RUN_HDR_RE.match(l):
                continue
            m = CH_RE.match(l)
            if not m:
                continue
            num = cn_to_int(m.group(1))
            if num == 0:
                continue
            rest = ls[idx + 1:idx + 5]
            j = next((k for k, x in enumerate(rest) if sec_kind(x)), None)
            if j is None or j > 2:
                continue
            title_parts = ([m.group(2).strip()] if m.group(2).strip() else []) + rest[:j]
            starts.append({'num': num, 'title': clean_title(''.join(title_parts)), 'page': p + 1})
            break
    uniq = []
    for s in starts:
        if uniq and uniq[-1]['num'] == s['num'] and uniq[-1]['page'] == s['page']:
            continue
        uniq.append(s)
    for i, s in enumerate(uniq):
        s['end'] = uniq[i + 1]['page'] - 1 if i + 1 < len(uniq) else doc.page_count
    return uniq


def find_a_chapters(doc):
    starts = []
    for p in range(doc.page_count):
        ls = raw_lines(doc, p)
        if len(ls) < 3:
            continue
        head = ls[:10]
        if any('目录' in x for x in head[:5]):
            continue
        ch_lines = [x for x in head if '答案与解析' in x and CH_RE.match(x)]
        if len(ch_lines) >= 2:
            continue
        if not any('答案与解析' in x for x in head):
            continue
        for idx, l in enumerate(head):
            if RUN_HDR_RE.match(l):
                continue
            m = CH_RE.match(l)
            if not m:
                continue
            num = cn_to_int(m.group(1))
            if num == 0:
                continue
            parts = []
            if m.group(2).strip():
                parts.append(m.group(2).strip())
            k, found = idx + 1, False
            while k < len(head) and k <= idx + 3:
                x = head[k]
                if '答案与解析' in x:
                    found = True
                    pre = x.replace('答案与解析', '').strip()
                    if pre:
                        parts.append(pre)
                    break
                parts.append(x.strip())
                k += 1
            if not found:
                continue
            starts.append({'num': num, 'title': clean_title(''.join(parts)), 'page': p + 1})
            break
    uniq = []
    for s in starts:
        if uniq and uniq[-1]['num'] == s['num']:
            continue
        uniq.append(s)
    for i, s in enumerate(uniq):
        s['end'] = uniq[i + 1]['page'] - 1 if i + 1 < len(uniq) else doc.page_count
    return uniq


def clean_title(s: str) -> str:
    return re.sub(r'\s+', ' ', s.replace('\u3000', ' ').replace('\u2003', ' ')).strip()


def join_text(a: str, b: str) -> str:
    if not a:
        return b
    if not b:
        return a
    ca, cb = a[-1], b[0]

    def cjk(c):
        return '\u4e00' <= c <= '\u9fff' or c in '，。；：、（）《》“”‘’！？【】—…·％×'

    if cjk(ca) or cjk(cb):
        return a + b
    return a + ' ' + b


def norm(s: str) -> str:
    s = s.replace('\u3000', ' ').replace('\xa0', ' ').replace('\t', ' ').replace('\u2003', ' ').replace('\u2005', ' ')
    return re.sub(r' {2,}', ' ', s).strip()


def clean_lines(doc, start: int, end: int):
    out = []
    for p in range(start - 1, end):
        for s in raw_lines(doc, p):
            if is_furniture(s) or RUN_HDR_RE.match(s):
                continue
            if s in ('做新变', '续表', '答案与解析'):
                continue
            out.append((p + 1, s))
    return out


def parse_questions(doc, ch):
    lines = clean_lines(doc, ch['page'], ch['end'])
    first_sec = next((i for i, (_, s) in enumerate(lines) if sec_kind(s)), 0)
    lines = lines[first_sec:]
    kind = None
    qs = []
    cur = None
    last_no = 0

    def finalize():
        nonlocal cur
        if cur is not None:
            qs.append(cur)
            cur = None

    for page, s in lines:
        sk = sec_kind(s)
        if sk:
            finalize()
            kind = sk
            continue
        if kind is None or kind == 'other':
            continue
        m = QNUM_RE.match(s)
        if m and int(m.group(1)) == ch['num']:
            qno = int(m.group(2))
            if qno == last_no + 1:
                finalize()
                last_no = qno
                cur = {'qno': qno, 'no': f"{ch['num']}.{qno}", 'kind': kind, 'stem': norm(m.group(3)),
                       'options': [], 'page_start': page, 'page_end': page}
                continue
        if cur is None:
            continue
        om = OPT_RE.match(s)
        if om and len(cur['options']) < 4 and om.group(1) == 'ABCD'[len(cur['options'])]:
            cur['options'].append({'key': om.group(1), 'text': norm(om.group(2))})
            cur['page_end'] = page
            continue
        if cur['options']:
            cur['options'][-1]['text'] = join_text(cur['options'][-1]['text'], norm(s))
        else:
            cur['stem'] = join_text(cur['stem'], norm(s))
        cur['page_end'] = page
    finalize()
    return qs


KEY_RE = re.compile(r'^[^\w\u4e00-\u9fff]*([A-D]{1,4})(?![A-Za-z])[\s\u3000]*')


def parse_details(doc, ch):
    lines = clean_lines(doc, ch['page'], ch['end'])
    n = len(lines)
    marks = [i for i, (_, s) in enumerate(lines) if '斯尔解析' in s]
    details, keys, dpages = {}, {}, {}
    last_no = 0
    for k, i in enumerate(marks):
        page, s = lines[i]
        no = None
        m = re.match(r'^(\d{1,2})\.(\d{1,2})\D{0,3}斯尔解析(.*)$', s)
        if m and int(m.group(1)) == ch['num']:
            no = int(m.group(2))
        else:
            for back in (1, 2):
                if i - back >= 0:
                    pm = re.match(r'^(\d{1,2})\.(\d{1,2})\s*$', lines[i - back][1])
                    if pm and int(pm.group(1)) == ch['num']:
                        no = int(pm.group(2))
                        break
        if no is None:
            no = last_no + 1
        elif no <= last_no:
            raise ValueError(f"答案册第 {ch['num']} 章解析题号非递增：{no}（上一条 {last_no}）")
        last_no = no
        after = s.split('斯尔解析', 1)[1]
        j = marks[k + 1] if k + 1 < len(marks) else n
        parts = [after.strip()] if after.strip() else []
        for t in range(i + 1, j):
            x = lines[t][1]
            if re.match(r'^\d{1,2}\.\d{1,2}\s*$', x):
                continue
            if re.match(r'^\d{1,2}\.\d{1,2}\D{0,3}斯尔解析', x):
                continue
            if sec_kind(x) or x in ('做新变', '续表'):
                continue
            parts.append(x)
        raw = ''
        for p in parts:
            raw = join_text(raw, p) if raw else p
        raw = norm(raw)
        km = KEY_RE.match(raw)
        key, expl = None, raw
        if km:
            key = km.group(1)
            expl = raw[km.end():].strip()
        full_no = f"{ch['num']}.{no}"
        details[full_no] = expl
        keys[full_no] = key
        dpages[full_no] = page
    return keys, details, dpages


def extract_book(question_pdf: Path, answer_pdf: Path):
    q_doc = fitz.open(str(question_pdf))
    a_doc = fitz.open(str(answer_pdf))
    q_chapters = find_q_chapters(q_doc)
    a_chapters = find_a_chapters(a_doc)
    if [c['num'] for c in q_chapters] != list(range(1, len(q_chapters) + 1)):
        raise ValueError(f"题目册章节定位异常：{[c['num'] for c in q_chapters]}")
    if [c['num'] for c in a_chapters] != list(range(1, len(a_chapters) + 1)):
        raise ValueError(f"答案册章节定位异常：{[c['num'] for c in a_chapters]}")
    if len(q_chapters) != len(a_chapters):
        raise ValueError(f"题目册 {len(q_chapters)} 章与答案册 {len(a_chapters)} 章数量不一致")
    amap = {c['num']: c for c in a_chapters}
    book = []
    for ch in q_chapters:
        qs = parse_questions(q_doc, ch)
        keys, details, dpages = parse_details(a_doc, amap[ch['num']])
        if [q['qno'] for q in qs] != list(range(1, len(qs) + 1)):
            raise ValueError(f"第 {ch['num']} 章题号不连续：{[q['qno'] for q in qs][:10]}")
        out_qs = []
        for q in qs:
            no = q['no']
            key = keys.get(no)
            expl = (details.get(no) or '').strip()
            opts = q['options']
            errs = []
            if len(opts) != 4 or [o['key'] for o in opts] != list('ABCD'):
                errs.append('选项不完整')
            if any(not o['text'] for o in opts):
                errs.append('存在空选项')
            if not q['stem']:
                errs.append('题干为空')
            if not key:
                errs.append('缺少答案')
            elif q['kind'] == 'single_choice' and len(key) != 1:
                errs.append(f'单选题答案异常 {key}')
            elif q['kind'] == 'multiple_choice' and len(key) < 2:
                errs.append(f'多选题答案异常 {key}')
            elif any(c not in 'ABCD' for c in key):
                errs.append(f'答案字母异常 {key}')
            if not expl:
                errs.append('缺少解析')
            if errs:
                raise ValueError(f"{no} 质检失败：{'；'.join(errs)}")
            out_qs.append({
                'no': no, 'kind': q['kind'], 'stem': q['stem'], 'options': opts,
                'correct_keys': sorted(key), 'explanation': expl,
                'page_start': q['page_start'], 'page_end': q['page_end'],
                'answer_page': dpages.get(no, amap[ch['num']]['page']),
            })
        book.append({
            'num': ch['num'],
            'title': f"第{int_to_cn(ch['num'])}章 {ch['title']}",
            'page_start': ch['page'], 'page_end': ch['end'],
            'answer_page_start': amap[ch['num']]['page'], 'answer_page_end': amap[ch['num']]['end'],
            'questions': out_qs,
        })
    return book


# ---------------------------------------------------------------------------
# 数据库
# ---------------------------------------------------------------------------

def now_utc() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def default_db_path() -> Path:
    appdata = os.environ.get('APPDATA')
    if appdata:
        root_json = Path(appdata) / 'com.cpastudy.desktop' / 'root.json'
        if root_json.exists():
            try:
                root = json.loads(root_json.read_text(encoding='utf-8')).get('dataRoot')
                if root:
                    return Path(root) / 'cpa-study.db'
            except Exception:
                pass
    local = os.environ.get('LOCALAPPDATA', '')
    return Path(local) / 'com.cpastudy.desktop' / 'cpa-study' / 'cpa-study.db'


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def ensure_source(conn: sqlite3.Connection, data_root: Path, material_id: str, role: str, pdf_path: Path):
    """在资料下查找指定角色的 PDF 来源；没有则复制进数据目录并登记（含逐页文本）。"""
    row = conn.execute(
        "SELECT id, page_count, stored_rel_path FROM source_documents WHERE material_id=? AND role=? ORDER BY created_at LIMIT 1",
        (material_id, role),
    ).fetchone()
    if row:
        return row[0], row[2], 'existing'
    sha = sha256_file(pdf_path)
    rel = f"sources/{sha[:16]}/{pdf_path.name}"
    dest = data_root / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        shutil.copyfile(pdf_path, dest)
    doc = fitz.open(str(pdf_path))
    page_count = doc.page_count
    now = now_utc()
    src_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO source_documents(id, material_id, role, file_name, stored_rel_path, sha256, byte_size, page_count, document_type, encrypted, preflight_json, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (src_id, material_id, role, pdf_path.name, rel, sha, pdf_path.stat().st_size, page_count, 'text', 0, None, now, now),
    )
    for p in range(page_count):
        text = doc[p].get_text('text') or ''
        conn.execute(
            "INSERT OR REPLACE INTO page_texts(source_id, page_number, text, char_count, from_ocr, updated_at) VALUES (?,?,?,?,?,?)",
            (src_id, p + 1, text, len(text.strip()), 0, now),
        )
    return src_id, rel, 'created'


def apply_book(db_path: Path, book, platform: str, subject: str, material: str,
               question_pdf: Path, answer_pdf: Path, ensure_material: bool, ensure_sources: bool, backup: bool = True):
    data_root = db_path.parent
    conn = sqlite3.connect(str(db_path), timeout=2.0)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    # 先尝试拿写锁，确认应用没有占用数据库
    try:
        conn.execute('BEGIN IMMEDIATE')
        conn.execute('ROLLBACK')
    except sqlite3.OperationalError as e:
        conn.close()
        raise SystemExit(f"无法获得数据库写锁（请先关闭 CPA Study 应用再重试）：{e}")

    backup_path = None
    if backup:
        bdir = data_root / 'backups'
        bdir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        backup_path = bdir / f"cpa-direct-import-{stamp}.db"
        conn.execute('VACUUM INTO ?', (str(backup_path),))

    try:
        conn.execute('BEGIN IMMEDIATE')
        p_row = conn.execute("SELECT id FROM platforms WHERE name=?", (platform,)).fetchone()
        s_row = conn.execute("SELECT id FROM subjects WHERE name=?", (subject,)).fetchone()
        if not p_row or not s_row:
            raise SystemExit(f"找不到平台「{platform}」或科目「{subject}」，请先在应用里创建")
        m_row = conn.execute(
            "SELECT id, name FROM materials m WHERE m.platform_id=? AND m.subject_id=? AND m.name=? LIMIT 1",
            (p_row['id'], s_row['id'], material),
        ).fetchone()
        if not m_row:
            if not ensure_material:
                raise SystemExit(f"找不到资料「{material}」（平台/科目：{platform}/{subject}）；加 --ensure-material 可自动新建")
            sort = conn.execute(
                "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM materials WHERE platform_id=? AND subject_id=?",
                (p_row['id'], s_row['id']),
            ).fetchone()[0]
            mid = str(uuid.uuid4())
            now = now_utc()
            conn.execute(
                "INSERT INTO materials(id, platform_id, subject_id, name, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                (mid, p_row['id'], s_row['id'], material, sort, now, now),
            )
            material_id = mid
        else:
            material_id = m_row['id']

        if not ensure_sources:
            existing_roles = {r[0] for r in conn.execute("SELECT DISTINCT role FROM source_documents WHERE material_id=?", (material_id,))}
            missing = [r for r in ('question', 'answer') if r not in existing_roles]
            if missing:
                raise SystemExit(f"资料「{material}」下缺少 {'/'.join(missing)} PDF 来源；请先在应用导入，或加 --ensure-sources 由脚本导入")
        q_src_id, q_rel, q_state = ensure_source(conn, data_root, material_id, 'question', question_pdf)
        a_src_id, a_rel, a_state = ensure_source(conn, data_root, material_id, 'answer', answer_pdf)

        # 替换该资料下原有章节（级联删除原题、来源、解析任务）
        old_chapters = conn.execute("SELECT COUNT(*) FROM chapters WHERE material_id=?", (material_id,)).fetchone()[0]
        conn.execute("DELETE FROM chapters WHERE material_id=?", (material_id,))

        now = now_utc()
        total_q = 0
        for ch_idx, ch in enumerate(book):
            ch_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO chapters(id, material_id, title, page_start, page_end, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (ch_id, material_id, ch['title'], ch['page_start'], ch['page_end'], ch_idx, now, now),
            )
            for q_idx, q in enumerate(ch['questions']):
                qid = str(uuid.uuid4())
                conn.execute(
                    "INSERT INTO questions(id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (qid, ch_id, q['no'], q['kind'], q['stem'], json.dumps(q['correct_keys'], ensure_ascii=False),
                     q['explanation'], 'confirmed', '[]', 1.0, q_idx, 0, 'direct', None, None, now, now),
                )
                for oi, o in enumerate(q['options']):
                    conn.execute(
                        "INSERT INTO question_options(question_id, key, text, sort_index) VALUES (?,?,?,?)",
                        (qid, o['key'], o['text'], oi),
                    )
                conn.execute(
                    "INSERT INTO question_sources(id, question_id, source_id, role, page_start, page_end, excerpt, origin, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), qid, q_src_id, 'question', q['page_start'], q['page_end'], None, 'direct', now),
                )
                conn.execute(
                    "INSERT INTO question_sources(id, question_id, source_id, role, page_start, page_end, excerpt, origin, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), qid, a_src_id, 'answer', q['answer_page'], q['answer_page'], None, 'direct', now),
                )
                total_q += 1
        conn.execute("UPDATE materials SET updated_at=? WHERE id=?", (now, material_id))
        conn.commit()
        try:
            conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        except sqlite3.Error:
            pass
        return {
            'material_id': material_id, 'question_source': q_src_id, 'answer_source': a_src_id,
            'q_source_path': q_rel, 'a_source_path': a_rel,
            'old_chapters': old_chapters, 'chapters': len(book), 'questions': total_q,
            'backup': str(backup_path) if backup_path else None,
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def main():
    ap = argparse.ArgumentParser(description='斯尔《只做好题》PDF → 本地题库直导')
    ap.add_argument('--question-pdf', required=True)
    ap.add_argument('--answer-pdf', required=True)
    ap.add_argument('--db', default=None, help='默认自动读取应用数据目录（root.json 或 LOCALAPPDATA）')
    ap.add_argument('--platform', default='斯尔')
    ap.add_argument('--subject', default='会计')
    ap.add_argument('--material', required=True)
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--ensure-material', action='store_true')
    ap.add_argument('--ensure-sources', action='store_true')
    ap.add_argument('--no-backup', action='store_true')
    args = ap.parse_args()

    q_pdf = Path(args.question_pdf)
    a_pdf = Path(args.answer_pdf)
    db_path = Path(args.db) if args.db else default_db_path()
    t0 = time.time()
    book = extract_book(q_pdf, a_pdf)
    total_single = sum(1 for c in book for q in c['questions'] if q['kind'] == 'single_choice')
    total_multi = sum(1 for c in book for q in c['questions'] if q['kind'] == 'multiple_choice')
    print(f"解析完成：{len(book)} 章，{total_single + total_multi} 题（单选 {total_single} / 多选 {total_multi}），耗时 {time.time() - t0:.1f}s")
    print(f"数据库：{db_path}（存在={db_path.exists()}）")
    for ch in book:
        print(f"  {ch['title']}  PDF p.{ch['page_start']}-{ch['page_end']}  答案 p.{ch['answer_page_start']}-{ch['answer_page_end']}  {len(ch['questions'])} 题")
    if not args.apply:
        print("dry-run：未写入数据库。确认无误后加 --apply 执行写入。")
        return
    if not db_path.exists():
        raise SystemExit(f"数据库不存在：{db_path}")
    res = apply_book(db_path, book, args.platform, args.subject, args.material, q_pdf, a_pdf,
                     args.ensure_material, args.ensure_sources, backup=not args.no_backup)
    print("写入完成：", json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
