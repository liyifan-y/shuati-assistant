#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
把「斯尔《只做好题》」系列的题目册（带文本层 PDF）与答案册 PDF 解析成题库并写入本地 SQLite。
支持：单项选择题、多项选择题、判断题（√/×/正确/错误 → T/F）、计算分析题、综合题、简答题
（主观题保留参考答案/解析，在应用内自评；判断题固定「正确/错误」两个选项自动判分）。
另适配注会「斯尔其他」两本专项书型（按整本自动识别，不依赖「第X章」）：
  - 《5年真题》（会计）：按年分章（2021–2025），每套试卷 29 题（单选 13 / 多选 12 / 计算分析 2 / 综合 2），
    题型内题号从 1 重新编号，入库时按套内顺序连续编号 1–29；
  - 《精准冲刺200题》（会计）：按模块分章（第一~第四模块），全书题号 1–200 连续。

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
# 2026 新版排版（中级《只做好题》）题号可到三位数（如 2.101 / 6.119）；旧排版保持两位，避免把 9.125 这类小数误当题号
QNUM_RE_WIDE = re.compile(r'^(\d{1,2})\.(\d{1,3})(?:\s+|$)(.*)$')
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
    # 新排版（2026 中级《只做好题》）：页脚网课广告、领资料广告、空页码分隔页里的「C]」噪声行
    if '购买最新网课请加微信号' in s or '新网课请加微信号' in s or '中级免费题库' in s or s in ('扫码免费领取', 'C]'):
        return True
    # OCR 页（经济法第 10 页）混入的扫描噪声：「5斯尔教育」「SINCERE EDú」「J」「⑥」（只认确定的噪声串，避免误删正文单字符）
    if 'SINCERE' in s.upper() or s.startswith('5斯尔教育') or s in ('J', '⑥'):
        return True
    return re.fullmatch(r'·\s*\d+\s*·', s) is not None


_ORDERED_LAYOUT_CACHE = {}


def is_ordered_layout(doc) -> bool:
    """2026 中级《只做好题》新排版：正文里夹着独立文本框（顶部溢出框），PDF 内容流顺序与
    视觉顺序不一致（题号 8.12/14.12 等会排到整页最后），需要按坐标(y,x)重排每一页。
    用书里的专属广告行自动识别；旧排版（注会 6 科）不走此分支，保证解析结果 0 变化。"""
    key = id(doc)
    try:
        cached = getattr(doc, '_ordered_layout', None)
        if cached is not None:
            return cached
    except Exception:
        pass
    if key in _ORDERED_LAYOUT_CACHE:
        return _ORDERED_LAYOUT_CACHE[key]
    flag = False
    try:
        for i in range(min(doc.page_count, 12)):
            t = doc[i].get_text('text') or ''
            if '购买最新网课请加微信号' in t or '扫码免费领取' in t or '中级学习计划表' in t:
                flag = True
                break
    except Exception:
        flag = False
    try:
        doc._ordered_layout = flag
    except Exception:
        _ORDERED_LAYOUT_CACHE[key] = flag
    return flag


