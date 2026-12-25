#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
把「斯尔《只做好题》」系列的题目册（带文本层 PDF）与答案册 PDF 解析成题库并写入本地 SQLite。
支持：单项选择题、多项选择题、判断题（√/×/正确/错误 → T/F）、计算分析题、综合题、简答题
（主观题保留参考答案/解析，在应用内自评；判断题固定「正确/错误」两个选项自动判分）。

用法（示例）：
  # 1) 整本书重建某个资料（dry-run 先看统计，确认后加 --apply）
  python scripts/ingest_siyer_bank.py \
      --question-pdf "题目ocr.pdf" --answer-pdf "答案.pdf" \
      --platform 斯尔 --subject 会计 --material 会计练习 --apply

  # 2) 处理题库页「上传题目与答案」收件箱里待解析的上传（按上传时选择的章节入库）
  python scripts/ingest_siyer_bank.py --list-inbox
  python scripts/ingest_siyer_bank.py --inbox-all --apply
  python scripts/ingest_siyer_bank.py --inbox <upload_id> --apply

说明：
  - 默认 dry-run，只解析和质检并打印统计，不写数据库；加 --apply 才写入。
  - 写入前自动把数据库备份到数据目录 backups/cpa-direct-import-<时间>.db。
  - 全书模式替换该「资料」下原有的章节与题目；收件箱模式只替换上传时选中的那个章节的题目。
  - 章节标题里的「第X章」用于与上传 PDF 中的章号对应；若上传 PDF 只有一章则自动使用该章。
  - 题目/答案/解析全部来自 PDF 文本层；质检不通过会报错而不是写入脏数据。
  - 收件箱上传支持 PDF 与 Word（.docx / .doc）；Word 文件先用本机 Microsoft Word（COM，需要 pywin32）转成 PDF 再按上述流程解析。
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

SUBJECTIVE_KINDS = {
    '计算分析题': 'calculation',
    '综合题': 'comprehensive',
    '简答题': 'short_answer',
    '案例分析题': 'comprehensive',
    '计算问答题': 'calculation',  # 税法等科目的计算问答按「计算分析」类主观题处理
}
OBJECTIVE_LETTER_KINDS = ('single_choice', 'multiple_choice')
KIND_LABELS = {
    'single_choice': '单选',
    'multiple_choice': '多选',
    'true_false': '判断',
    'calculation': '计算分析',
    'comprehensive': '综合',
    'short_answer': '简答',
}

# 应用里「目标章节」选「整本科目」时自动创建的占位章节名（不含「第X章」）。
# 整本 PDF（多章）→ 整书入库并删除占位；单章 PDF → 直接写入占位章节并把标题改成解析出的「第X章 …」。
WHOLE_CHAPTER_TITLE = '整本上传（待解析）'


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
SECTION_RE = re.compile(r'^(?:[一二三四五六七八九十]+\s*[、.．]\s*)?\s*(单项选择题|多项选择题|判断题|计算分析题|综合题|简答题|案例分析题|计算问答题)\s*$')
QNUM_RE = re.compile(r'^(\d{1,2})\.(\d{1,2})(?:\s+|$)(.*)$')
OPT_LETTER_CLASS = 'A-Da-dＡ-Ｄ'
OPT_RE = re.compile(r'^([' + OPT_LETTER_CLASS + r'])\s*[.．、]\s*(.*)$')
# 同一行并排多个选项（财务成本管理 11.10：「A. …\t B. …」）：仅在空白后、且字母按 A→B→C→D 顺序紧跟时才拆
INLINE_OPT_RE = re.compile(r'(?:^|(?<=[\s\u3000\u2003\u2005\u2002]))([' + OPT_LETTER_CLASS + r'])\s*[.．、]\s*')


def opt_letter(ch: str) -> str:
    """选项/答案字母归一：全角 Ａ-Ｄ → A-D，小写 → 大写（OCR 页偶发 c.、答案册偶发全角 Ａ）。"""
    o = ord(ch)
    if 0xFF21 <= o <= 0xFF24:
        ch = chr(o - 0xFEE0)
    return ch.upper()


def norm_keys(s: str) -> str:
    return ''.join(opt_letter(c) for c in s)


def split_option_line(s: str):
    """把一行里并排的多个选项拆开：[('A', '…'), ('B', '…')]；不是选项行返回 None。"""
    if not OPT_RE.match(s):
        return None
    starts = []
    want = None
    for m in INLINE_OPT_RE.finditer(s):
        ch = opt_letter(m.group(1))
        if want is None:
            want = ch
        if ch == want:
            starts.append(m)
            want = chr(ord(ch) + 1) if ch < 'D' else None
    if not starts:
        return None
    segs = []
    for i, m in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else len(s)
        segs.append((opt_letter(m.group(1)), s[m.end():end]))
    return segs


def is_furniture(s: str) -> bool:
    if s.startswith('新浪微博@') or s.startswith('买新课加VX') or s.startswith('只做好题'):
        return True
    # 各科书目不同：页眉「只做好题·税法 题目册/答案册」、页脚广告（初级、中级、注会、税务师 更多精品网课…）
    if s.startswith('初级、中级、注会') or '更多精品网课' in s or '高端押题' in s:
        return True
    # OCR 页（经济法第 10 页）混入的扫描噪声：「5斯尔教育」「SINCERE EDú」「J」「⑥」（只认确定的噪声串，避免误删正文单字符）
    if 'SINCERE' in s.upper() or s.startswith('5斯尔教育') or s in ('J', '⑥'):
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
    if t == '判断题':
        return 'true_false'
    return SUBJECTIVE_KINDS.get(t, 'other')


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
            if j is None:
                # 有的章（如「第九章 综合题演练」）没有题型分节，章标题后紧跟本章题号 N.1 直接开题
                qk = next((k for k, x in enumerate(rest[:3])
                           if (qm := QNUM_RE.match(x)) and int(qm.group(1)) == num and int(qm.group(2)) == 1), None)
                if qk is None:
                    continue
                j = qk
            elif j > 2:
                continue
            # 章标题与题型分节之间可能夹着「做新变 / 注：…」提示框（如税法第二章），不计入标题
            extra = [x for x in rest[:j] if x.strip() not in ('做新变', '续表') and not x.strip().startswith('注：')]
            title_parts = ([m.group(2).strip()] if m.group(2).strip() else []) + extra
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