def _ordered_page_lines(page, tol: float = 2.5):
    """按视觉坐标取行（2026 中级新排版专用）：以 span 为单位，按视觉行分组（纵向中心差 ≤ tol pt），
    行内按 x 从左到右。新排版的重点文字是「双描」的（同一段字画两遍、错开几 pt），
    这里按几何覆盖 + 行尾/行首重叠去重，还原成没重复的正文。只输出片段（不合并成一行），
    仍交给原有 parse_questions / parse_details 的 join_text 合并。"""
    d = page.get_text('dict')
    spans = []
    for b in d.get('blocks', []):
        if b.get('type') != 0:
            continue
        for l in b.get('lines', []):
            for sp in l.get('spans', []):
                txt = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', sp.get('text', '')).strip()
                if not txt:
                    continue
                x0, y0, x1, y1 = sp['bbox']
                yc = (y0 + y1) / 2
                if yc <= 34:
                    # 页眉带（页面最顶部 y≤34pt）：全册审计确认只有网课广告行 + 书眉
                    # （「第一章|总论」「只做好题·经济法答案册」等，重点字双描后按可见性碎片散开，
                    # 会混成「只·经题」粘到上一题末尾），正文从 y≈54 才开始，整带丢弃。
                    continue
                if x1 <= x0:
                    x1 = x0 + len(txt) * 1.0
                spans.append((yc, x0, x1, txt))
    if not spans:
        return []
    spans.sort(key=lambda it: (it[0], it[1]))
    groups = []
    for yc, x0, x1, txt in spans:
        if groups and abs(yc - groups[-1][0]) <= tol:
            groups[-1][1].append((x0, x1, txt))
        else:
            groups.append([yc, [(x0, x1, txt)]])

    out = []
    for _, g in groups:
        g.sort(key=lambda it: (it[0], it[1]))
        if any(re.search(r'网课请加微信|扫码免费领取|中级学习计划表|中级免费题库', t) for _, _, t in g):
            continue  # 整行页脚/页眉广告（含被拆成「C]」「0」「新网课请加微信号…」的碎片）
        kept = []  # (x0, x1)
        acc = ''
        for x0, x1, txt in g:
            w = max(1.0, x1 - x0)
            ratio = 0.0
            for kx0, kx1 in kept:
                ov = min(x1, kx1) - max(x0, kx0)
                if ov > 0:
                    ratio = max(ratio, ov / w)
            if ratio >= 0.7:
                continue  # 双描的同一段字：整段跳过
            if kept and 0.15 <= ratio:
                # 错位双描：与已保留文字只在尾部重叠，去掉重复前缀
                # （重叠 3 字也要剥：如「20年」在下一段开头重画一次）
                kmax = min(len(acc), len(txt))
                k = kmax
                while k >= 3 and not acc.endswith(txt[:k]):
                    k -= 1
                if k >= 3 and (k == len(txt) or k <= len(txt) - 1):
                    txt = txt[k:]
                    if not txt:
                        continue
            kept.append((x0, x1))
            out.append(txt)
            acc = join_text(acc, txt)
    return out


def raw_lines(doc, p: int):
    if is_ordered_layout(doc):
        return _ordered_page_lines(doc[p])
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
            if rest and rest[0] in ('|', '｜'):
                continue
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


def _strip_page_header(ls, chapter):
    """新排版页眉常被拆成多行且被列宽截断（「第六章」/「|」/「长期股权投资和合营安排」，
    或「第十一」/「借款费用」/「|」/「答案与解析」，甚至「十」/「资产负」/「|」/「答案与解析」）。
    在页首识别一整段页眉碎片（必须含强线索：竖线 / 答案与解析 / 第X章…），整段丢掉，
    避免混进题干/解析；没有强线索则原样返回，避免误删正文表格首格。"""
    if not chapter:
        return ls
    compact = re.sub(r'\s+', '', chapter.get('title') or '')
    num = chapter.get('num')
    token = f"第{int_to_cn(num)}章" if num else ''

    def classify(s):
        if is_furniture(s):
            return 'weak'
        if '|' in s or '｜' in s:
            return 'strong'
        if RUN_HDR_RE.match(s):
            return 'strong'
        c0 = re.sub(r'[\s\u3000]+', '', s)
        if not c0:
            return None
        if c0 in ('答案与解析', '答案与', '解析', '续表'):
            return 'strong'
        if '答案与' in c0 and len(c0) <= 12:
            return 'strong'
        if token:
            if c0.startswith(token):
                rest = c0[len(token):]
                if not rest or (compact and len(rest) <= len(compact) + 2 and all(ch in compact for ch in rest)):
                    return 'strong'
                return None
            if len(c0) <= len(token) and c0 in token:  # 被截断的章号：十 / 第三 / 第十一 / 第十三
                return 'weak'
        if compact and len(c0) <= len(compact) + 2 and all(ch in compact for ch in c0):
            return 'weak'
        return None

    i = 0
    strong = False
    while i < len(ls) and i < 14:
        cls = classify(ls[i])
        if cls is None:
            break
        if cls == 'strong':
            strong = True
        i += 1
    return ls[i:] if strong else ls


def _merge_badge_lines(ls):
    """2026 新排版把「做新变」栏目标徽拆成两行 span（做 / 新变），合回一行标记。"""
    out, i = [], 0
    while i < len(ls):
        if (ls[i].strip() == '做' and i + 2 < len(ls) and ls[i + 1].strip() == '新变'
                and sec_kind(ls[i + 2])):
            out.append('做新变')
            i += 2
        else:
            out.append(ls[i])
            i += 1
    return out


def clean_lines(doc, start: int, end: int, chapter=None):
    out = []
    ordered = is_ordered_layout(doc)
    for p in range(start - 1, end):
        ls = raw_lines(doc, p)
        if ordered:
            ls = _strip_page_header(ls, chapter)
            ls = _merge_badge_lines(ls)
        for s in ls:
            if is_furniture(s) or RUN_HDR_RE.match(s):
                continue
            if '答案与解析' in s and ('|' in s or '｜' in s):
                continue
            if s == '做新变':
                if ordered:
                    # 新排版保留标记行：parse_questions 跳过它，parse_details 用它截断紧跟在后的「速查答案表」
                    out.append((p + 1, s))
                continue
            if s in ('续表', '答案与解析', '精准答疑'):
                continue
            out.append((p + 1, s))
    return out


def parse_questions(doc, ch):
    lines = clean_lines(doc, ch['page'], ch['end'], ch)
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

    ordered = is_ordered_layout(doc)
    for page, s in lines:
        if ordered and s == '做新变':
            continue
        sk = sec_kind(s)
        if sk:
            finalize()
            kind = sk
            continue
        if kind is None and not has_sections:
            kind = 'comprehensive'  # 整章没有题型分节（如「综合题演练」）→ 直接按主观综合题解析
        if kind is None or kind == 'other':
            continue
        m = (QNUM_RE_WIDE if is_ordered_layout(doc) else QNUM_RE).match(s)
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
    for q in qs:
        if q['kind'] == 'true_false':
            # 判断题的「（　　）」作答括号可能单占一行或跟在句尾，从题干末尾去掉
            q['stem'] = re.sub(r'[\s\u3000]*[（(][\s\u3000\u2003\u2005]*[）)]\s*$', '', q['stem']).strip()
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
    lines = clean_lines(doc, ch['page'], ch['end'], ch)
    n = len(lines)
    sub = r'\d{1,3}' if is_ordered_layout(doc) else r'\d{1,2}'
    qn_re = rf'\d{{1,2}}\.{sub}'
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
        m = re.match(rf'^(\d{{1,2}})\.({sub})\D{{0,3}}斯尔解析(.*)$', s)
        if m and int(m.group(1)) == ch['num']:
            no = int(m.group(2))
        else:
            for back in (1, 2):
                if i - back >= 0:
                    pm = re.match(rf'^(\d{{1,2}})\.({sub})\s*$', lines[i - back][1])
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
        if is_ordered_layout(doc):
            # 「做新变」栏目标徽之后紧跟该栏的速查答案表（题号 + 答案），不是上一题的解析，从标记处截断
            for t in range(i + 1, j):
                if lines[t][1] == '做新变':
                    j = t
                    break
        kind = sec_at[i] or ('comprehensive' if not has_sections else 'unknown')
        full_no = f"{ch['num']}.{no}"
        if kind in OBJECTIVE_LETTER_KINDS or kind == 'true_false':
            parts = [after.strip()] if after.strip() else []
            for t in range(i + 1, j):
                x = lines[t][1]
                if re.fullmatch(rf'\d{{1,2}}\.{sub}', x.strip()):
                    # 独立数字行：旧排版一律当题号跳过（保持回归一致）；
                    # 新排版 span 拆分会把公式里的 7.5 等单独成行，只在紧邻下一条「斯尔解析」且章号匹配时才当题号跳过
                    if (not is_ordered_layout(doc)) or (t == j - 1 and x.strip().startswith(f"{ch['num']}.")):
                        continue
                if re.match(rf'^\d{{1,2}}\.{sub}\D{{0,3}}斯尔解析', x):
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
                if re.fullmatch(rf'\d{{1,2}}\.{sub}', x.strip()):
                    # 独立数字行：旧排版一律当题号跳过（保持回归一致）；
                    # 新排版 span 拆分会把公式里的 7.5 等单独成行，只在紧邻下一条「斯尔解析」且章号匹配时才当题号跳过
                    if (not is_ordered_layout(doc)) or (t == j - 1 and x.strip().startswith(f"{ch['num']}.")):
                        continue
                if re.match(rf'^\d{{1,2}}\.{sub}\D{{0,3}}斯尔解析', x):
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
            raw_t = lines[t][1]
            if not raw_t:
                continue
            if re.fullmatch(rf'\d{{1,2}}\.{sub}', raw_t.strip()) and (
                    (not is_ordered_layout(doc)) or (t == j - 1 and raw_t.strip().startswith(f"{ch['num']}."))):
                continue
            end_page = max(page, lines[t][0])
            break
        dpend[full_no] = end_page
    return keys, details, dpages, dpend, kinds