# 主观题（计算分析/综合题）按结构标记换行，避免资料一/要求/小问/分录挤成一团
SUBJECTIVE_BREAK_RE = re.compile(
    r'^(?:资料[一二三四五六七八九十百]+[：:]|要求[：:]|其他(?:有关)?资料[：:]|注[：:]|提示[：:]|理由[：:]|问题[：:]|解答[：:]|'
    r'【[^】]{1,16}】|[（(]\d{1,2}[）)]|[①②③④⑤⑥⑦⑧⑨⑩]|第[一二三四五六七八九十]+[步问]|'
    r'借[：:]|贷[：:]|会计分录[：:]?|事项[（(]?\d+[）)]?)'
)
SENTENCE_END = '。！？：；'


def append_subjective(text: str, line: str) -> str:
    line = norm(line)
    if not line:
        return text
    if not text:
        return line
    # OCR 偶发的相邻重复行
    if text.endswith(line):
        return text
    if SUBJECTIVE_BREAK_RE.match(line) or (text[-1] in SENTENCE_END and len(line) > 1 and line[0] not in '，。、；：）】》”’'):
        return text + '\n' + line
    return join_text(text, line)


def clean_lines(doc, start: int, end: int):
    out = []
    for p in range(start - 1, end):
        for s in raw_lines(doc, p):
            if is_furniture(s) or RUN_HDR_RE.match(s):
                continue
            if '答案与解析' in s and ('|' in s or '｜' in s):
                continue
            if s in ('做新变', '续表', '答案与解析', '精准答疑'):
                continue
            out.append((p + 1, s))
    return out


def parse_questions(doc, ch):
    lines = clean_lines(doc, ch['page'], ch['end'])
    first_sec = next((i for i, (_, s) in enumerate(lines) if sec_kind(s)), 0)
    lines = lines[first_sec:]
    has_sections = any(sec_kind(s) for _, s in lines)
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
        if kind is None and not has_sections:
            kind = 'comprehensive'  # 整章没有题型分节（如「综合题演练」）→ 直接按主观综合题解析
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
        if kind in ('single_choice', 'multiple_choice'):
            segs = split_option_line(s) if len(cur['options']) < 4 else None
            if segs:
                expected = 'ABCD'[len(cur['options'])]
                # OCR 偶发把选项字母识别错（如第 4 个选项印成 B）：只要不晚于期望字母就按位置收下并纠正为 A–D
                if 'ABCD'.index(segs[0][0]) <= 'ABCD'.index(expected):
                    for letter, text in segs:
                        if len(cur['options']) >= 4:
                            break
                        expected = 'ABCD'[len(cur['options'])]
                        if 'ABCD'.index(letter) <= 'ABCD'.index(expected):
                            cur['options'].append({'key': expected, 'text': norm(text)})
                        else:
                            cur['options'][-1]['text'] = join_text(cur['options'][-1]['text'], norm(f'{letter}. {text}'))
                        cur['page_end'] = page
                    continue
            if cur['options']:
                cur['options'][-1]['text'] = join_text(cur['options'][-1]['text'], norm(s))
            else:
                cur['stem'] = join_text(cur['stem'], norm(s))
        else:
            cur['stem'] = append_subjective(cur['stem'], s)
        cur['page_end'] = page
    finalize()
    return qs


KEY_RE = re.compile(r'^[^\w\u4e00-\u9fff]*([' + OPT_LETTER_CLASS + r']{1,4})(?![A-Za-z])[\s\u3000]*')
# 判断题答案标记：√ / × / 对 / 错 / 正确 / 错误 / 是 / 否（可带【答案】、括号等装饰）
TF_KEY_RE = re.compile(r'^\s*(?:【\s*答案\s*】|答案\s*[:：])?\s*[【\[（(]?\s*(正确|错误|对|错|是|否|√|✓|✔|×|✗|✘|✕)\s*[】\]）)]?[\s\u3000:：、.．,，;；]*')
TF_TRUE_TOKENS = {'正确', '对', '是', '√', '✓', '✔'}


def parse_tf_answer(raw: str):
    """把判断题答案开头的标记归一成 T（正确）/ F（错误），其余作为解析。识别不到返回 (None, raw)。"""
    m = TF_KEY_RE.match(raw or '')
    if not m:
        return None, raw
    tok = m.group(1)
    return ('T' if tok in TF_TRUE_TOKENS else 'F'), raw[m.end():].strip()


def kind_summary(counts: dict) -> str:
    """按 单选 / 多选 / 判断 / 计算分析 / 综合 / 简答 输出非零题型统计。"""
    return ' / '.join(f"{KIND_LABELS[k]} {counts.get(k, 0)}" for k in KIND_LABELS if counts.get(k, 0))