# ---------------------------------------------------------------------------
# 注会《5年真题》《精准冲刺200题》专项解析（按年 / 按模块分章，题号规则与《只做好题》不同）
# ---------------------------------------------------------------------------
EXAM_SEC_NAMES = {
    '单项选择题': 'single_choice', '多项选择题': 'multiple_choice', '判断题': 'true_false',
    '计算分析题': 'calculation', '综合题': 'comprehensive', '简答题': 'short_answer',
    '案例分析题': 'comprehensive', '计算问答题': 'calculation',
}
EXAM_SEC_RE = re.compile(r'^\s*[一二三四五六七八九十]+\s*[、.．]\s*(单项选择题|多项选择题|判断题|计算分析题|综合题|简答题|案例分析题|计算问答题)')
EXAM_AD_KW = ('更多精品网课', 'KS100211', '新浪微博', '斯尔教育微信', '扫码免费领取', '注会学习计划表', '注会免费题库',
              '背记重点', '扫码全知道', '正面提问', '反面背记', '填空练习', '实时纠错', '扫码示例')
EXAM_YEAR_RE = re.compile(r'(20\d\d)\s*年\s*[·.．]?\s*会计')
MODULE_RE = re.compile(r'第([一二三四五])模块')
MODULE_NAME_RE = re.compile(r'第([一二三四五])模块[\s|｜\u2003\u2002]*([\u4e00-\u9fff]{2,10})')


def _exam_skip_line(s: str) -> bool:
    t = s.strip()
    if not t:
        return True
    if is_furniture(t) or any(k in t for k in EXAM_AD_KW):
        return True
    if '题目册' in t and len(t) <= 20:
        return True
    if '答案与解析' in t and len(t) <= 30:
        return True
    if EXAM_YEAR_RE.search(t):
        return True
    if '真题试卷' in t and len(t) <= 30:
        return True
    if MODULE_RE.search(t) and len(t) <= 40:
        return True
    if t.startswith('精准冲刺200'):
        return True
    return False


def _bbox_cov(b, a) -> float:
    x0, y0, x1, y1 = b
    ax0, ay0, ax1, ay1 = a
    w = min(x1, ax1) - max(x0, ax0)
    h = min(y1, ay1) - max(y0, ay0)
    if w <= 0 or h <= 0:
        return 0.0
    return w * h / max(1.0, (x1 - x0) * (y1 - y0))


def _exam_page_lines(doc, p: int, footer_band: bool = False):
    """按 PDF 内容流顺序取行（保留 span 内空白：答案字母与解析同行时靠空白识别；
    同一段文字被画两遍（整行/重点字双描）时按 span 几何覆盖去重）。
    《5年真题》：题目册为大幅面拼版（1190×808，每页左右两书页）、答案册为普通页，
    两者的页脚带（y≥H-55）都只有页码数字/网课广告/背记卡推广，整带丢弃（footer_band=True）。"""
    page = doc[p]
    h, w = page.rect.height, page.rect.width
    spread = w > 900
    d = page.get_text('dict')
    seen = []
    out = []
    for b in d.get('blocks', []):
        if b.get('type') != 0:
            continue
        for l in b.get('lines', []):
            if (spread or footer_band) and l['bbox'][1] >= h - 55:
                continue
            parts = []
            for sp in l.get('spans', []):
                txt = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', sp.get('text', ''))
                if not txt.strip():
                    continue
                bb = tuple(sp['bbox'])
                if any(_bbox_cov(bb, s) >= 0.6 for s in seen):
                    continue
                seen.append(bb)
                parts.append(txt)
            if parts:
                line = ''.join(parts).strip()
                if line:
                    out.append(line)
    return out


def _exam_parse_q_past(q_doc):
    """《5年真题》题目册：按页眉年份分章（2021–2025），每个题型内题号从 1 重新编号。"""
    chapters = {}
    cur_year = None
    sec = None
    cur = None
    expected = 0

    def close():
        nonlocal cur
        if cur is not None:
            chapters.setdefault(cur['_year'], []).append(cur)
            cur = None

    for p in range(q_doc.page_count):
        raw = _exam_page_lines(q_doc, p, footer_band=True)
        for s in raw[:3]:
            m = EXAM_YEAR_RE.search(s)
            if m:
                cur_year = int(m.group(1))
                break
        for s in raw:
            if _exam_skip_line(s):
                continue
            sm = EXAM_SEC_RE.match(s)
            if sm:
                close()
                sec = EXAM_SEC_NAMES.get(sm.group(1))
                expected = 0
                continue
            if sec is None:
                continue
            m = re.match(r'^(\d{1,2})\s*[.．]\s*(.*)$', s)
            if m and int(m.group(1)) == expected + 1:
                close()
                expected = int(m.group(1))
                cur = {'_year': cur_year, 'kind': sec, 'qno': expected, 'stem': norm(m.group(2)),
                       'options': [], 'page_start': p + 1, 'page_end': p + 1}
                continue
            if cur is None:
                continue
            cur['page_end'] = p + 1
            if sec in OBJECTIVE_LETTER_KINDS:
                segs = split_option_line(s) if len(cur['options']) < 4 else None
                if segs and segs[0][0] == 'ABCD'[len(cur['options'])]:
                    for letter, text in segs:
                        if len(cur['options']) < 4:
                            cur['options'].append({'key': letter, 'text': norm(text)})
                    continue
                if cur['options']:
                    cur['options'][-1]['text'] = join_text(cur['options'][-1]['text'], norm(s))
                else:
                    cur['stem'] = join_text(cur['stem'], norm(s)) if cur['stem'] else norm(s)
            else:
                cur['stem'] = append_subjective(cur['stem'], s) if cur['stem'] else norm(s)
    close()
    return chapters


def _exam_parse_a_past(a_doc):
    """《5年真题》答案册：按页眉年份分章；解析以「斯尔解析」（选择题）或「答案与采分点」（主观题）起头。"""
    years = {}
    cur_year = None
    sec = None
    cur = None
    last_no = 0
    pending_no = None

    def close():
        nonlocal cur
        if cur is not None:
            years.setdefault(cur['_year'], []).append(cur)
            cur = None

    def start_item(page, kind, qno, key=None, expl=''):
        nonlocal cur, last_no
        close()
        cur = {'_year': cur_year, 'kind': kind, 'qno': qno, 'key': key, 'expl': expl,
               'page_start': page, 'page_end': page}
        last_no = qno

    for p in range(a_doc.page_count):
        raw = _exam_page_lines(a_doc, p, footer_band=True)
        for s in raw[:3]:
            m = EXAM_YEAR_RE.search(s)
            if m:
                cur_year = int(m.group(1))
                break
        for s in raw:
            if _exam_skip_line(s):
                continue
            sm = EXAM_SEC_RE.match(s)
            if sm:
                close()
                sec = EXAM_SEC_NAMES.get(sm.group(1))
                last_no = 0
                pending_no = None
                continue
            if sec is None:
                continue
            mn = re.fullmatch(r'(\d{1,2})\s*[.．]', s)
            if mn:
                pending_no = int(mn.group(1))
                continue
            if '斯尔解析' in s:
                qno = pending_no if pending_no is not None else last_no + 1
                pending_no = None
                after = s.split('斯尔解析', 1)[1].strip()
                key = None
                if sec in OBJECTIVE_LETTER_KINDS:
                    km = re.match(r'^([A-D]{1,4})(?![A-Za-z])\s*(.*)$', after)
                    if km:
                        key = km.group(1)
                        after = km.group(2)
                start_item(p + 1, sec, qno, key=key, expl=after)
                continue
            if s.replace(' ', '') == '答案与采分点':
                start_item(p + 1, sec, last_no + 1)
                continue
            if cur is None:
                continue
            cur['page_end'] = p + 1
            if cur['kind'] in OBJECTIVE_LETTER_KINDS:
                if cur['key'] is None:
                    km = re.match(r'^([A-D](?:\s*[A-D]){0,3})(?!\S)(.*)$', s)
                    if km:
                        cur['key'] = re.sub(r'\s+', '', km.group(1))
                        rest = km.group(2).strip()
                        if rest:
                            cur['expl'] = join_text(cur['expl'], rest) if cur['expl'] else rest
                        continue
                cur['expl'] = join_text(cur['expl'], s) if cur['expl'] else s
            else:
                cur['expl'] = append_subjective(cur['expl'], s) if cur['expl'] else s
    close()
    return years