def parse_details(doc, ch):
    """返回 keys, details, dpages(start), dpend, kinds。"""
    lines = clean_lines(doc, ch['page'], ch['end'])
    n = len(lines)
    marks = [i for i, (_, s) in enumerate(lines) if '斯尔解析' in s]
    has_sections = any(sec_kind(s) for _, s in lines)
    sec_at = []
    sec = None
    for _page, s in lines:
        sk = sec_kind(s)
        if sk:
            sec = sk
        sec_at.append(sec)
    details, keys, dpages, dpend, kinds = {}, {}, {}, {}, {}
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
            raise ValueError(f"答案册第 {ch['num']} 章解析题号非递增：{no}（上一条 {last_no}，第 {page} 页）")
        last_no = no
        after = s.split('斯尔解析', 1)[1]
        j = marks[k + 1] if k + 1 < len(marks) else n
        kind = sec_at[i] or ('comprehensive' if not has_sections else 'unknown')
        full_no = f"{ch['num']}.{no}"
        if kind in OBJECTIVE_LETTER_KINDS or kind == 'true_false':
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
            raw = norm(raw).replace('\u2003', ' ').replace('\u2005', ' ')
            raw = re.sub(r' {2,}', ' ', raw).strip()
            if kind == 'true_false':
                # 判断题：解析开头通常是 √ / × / 对 / 错 / 正确 / 错误
                key, expl = parse_tf_answer(raw)
            else:
                km = KEY_RE.match(raw)
                key, expl = None, raw
                if km:
                    key = norm_keys(km.group(1))
                    expl = raw[km.end():].strip()
            keys[full_no] = key
            details[full_no] = expl
        else:
            # 主观题：不剥离开头的字母（可能是 "A公司…" 之类正文），整段作为参考答案/解析
            text = after.strip() if after.strip() else ''
            for t in range(i + 1, j):
                x = lines[t][1]
                if re.match(r'^\d{1,2}\.\d{1,2}\s*$', x):
                    continue
                if re.match(r'^\d{1,2}\.\d{1,2}\D{0,3}斯尔解析', x):
                    continue
                if sec_kind(x):
                    continue
                text = append_subjective(text, x)
            keys[full_no] = None
            details[full_no] = text.strip()
        kinds[full_no] = kind
        dpages[full_no] = page
        end_page = page
        for t in range(j - 1, i, -1):
            if lines[t][1] and not re.match(r'^\d{1,2}\.\d{1,2}\s*$', lines[t][1]):
                end_page = max(page, lines[t][0])
                break
        dpend[full_no] = end_page
    return keys, details, dpages, dpend, kinds


def _validate_and_build(qs, keys, details, dpages, dpend, kinds, ch_num, answer_fallback):
    out = []
    for q in qs:
        no = q['no']
        kind = q['kind']
        expl = (details.get(no) or '').strip()
        errs = []
        if kinds.get(no) is not None and kinds.get(no) != kind:
            errs.append(f"题型与答案册不一致（题目 {kind} / 答案 {kinds.get(no)}）")
        if not q['stem']:
            errs.append('题干为空')
        if not expl:
            errs.append('缺少解析/参考答案')
        if kind in OBJECTIVE_LETTER_KINDS:
            key = keys.get(no)
            opts = q['options']
            if len(opts) != 4 or [o['key'] for o in opts] != list('ABCD'):
                errs.append('选项不完整')
            if any(not o['text'] for o in opts):
                errs.append('存在空选项')
            if not key:
                errs.append('缺少答案')
            elif kind == 'single_choice' and len(key) != 1:
                errs.append(f'单选题答案异常 {key}')
            elif kind == 'multiple_choice' and len(key) < 2:
                errs.append(f'多选题答案异常 {key}')
            elif any(c not in 'ABCD' for c in key):
                errs.append(f'答案字母异常 {key}')
            correct_keys = sorted(key) if key else []
        elif kind == 'true_false':
            if q['options']:
                errs.append('判断题不应出现选项')
            key = keys.get(no)
            if not key:
                errs.append('缺少答案（未能从解析开头识别 √/×/正确/错误）')
            elif key not in ('T', 'F'):
                errs.append(f'判断题答案异常 {key}')
            correct_keys = [key] if key in ('T', 'F') else []
        else:
            if q['options']:
                errs.append('主观题出现选项')
            key = None
            correct_keys = []
        if errs:
            raise ValueError(f"{no} 质检失败：{'；'.join(errs)}")
        out.append({
            'no': no, 'kind': kind, 'stem': q['stem'], 'options': q['options'],
            'correct_keys': correct_keys, 'explanation': expl,
            'page_start': q['page_start'], 'page_end': q['page_end'],
            'answer_page_start': dpages.get(no, answer_fallback),
            'answer_page_end': dpend.get(no, dpages.get(no, answer_fallback)),
        })
    return out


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
        keys, details, dpages, dpend, kinds = parse_details(a_doc, amap[ch['num']])
        if [q['qno'] for q in qs] != list(range(1, len(qs) + 1)):
            raise ValueError(f"第 {ch['num']} 章题号不连续：{[q['qno'] for q in qs][:10]}")
        out_qs = _validate_and_build(qs, keys, details, dpages, dpend, kinds, ch['num'], amap[ch['num']]['page'])
        book.append({
            'num': ch['num'],
            'title': f"第{int_to_cn(ch['num'])}章 {ch['title']}",
            'page_start': ch['page'], 'page_end': ch['end'],
            'answer_page_start': amap[ch['num']]['page'], 'answer_page_end': amap[ch['num']]['end'],
            'questions': out_qs,
        })
    return book