def _exam_parse_q_200(q_doc):
    """《精准冲刺200题》题目册：按模块分章，全书题号 1–200 连续（题号单独成行）。返回 (按模块题目, 模块名)。"""
    chapters = {}
    mod_names = {}
    cur_mod = None
    sec = None
    cur = None
    expected = 0

    def close():
        nonlocal cur
        if cur is not None:
            chapters.setdefault(cur['_mod'], []).append(cur)
            cur = None

    for p in range(q_doc.page_count):
        raw = _exam_page_lines(q_doc, p)
        for s in raw:
            mm = MODULE_RE.search(s)
            if mm:
                cur_mod = cn_to_int(mm.group(1))
                nm = MODULE_NAME_RE.search(s)
                if nm and cur_mod not in mod_names:
                    mod_names[cur_mod] = nm.group(2)
                continue
            if _exam_skip_line(s):
                continue
            sm = EXAM_SEC_RE.match(s)
            if sm:
                close()
                sec = EXAM_SEC_NAMES.get(sm.group(1))
                continue
            if sec is None:
                continue
            if re.fullmatch(r'\d{1,3}', s):
                n = int(s)
                if n == expected + 1:
                    close()
                    expected = n
                    cur = {'_mod': cur_mod, 'qno': n, 'kind': sec, 'stem': '', 'options': [],
                           'page_start': p + 1, 'page_end': p + 1}
                    continue
            if cur is None:
                continue
            cur['page_end'] = p + 1
            if sec in OBJECTIVE_LETTER_KINDS:
                segs = split_option_line(s) if len(cur['options']) < 4 else None
                if segs and segs[0][0] == 'ABCD'[len(cur['options'])]:
                    for letter, text in segs:
                        if len(cur['options']) < 4:
                            cur['options'].append({'key': letter, 'text': norm(text)})
                    continue
                if cur['options']:
                    cur['options'][-1]['text'] = join_text(cur['options'][-1]['text'], norm(s))
                else:
                    cur['stem'] = join_text(cur['stem'], norm(s)) if cur['stem'] else norm(s)
            else:
                cur['stem'] = append_subjective(cur['stem'], s) if cur['stem'] else norm(s)
    close()
    return chapters, mod_names


def _exam_parse_a_200(a_doc):
    """《精准冲刺200题》答案册：按模块分章；题号单独成行，随后「斯尔解析」+ 答案字母行（可带前导空白/字母间空格）。"""
    chapters = {}
    cur_mod = None
    sec = None
    cur = None
    pending_no = None

    def close():
        nonlocal cur
        if cur is not None:
            chapters.setdefault(cur['_mod'], []).append(cur)
            cur = None

    for p in range(a_doc.page_count):
        raw = _exam_page_lines(a_doc, p)
        for s in raw:
            mm = MODULE_RE.search(s)
            if mm:
                cur_mod = cn_to_int(mm.group(1))
                continue
            if _exam_skip_line(s):
                continue
            sm = EXAM_SEC_RE.match(s)
            if sm:
                close()
                sec = EXAM_SEC_NAMES.get(sm.group(1))
                pending_no = None
                continue
            if sec is None:
                continue
            if re.fullmatch(r'\d{1,3}', s):
                pending_no = int(s)
                continue
            if '斯尔解析' in s:
                if pending_no is None:
                    raise ValueError(f"《精准冲刺200题》答案册第 {p + 1} 页「斯尔解析」前缺少题号：{s[:40]!r}")
                after = s.split('斯尔解析', 1)[1].strip()
                key = None
                if sec in OBJECTIVE_LETTER_KINDS:
                    km = re.match(r'^([A-D]{1,4})(?![A-Za-z])\s*(.*)$', after)
                    if km:
                        key = km.group(1)
                        after = km.group(2)
                close()
                cur = {'_mod': cur_mod, 'kind': sec, 'qno': pending_no, 'key': key, 'expl': after,
                       'page_start': p + 1, 'page_end': p + 1}
                pending_no = None
                continue
            if cur is None:
                continue
            cur['page_end'] = p + 1
            if cur['kind'] in OBJECTIVE_LETTER_KINDS:
                if cur['key'] is None:
                    km = re.match(r'^([A-D](?:\s*[A-D]){0,3})(?!\S)(.*)$', s)
                    if km:
                        cur['key'] = re.sub(r'\s+', '', km.group(1))
                        rest = km.group(2).strip()
                        if rest:
                            cur['expl'] = join_text(cur['expl'], rest) if cur['expl'] else rest
                        continue
                cur['expl'] = join_text(cur['expl'], s) if cur['expl'] else s
            else:
                cur['expl'] = append_subjective(cur['expl'], s) if cur['expl'] else s
    close()
    return chapters


def detect_special_style(q_doc, a_doc):
    """识别注会专项书型：'past'=《5年真题》（按年分章）、'sprint200'=《精准冲刺200题》（按模块分章）。"""
    try:
        qt = '\n'.join((q_doc[i].get_text('text') or '') for i in range(min(q_doc.page_count, 40)))
        at = '\n'.join((a_doc[i].get_text('text') or '') for i in range(min(a_doc.page_count, 6)))
    except Exception:
        return None
    if '精准冲刺200' in qt or '精准冲刺200' in at:
        return 'sprint200'
    if ('真题试卷' in qt or '5年真题' in qt or '5 年真题' in qt) and EXAM_YEAR_RE.search(qt):
        return 'past'
    return None


def _extract_special_past(q_doc, a_doc):
    qch = _exam_parse_q_past(q_doc)
    ach = _exam_parse_a_past(a_doc)
    if not qch:
        raise ValueError('《5年真题》题目册未解析出任何年份的试题')
    if sorted(qch) != sorted(ach):
        raise ValueError(f'《5年真题》题目册年份 {sorted(qch)} 与答案册年份 {sorted(ach)} 不一致')
    book = []
    for ch_idx, year in enumerate(sorted(qch)):
        qs, as_ = qch[year], ach[year]
        if not as_:
            raise ValueError(f'《5年真题》{year} 年答案册未解析出答案与解析')
        if len(qs) != len(as_):
            raise ValueError(f'《5年真题》{year} 年题目册 {len(qs)} 题与答案册 {len(as_)} 题数量不一致')
        keys, details, dpages, dpend, kinds = {}, {}, {}, {}, {}
        qlist = []
        for i, (q, a) in enumerate(zip(qs, as_), 1):
            if q['kind'] != a['kind'] or q['qno'] != a['qno']:
                raise ValueError(f"《5年真题》{year} 年第 {i} 题题目册（{q['kind']}/{q['qno']}）与答案册（{a['kind']}/{a['qno']}）不一致")
            no = str(i)  # 每套试卷内连续编号（单选 1–13 → 多选 14–25 → 计算 26–27 → 综合 28–29）
            keys[no] = a['key']
            details[no] = norm(a['expl'])
            dpages[no] = a['page_start']
            dpend[no] = a['page_end']
            kinds[no] = a['kind']
            qlist.append({'no': no, 'kind': q['kind'], 'stem': norm(q['stem']), 'options': q['options'],
                          'page_start': q['page_start'], 'page_end': q['page_end']})
        out_qs = _validate_and_build(qlist, keys, details, dpages, dpend, kinds, ch_idx + 1,
                                     min(x['page_start'] for x in as_))
        book.append({
            'num': ch_idx + 1,
            'title': f'{year}年真题试卷',
            'page_start': min(x['page_start'] for x in qs),
            'page_end': max(x['page_end'] for x in qs),
            'answer_page_start': min(x['page_start'] for x in as_),
            'answer_page_end': max(x['page_end'] for x in as_),
            'questions': out_qs,
        })
    return book