def extract_single_chapter(question_doc, answer_doc, target_num, target_title):
    q_chs = find_q_chapters(question_doc)
    a_chs = find_a_chapters(answer_doc)
    if not q_chs:
        raise ValueError("题目 PDF 中未识别到章节标题（需要斯尔《只做好题》排版：章标题 + 题型分节）")
    if not a_chs:
        raise ValueError("答案 PDF 中未识别到答案章节（需要斯尔《只做好题》排版）")
    if target_num is None:
        if len(q_chs) == 1:
            target_num = q_chs[0]['num']
        else:
            raise ValueError(f"无法从章节标题「{target_title}」识别章号，且上传的题目 PDF 含多章（{[c['num'] for c in q_chs]}）；请把章节改名为「第X章 …」")
    qch = next((c for c in q_chs if c['num'] == target_num), None)
    if not qch:
        raise ValueError(f"题目 PDF 中找不到第 {target_num} 章（检测到：{[c['num'] for c in q_chs]}）")
    ach = next((c for c in a_chs if c['num'] == target_num), None)
    if not ach:
        raise ValueError(f"答案 PDF 中找不到第 {target_num} 章的答案（检测到：{[c['num'] for c in a_chs]}）")
    qs = parse_questions(question_doc, qch)
    if not qs:
        raise ValueError(f"第 {target_num} 章未解析出题目")
    if [q['qno'] for q in qs] != list(range(1, len(qs) + 1)):
        raise ValueError(f"第 {target_num} 章题号不连续：{[q['qno'] for q in qs][:10]}")
    keys, details, dpages, dpend, kinds = parse_details(answer_doc, ach)
    out_qs = _validate_and_build(qs, keys, details, dpages, dpend, kinds, target_num, ach['page'])
    return {
        'num': target_num, 'title': target_title, 'source_title': qch['title'],
        'page_start': qch['page'], 'page_end': qch['end'],
        'answer_page_start': ach['page'], 'answer_page_end': ach['end'],
        'questions': out_qs,
    }


# ---------------------------------------------------------------------------
# 数据库
# ---------------------------------------------------------------------------

def now_utc() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


# v4 迁移（新增判断题 / 简答题 + 章节计数覆盖索引）的内联副本：安装版只随包附带脚本、不带 migrations 目录时兜底。
MIGRATION_V4_SQL = """
CREATE TABLE questions_new (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  display_no TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('single_choice', 'multiple_choice', 'true_false', 'calculation', 'comprehensive', 'short_answer', 'unsupported')),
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
INSERT INTO questions_new(id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at)
SELECT id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at
FROM questions;
DROP TABLE questions;
ALTER TABLE questions_new RENAME TO questions;
CREATE INDEX idx_questions_chapter ON questions(chapter_id, sort_index);
CREATE INDEX idx_questions_status ON questions(review_status);
CREATE INDEX idx_questions_chapter_review ON questions(chapter_id, review_status, deleted_at);
"""


def _apply_migration(conn: sqlite3.Connection, version: int, sql: str):
    """在事务中执行一个迁移文件（临时关闭外键 + 迁移后 foreign_key_check），与 db.rs 的迁移执行器一致。"""
    lines = [ln for ln in sql.splitlines() if not ln.lstrip().startswith('--')]
    stmts = [s.strip() for s in '\n'.join(lines).split(';') if s.strip()]
    conn.commit()
    conn.execute('PRAGMA foreign_keys = OFF')
    try:
        conn.execute('BEGIN')
        for st in stmts:
            conn.execute(st)
        bad = conn.execute('PRAGMA foreign_key_check').fetchone()
        if bad:
            raise RuntimeError(f"v{version} 迁移外键校验失败：{tuple(bad)}")
        conn.execute("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)", (version, now_utc()))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute('PRAGMA foreign_keys = ON')


def ensure_schema_v2(conn: sqlite3.Connection):
    """如果应用尚未启动执行迁移，脚本按同一份 SQL 补上 v2 → v4（之后应用启动会识别为已应用）。"""
    conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
    ver = conn.execute("SELECT COALESCE(MAX(version), 0) FROM schema_migrations").fetchone()[0]
    mig_dir = Path(__file__).resolve().parent.parent / 'src-tauri' / 'migrations'
    if ver < 2:
        mig = mig_dir / '0002_subjective_inbox.sql'
        if not mig.exists():
            raise SystemExit(f"缺少迁移文件：{mig}")
        _apply_migration(conn, 2, mig.read_text(encoding='utf-8'))
        print(f"已升级数据库 schema 到 v2：{mig.name}")
        ver = 2
    for target, fname in ((3, '0003_discipline_hierarchy.sql'), (4, '0004_question_kinds.sql')):
        if ver >= target:
            continue
        mig = mig_dir / fname
        sql = mig.read_text(encoding='utf-8') if mig.exists() else (MIGRATION_V4_SQL if target == 4 else '')
        if not sql:
            raise SystemExit(f"缺少迁移文件：{mig}（请先启动新版软件让数据库自动升级）")
        _apply_migration(conn, target, sql)
        print(f"已升级数据库 schema 到 v{target}：{mig.name if mig.exists() else f'内置 MIGRATION_V{target}_SQL'}")
        ver = target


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


def safe_file_name(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00\r\n\t]', '_', name).strip().strip('.')
    return cleaned or 'document.pdf'


def ensure_source(conn: sqlite3.Connection, data_root: Path, material_id: str, role: str, pdf_path: Path, reuse_existing: bool = True):
    """在资料下登记一个 PDF 来源（复制进 sources/ 并写逐页文本）。
    reuse_existing=True 时同角色已存在来源则直接复用（全书重建场景）；收件箱场景按 sha256 复用/新建。"""
    if reuse_existing:
        row = conn.execute(
            "SELECT id, stored_rel_path FROM source_documents WHERE material_id=? AND role=? ORDER BY created_at LIMIT 1",
            (material_id, role),
        ).fetchone()
        if row:
            return row[0], row[1], 'existing'
    sha = sha256_file(pdf_path)
    row = conn.execute(
        "SELECT id, stored_rel_path FROM source_documents WHERE material_id=? AND role=? AND sha256=? LIMIT 1",
        (material_id, role, sha),
    ).fetchone()
    if row:
        return row[0], row[1], 'existing'
    rel = f"sources/{sha[:16]}/{safe_file_name(pdf_path.name)}"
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