def _extract_special_200(q_doc, a_doc):
    qch, q_names = _exam_parse_q_200(q_doc)
    ach = _exam_parse_a_200(a_doc)
    if not qch:
        raise ValueError('《精准冲刺200题》题目册未解析出任何模块的试题')
    if sorted(qch) != sorted(ach):
        raise ValueError(f'《精准冲刺200题》题目册模块 {sorted(qch)} 与答案册模块 {sorted(ach)} 不一致')
    book = []
    all_nos = []
    for ch_idx, mod in enumerate(sorted(qch)):
        qs, as_ = qch[mod], ach[mod]
        if not as_:
            raise ValueError(f'《精准冲刺200题》第{int_to_cn(mod)}模块答案册未解析出答案与解析')
        if len(qs) != len(as_):
            raise ValueError(f'《精准冲刺200题》第{int_to_cn(mod)}模块题目册 {len(qs)} 题与答案册 {len(as_)} 题数量不一致')
        keys, details, dpages, dpend, kinds = {}, {}, {}, {}, {}
        qlist = []
        for i, (q, a) in enumerate(zip(qs, as_), 1):
            if q['kind'] != a['kind'] or q['qno'] != a['qno']:
                raise ValueError(f"《精准冲刺200题》第 {q['qno']} 题题目册（{q['kind']}/{q['qno']}）与答案册（{a['kind']}/{a['qno']}）不一致")
            no = str(q['qno'])
            all_nos.append(q['qno'])
            keys[no] = a['key']
            details[no] = norm(a['expl'])
            dpages[no] = a['page_start']
            dpend[no] = a['page_end']
            kinds[no] = a['kind']
            qlist.append({'no': no, 'kind': q['kind'], 'stem': norm(q['stem']), 'options': q['options'],
                          'page_start': q['page_start'], 'page_end': q['page_end']})
        out_qs = _validate_and_build(qlist, keys, details, dpages, dpend, kinds, ch_idx + 1,
                                     min(x['page_start'] for x in as_))
        name = q_names.get(mod, '')
        book.append({
            'num': ch_idx + 1,
            'title': f'第{int_to_cn(mod)}模块 {name}'.strip(),
            'page_start': min(x['page_start'] for x in qs),
            'page_end': max(x['page_end'] for x in qs),
            'answer_page_start': min(x['page_start'] for x in as_),
            'answer_page_end': max(x['page_end'] for x in as_),
            'questions': out_qs,
        })
    if all_nos != list(range(1, len(all_nos) + 1)):
        raise ValueError(f'《精准冲刺200题》全书题号不连续：{all_nos[:10]}…{all_nos[-5:]}')
    return book


def special_book_chapters(q_doc, a_doc):
    """收件箱流程用：识别专项书型并返回章节列表（年 / 模块）；非专项书返回 []。"""
    style = detect_special_style(q_doc, a_doc)
    if style == 'past':
        qch = _exam_parse_q_past(q_doc)
        out = []
        for i, year in enumerate(sorted(qch)):
            qs = qch[year]
            out.append({'num': i + 1, 'title': f'{year}年真题试卷',
                        'page': min(x['page_start'] for x in qs), 'end': max(x['page_end'] for x in qs)})
        return out
    if style == 'sprint200':
        qch, names = _exam_parse_q_200(q_doc)
        out = []
        for i, mod in enumerate(sorted(qch)):
            qs = qch[mod]
            out.append({'num': i + 1, 'title': f'第{int_to_cn(mod)}模块 {names.get(mod, "")}'.strip(),
                        'page': min(x['page_start'] for x in qs), 'end': max(x['page_end'] for x in qs)})
        return out
    return []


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
    if not q_chapters:
        # 非《只做好题》章体例：注会《5年真题》（按年）、《精准冲刺200题》（按模块）
        style = detect_special_style(q_doc, a_doc)
        if style == 'past':
            return _extract_special_past(q_doc, a_doc)
        if style == 'sprint200':
            return _extract_special_200(q_doc, a_doc)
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
        if detect_special_style(question_doc, answer_doc):
            raise ValueError("该 PDF 是注会专项书型（《5年真题》/《精准冲刺200题》）：只支持在目标章节为「整本上传（待解析）」且该科目下还没有题目时按整本自动入库")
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
    if not q_chapters:
        # 注会专项书型（《5年真题》按年、《精准冲刺200题》按模块）也按多章整本入库处理
        q_chapters = special_book_chapters(q_doc, a_doc)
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