def insert_chapter_questions(conn, chapter_id, q_src_id, a_src_id, questions, now):
    total = 0
    for q_idx, q in enumerate(questions):
        qid = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO questions(id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (qid, chapter_id, q['no'], q['kind'], q['stem'], json.dumps(q['correct_keys'], ensure_ascii=False),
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
            (str(uuid.uuid4()), qid, a_src_id, 'answer', q['answer_page_start'], q['answer_page_end'], None, 'direct', now),
        )
        total += 1
    return total


def backup_db(conn: sqlite3.Connection, data_root: Path) -> Path:
    bdir = data_root / 'backups'
    bdir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    backup_path = bdir / f"cpa-direct-import-{stamp}.db"
    conn.execute('VACUUM INTO ?', (str(backup_path),))
    return backup_path


def resolve_platform(conn: sqlite3.Connection, platform: str, discipline: str | None = None):
    """按 学科+平台 定位（平台现在归属学科；同名平台可能存在于多个学科）。"""
    sql = ("SELECT p.id, p.name, d.id discipline_id, d.name discipline_name "
           "FROM platforms p JOIN disciplines d ON d.id = p.discipline_id WHERE p.name=?")
    args = [platform]
    if discipline:
        sql += " AND d.name=?"
        args.append(discipline)
    rows = list(conn.execute(sql, args))
    if not rows:
        where = f"学科「{discipline}」下的" if discipline else ""
        raise SystemExit(f"找不到{where}平台「{platform}」，请先在应用里创建（学科 → 平台）")
    if len(rows) > 1:
        names = '、'.join(r['discipline_name'] for r in rows)
        raise SystemExit(f"存在多个学科下的同名平台「{platform}」（{names}）；请用 --discipline 指定学科")
    return rows[0]


def apply_book(db_path: Path, book, platform: str, subject: str, material: str,
               question_pdf: Path, answer_pdf: Path, ensure_material: bool, ensure_sources: bool,
               backup: bool = True, discipline: str | None = None):
    data_root = db_path.parent
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA busy_timeout = 10000')
    ensure_schema_v2(conn)
    conn.execute('PRAGMA foreign_keys = ON')
    backup_path = backup_db(conn, data_root) if backup else None
    try:
        conn.execute('BEGIN IMMEDIATE')
        p_row = resolve_platform(conn, platform, discipline)
        s_row = conn.execute("SELECT id, name FROM subjects WHERE platform_id=? AND name=?", (p_row['id'], subject)).fetchone()
        if not s_row:
            if not ensure_material:
                raise SystemExit(f"找不到平台「{platform}」下的科目「{subject}」，请先在应用里创建；或加 --ensure-material 自动新建科目")
            s_sort = conn.execute("SELECT COALESCE(MAX(sort_index), -1) + 1 FROM subjects WHERE platform_id=?", (p_row['id'],)).fetchone()[0]
            sid = str(uuid.uuid4())
            s_now = now_utc()
            conn.execute(
                "INSERT INTO subjects(id, platform_id, name, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?)",
                (sid, p_row['id'], subject, s_sort, s_now, s_now),
            )
            s_row = {'id': sid, 'name': subject}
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

        # 替换该资料下原有章节（级联删除原题、来源、解析任务、作答）
        old_chapters = conn.execute("SELECT COUNT(*) FROM chapters WHERE material_id=?", (material_id,)).fetchone()[0]
        # 收件箱记录引用了章节（ON DELETE CASCADE），整书重建时一并清理
        conn.execute("DELETE FROM inbox_uploads WHERE chapter_id IN (SELECT id FROM chapters WHERE material_id=?)", (material_id,))
        conn.execute("DELETE FROM chapters WHERE material_id=?", (material_id,))

        now = now_utc()
        total_q = 0
        for ch_idx, ch in enumerate(book):
            ch_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO chapters(id, material_id, title, page_start, page_end, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (ch_id, material_id, ch['title'], ch['page_start'], ch['page_end'], ch_idx, now, now),
            )
            total_q += insert_chapter_questions(conn, ch_id, q_src_id, a_src_id, ch['questions'], now)
        conn.execute("UPDATE materials SET updated_at=? WHERE id=?", (now, material_id))
        conn.commit()
        try:
            conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        except sqlite3.Error:
            pass
        return {
            'discipline': p_row['discipline_name'], 'platform': p_row['name'], 'subject': s_row['name'],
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


def chapter_num_from_title(title: str):
    m = re.search(r'第([一二三四五六七八九十]+)章', title or '')
    return cn_to_int(m.group(1)) if m else None


def convert_word_to_pdf(src: Path, conv_dir: Path, tag: str) -> Path:
    """把 .doc / .docx 用本机 Microsoft Word（COM）另存为 PDF，供后续按 PDF 解析与来源页阅读。
    需要 Windows + Microsoft Word + pywin32；失败抛 ValueError（保持收件箱 pending，不写库）。"""
    conv_dir.mkdir(parents=True, exist_ok=True)
    out = conv_dir / f"{tag}_{src.stem}.pdf"
    if out.exists():
        out.unlink()
    try:
        import pythoncom  # type: ignore
        import win32com.client  # type: ignore
    except Exception:
        raise ValueError("Word 文件需要本机安装 Microsoft Word 与 pywin32（pip install pywin32）才能自动转 PDF；也可以先在 Word 里另存为 PDF 后再上传")
    word = None
    doc = None
    try:
        pythoncom.CoInitialize()
        word = win32com.client.DispatchEx('Word.Application')
        word.Visible = False
        word.DisplayAlerts = 0
        try:
            word.AutomationSecurity = 3  # msoAutomationSecurityForceDisable：不执行宏
        except Exception:
            pass
        doc = word.Documents.Open(str(src.resolve()), ConfirmConversions=False, ReadOnly=True, AddToRecentFiles=False, Visible=False)
        doc.ExportAsFixedFormat(OutputFileName=str(out.resolve()), ExportFormat=17)  # wdExportFormatPDF
    except Exception as e:
        raise ValueError(f"Word 转 PDF 失败（需要本机安装 Microsoft Word）：{e}")
    finally:
        try:
            if doc is not None:
                doc.Close(False)
        except Exception:
            pass
        try:
            if word is not None:
                word.Quit()
        except Exception:
            pass
        try:
            pythoncom.CoUninitialize()
        except Exception:
            pass
    if not out.exists() or out.stat().st_size == 0:
        raise ValueError("Word 转 PDF 失败：未生成有效的 PDF 文件")
    return out


def ensure_pdf_for_parse(path: Path, conv_dir: Path, tag: str) -> Path:
    """收件箱文件是 PDF 直接返回；是 Word（.doc / .docx）则用本机 Word 转成 PDF 临时文件后返回。"""
    suffix = path.suffix.lower()
    if suffix == '.pdf':
        return path
    if suffix in ('.docx', '.doc'):
        return convert_word_to_pdf(path, conv_dir, tag)
    raise ValueError(f"不支持的文件类型：{path.name}（仅支持 PDF / Word：.pdf / .docx / .doc）")


def import_whole_book_from_inbox(conn: sqlite3.Connection, data_root: Path, row, upload_id: str, q_path: Path, a_path: Path) -> dict:
    """整本上传到占位章节时：按整书解析到该平台/科目（内部资料「<科目>练习」），移除占位空章节与收件箱记录。
    调用方负责事务；调用前已确认该科目下没有任何题目（不会覆盖已有数据）。"""
    book = extract_book(q_path, a_path)
    material_name = f"{row['subject_name']}练习"
    now = now_utc()
    m_row = conn.execute(
        "SELECT id FROM materials WHERE platform_id=? AND subject_id=? AND name=? LIMIT 1",
        (row['platform_id'], row['subject_id'], material_name),
    ).fetchone()
    if m_row:
        material_id = m_row['id']
    else:
        m_sort = conn.execute(
            "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM materials WHERE platform_id=? AND subject_id=?",
            (row['platform_id'], row['subject_id']),
        ).fetchone()[0]
        material_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO materials(id, platform_id, subject_id, name, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
            (material_id, row['platform_id'], row['subject_id'], material_name, m_sort, now, now),
        )
    q_src_id, q_rel, _ = ensure_source(conn, data_root, material_id, 'question', q_path, reuse_existing=False)
    a_src_id, a_rel, _ = ensure_source(conn, data_root, material_id, 'answer', a_path, reuse_existing=False)

    placeholder_mid = row['material_id']
    placeholder_title = row['chapter_title']
    conn.execute("DELETE FROM inbox_uploads WHERE id=?", (upload_id,))
    if placeholder_mid != material_id:
        # 占位章节所在容器没有任何题目（调用前已校验），连同章节一并清理
        conn.execute("DELETE FROM materials WHERE id=?", (placeholder_mid,))
    conn.execute("DELETE FROM chapters WHERE material_id=?", (material_id,))

    total_q = 0
    for ch_idx, ch in enumerate(book):
        ch_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO chapters(id, material_id, title, page_start, page_end, sort_index, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
            (ch_id, material_id, ch['title'], ch['page_start'], ch['page_end'], ch_idx, now, now),
        )
        total_q += insert_chapter_questions(conn, ch_id, q_src_id, a_src_id, ch['questions'], now)
    conn.execute("UPDATE materials SET updated_at=? WHERE id=?", (now, material_id))
    kinds = {k: sum(1 for c in book for q in c['questions'] if q['kind'] == k) for k in KIND_LABELS}
    return {
        'upload_id': upload_id, 'mode': 'whole_book',
        'discipline': row['discipline_name'], 'platform': row['platform_name'], 'subject': row['subject_name'],
        'material': material_name, 'material_id': material_id,
        'removed_placeholder': placeholder_title if placeholder_mid != material_id else None,
        'chapters': len(book), 'questions': total_q,
        'kinds': {k: v for k, v in kinds.items() if v},
        'question_source': q_rel, 'answer_source': a_rel,
    }


def process_inbox_upload(conn: sqlite3.Connection, data_root: Path, upload_id: str) -> dict:
    """解析一条上传收件箱记录：
    - 目标章节标题含「第X章」或 PDF 只有一章 → 替换该章题目（单章模式）；
    - 目标章节是占位名（没有第X章）且 PDF 含多章且该科目下还没有题目 → 整书入库该平台/科目（整本模式）。"""
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        "SELECT i.*, c.title chapter_title, c.material_id, c.sort_index, m.name material_name, m.platform_id, m.subject_id, "
        "p.name platform_name, s.name subject_name, d.name discipline_name "
        "FROM inbox_uploads i JOIN chapters c ON c.id=i.chapter_id JOIN materials m ON m.id=c.material_id "
        "JOIN platforms p ON p.id=m.platform_id JOIN subjects s ON s.id=m.subject_id "
        "LEFT JOIN disciplines d ON d.id=p.discipline_id WHERE i.id=?",
        (upload_id,),
    ).fetchone()
    if not row:
        raise ValueError(f"找不到上传记录：{upload_id}")
    if row['status'] == 'done':
        raise ValueError("该上传已入库（status=done），不重复处理")
    q_path = data_root / row['question_stored_path']
    if not q_path.exists():
        raise ValueError(f"收件箱中的题目 PDF 不存在：{q_path}")
    if not row['answer_stored_path']:
        raise ValueError("该上传没有答案 PDF；当前解析器需要同时上传题目册与答案册（请删除后重新上传答案）")
    a_path = data_root / row['answer_stored_path']
    if not a_path.exists():
        raise ValueError(f"收件箱中的答案 PDF 不存在：{a_path}")
    # Word（.doc / .docx）文件先用本机 Microsoft Word 转成 PDF 临时文件；PDF 原样使用
    conv_dir = data_root / 'tmp' / 'word_convert' / upload_id
    q_pdf = ensure_pdf_for_parse(q_path, conv_dir, 'question')
    a_pdf = ensure_pdf_for_parse(a_path, conv_dir, 'answer')
    target_num = chapter_num_from_title(row['chapter_title'])
    try:
        q_doc = fitz.open(str(q_pdf))
        a_doc = fitz.open(str(a_pdf))
    except Exception as e:
        raise ValueError(f"无法打开上传的文件（PDF 或 Word 转出的 PDF）：{e}")
    q_chapters = find_q_chapters(q_doc)
    if target_num is None and len(q_chapters) > 1:
        # 整本上传到占位章节：仅当目标科目下还没有任何题目时才自动按整书入库（防止误覆盖已有题库）
        existing_q = conn.execute(
            "SELECT COUNT(*) FROM questions q JOIN chapters c ON c.id=q.chapter_id JOIN materials m ON m.id=c.material_id "
            "WHERE m.platform_id=? AND m.subject_id=? AND q.deleted_at IS NULL",
            (row['platform_id'], row['subject_id']),
        ).fetchone()[0]
        if existing_q == 0:
            res = import_whole_book_from_inbox(conn, data_root, row, upload_id, q_pdf, a_pdf)
            shutil.rmtree(conv_dir, ignore_errors=True)
            return res
        raise ValueError(
            f"上传的 PDF 含 {len(q_chapters)} 章，但目标章节「{row['chapter_title']}」标题里没有「第X章」，且该科目下已有 {existing_q} 道题；"
            "请把目标章节改名为「第X章 …」后重新上传（只替换该章），或分章上传。未改动任何题目。"
        )
    ch = extract_single_chapter(q_doc, a_doc, target_num, row['chapter_title'])
    q_src_id, q_rel, _ = ensure_source(conn, data_root, row['material_id'], 'question', q_pdf, reuse_existing=False)
    a_src_id, a_rel, _ = ensure_source(conn, data_root, row['material_id'], 'answer', a_pdf, reuse_existing=False)
    shutil.rmtree(conv_dir, ignore_errors=True)

    # 只替换目标章节的题目（级联清理该章作答/错题/标记），并更新章节页码为本次上传 PDF 的页范围
    old_q = conn.execute("SELECT COUNT(*) FROM questions WHERE chapter_id=?", (row['chapter_id'],)).fetchone()[0]
    conn.execute("DELETE FROM questions WHERE chapter_id=?", (row['chapter_id'],))
    now = now_utc()
    # 上传的是「本章单独 PDF」时页码从 1 开始；若上传整本，则沿用解析到的章范围
    q_page_count = q_doc.page_count
    page_start = 1
    page_end = q_page_count
    if ch['num'] is not None and len(find_q_chapters(q_doc)) > 1:
        page_start, page_end = ch['page_start'], ch['page_end']
    new_title = row['chapter_title']
    if row['chapter_title'] == WHOLE_CHAPTER_TITLE:
        # 选「整本科目」但上传的是单章 PDF：把占位章节改名为解析出的真实章节标题
        parsed_title = f"第{int_to_cn(ch['num'])}章 {ch.get('source_title') or ''}".strip()
        if parsed_title != f"第{int_to_cn(ch['num'])}章":
            new_title = parsed_title
    conn.execute(
        "UPDATE chapters SET title=?, page_start=?, page_end=?, updated_at=? WHERE id=?",
        (new_title, page_start, page_end, now, row['chapter_id']),
    )
    # 若 PDF 内的真实章范围与首页不同（如整本上传），题目引用的页码需要相对整个 PDF，extract 已按整本页码给出
    questions = ch['questions']
    total = insert_chapter_questions(conn, row['chapter_id'], q_src_id, a_src_id, questions, now)
    conn.execute(
        "UPDATE inbox_uploads SET status='done', processed_at=?, updated_at=? WHERE id=?",
        (now, now, upload_id),
    )
    return {
        'upload_id': upload_id, 'mode': 'single_chapter',
        'chapter_id': row['chapter_id'], 'chapter_title': new_title,
        'discipline': row['discipline_name'], 'platform': row['platform_name'], 'subject': row['subject_name'],
        'replaced_questions': old_q, 'questions': total,
        'kinds': {k: sum(1 for q in questions if q['kind'] == k) for k in KIND_LABELS if any(q['kind'] == k for q in questions)},
        'question_source': q_rel, 'answer_source': a_rel,
    }


def list_inbox(db_path: Path, only_pending: bool = True):
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    sql = ("SELECT i.id, i.status, i.chapter_id, c.title chapter_title, d.name discipline_name, p.name platform_name, s.name subject_name, m.name material_name, "
           "i.question_file_name, i.answer_file_name, i.question_stored_path, i.answer_stored_path, i.question_byte_size, i.answer_byte_size, i.created_at, i.processed_at "
           "FROM inbox_uploads i JOIN chapters c ON c.id=i.chapter_id JOIN materials m ON m.id=c.material_id "
           "JOIN platforms p ON p.id=m.platform_id JOIN subjects s ON s.id=m.subject_id "
           "LEFT JOIN disciplines d ON d.id=p.discipline_id")
    if only_pending:
        sql += " WHERE i.status='pending'"
    sql += " ORDER BY i.created_at, i.rowid"
    try:
        rows = [dict(r) for r in conn.execute(sql)]
    except sqlite3.OperationalError as e:
        if 'no such table' in str(e):
            rows = []
        else:
            conn.close()
            raise
    conn.close()
    return rows


def main():
    ap = argparse.ArgumentParser(description='斯尔《只做好题》PDF → 本地题库直导（含主观题；收件箱自动识别整本/单章上传；目录为 学科→平台→科目→章节）')
    ap.add_argument('--question-pdf')
    ap.add_argument('--answer-pdf')
    ap.add_argument('--db', default=None, help='默认自动读取应用数据目录（root.json 或 LOCALAPPDATA）')
    ap.add_argument('--discipline', default=None, help='学科名称（如 注册会计师）；同名平台存在于多个学科时必须指定')
    ap.add_argument('--platform', default='斯尔')
    ap.add_argument('--subject', default='会计')
    ap.add_argument('--material')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--ensure-material', action='store_true')
    ap.add_argument('--ensure-sources', action='store_true')
    ap.add_argument('--no-backup', action='store_true')
    ap.add_argument('--list-inbox', action='store_true', help='列出上传收件箱（默认只列待解析）')
    ap.add_argument('--all-status', action='store_true', help='配合 --list-inbox：列出全部状态')
    ap.add_argument('--inbox', default=None, help='处理指定 id 的上传记录')
    ap.add_argument('--inbox-all', action='store_true', help='处理全部待解析的上传记录')
    args = ap.parse_args()

    db_path = Path(args.db) if args.db else default_db_path()

    if args.list_inbox:
        if not db_path.exists():
            raise SystemExit(f"数据库不存在：{db_path}")
        rows = list_inbox(db_path, only_pending=not args.all_status)
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return

    if args.inbox or args.inbox_all:
        if not db_path.exists():
            raise SystemExit(f"数据库不存在：{db_path}")
        ids = [args.inbox] if args.inbox else [r['id'] for r in list_inbox(db_path, only_pending=True)]
        if not ids:
            print("收件箱没有待解析的上传。")
            return
        if not args.apply:
            for uid in ids:
                conn = sqlite3.connect(str(db_path))
                conn.row_factory = sqlite3.Row
                row = conn.execute(
                    "SELECT i.*, c.title chapter_title, m.name material_name, d.name discipline_name, p.name platform_name, s.name subject_name "
                    "FROM inbox_uploads i JOIN chapters c ON c.id=i.chapter_id JOIN materials m ON m.id=c.material_id "
                    "JOIN platforms p ON p.id=m.platform_id JOIN subjects s ON s.id=m.subject_id "
                    "LEFT JOIN disciplines d ON d.id=p.discipline_id WHERE i.id=?", (uid,)
                ).fetchone()
                conn.close()
                if not row:
                    print(f"[{uid}] 找不到记录")
                    continue
                print(f"[dry-run] {uid} → {row['discipline_name'] or '-'} / {row['platform_name']} / {row['subject_name']} / {row['chapter_title']}  题目={row['question_file_name']}  答案={row['answer_file_name'] or '(无)'}")
            print("dry-run：未写入数据库。确认无误后加 --apply 执行解析入库。")
            return
        data_root = db_path.parent
        conn = sqlite3.connect(str(db_path), timeout=10.0)
        conn.execute('PRAGMA busy_timeout = 10000')
        backup_path = backup_db(conn, data_root) if not args.no_backup else None
        conn.close()
        if backup_path:
            print(f"已备份数据库到：{backup_path}")
        ok = 0
        for uid in ids:
            conn = sqlite3.connect(str(db_path), timeout=10.0)
            conn.execute('PRAGMA busy_timeout = 10000')
            ensure_schema_v2(conn)
            conn.execute('PRAGMA foreign_keys = ON')
            try:
                conn.execute('BEGIN IMMEDIATE')
                res = process_inbox_upload(conn, data_root, uid)
                conn.commit()
                # 入库成功后清理收件箱里这份上传的临时副本（题目/答案 PDF 已复制到 sources/，这里只是重复副本）
                shutil.rmtree(data_root / 'inbox' / uid, ignore_errors=True)
                ok += 1
                print("已入库：" + json.dumps(res, ensure_ascii=False))
            except Exception as e:
                conn.rollback()
                print(f"[{uid}] 处理失败（保持待解析，未改动该章数据）：{e}", file=sys.stderr)
            finally:
                conn.close()
        try:
            conn = sqlite3.connect(str(db_path), timeout=10.0)
            conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            conn.close()
        except sqlite3.Error:
            pass
        print(f"收件箱处理完成：成功 {ok}/{len(ids)}")
        if ok < len(ids):
            sys.exit(1)
        return

    if not args.question_pdf or not args.answer_pdf or not args.material:
        ap.error('整书模式需要 --question-pdf、--answer-pdf、--material；或使用 --list-inbox / --inbox-all / --inbox <id>')

    q_pdf = Path(args.question_pdf)
    a_pdf = Path(args.answer_pdf)
    t0 = time.time()
    book = extract_book(q_pdf, a_pdf)
    counts = {k: sum(1 for c in book for q in c['questions'] if q['kind'] == k) for k in KIND_LABELS}
    total = sum(counts.values())
    print(f"解析完成：{len(book)} 章，{total} 题（{kind_summary(counts)}），耗时 {time.time() - t0:.1f}s")
    print(f"数据库：{db_path}（存在={db_path.exists()}）")
    for ch in book:
        cc = {k: sum(1 for q in ch['questions'] if q['kind'] == k) for k in KIND_LABELS}
        print(f"  {ch['title']}  PDF p.{ch['page_start']}-{ch['page_end']}  答案 p.{ch['answer_page_start']}-{ch['answer_page_end']}  "
              f"{len(ch['questions'])} 题（{kind_summary(cc)}）")
    if not args.apply:
        print("dry-run：未写入数据库。确认无误后加 --apply 执行写入。")
        return
    if not db_path.exists():
        raise SystemExit(f"数据库不存在：{db_path}")
    res = apply_book(db_path, book, args.platform, args.subject, args.material, q_pdf, a_pdf,
                     args.ensure_material, args.ensure_sources, backup=not args.no_backup, discipline=args.discipline)
    print("写入完成：", json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
