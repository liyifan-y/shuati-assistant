import type { DocumentType, QuestionKind, ReviewStatus, SourceRole, WarningCode, WrongStatus } from './contracts/domain';
import { WARNING_LABELS } from './contracts/domain';

export function formatPercent(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return `${Math.round(v * 1000) / 10}%`;
}

export function formatYuan(v: number): string {
  if (v === 0) return '¥0.0000';
  return `¥${v < 0.01 ? v.toFixed(6) : v.toFixed(4)}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shortHash(hash: string | null | undefined, len = 10): string {
  if (!hash) return '—';
  return hash.length > len ? `${hash.slice(0, len)}…` : hash;
}

export const KIND_LABELS: Record<QuestionKind, string> = {
  single_choice: '单选题',
  multiple_choice: '多选题',
  true_false: '判断题',
  calculation: '计算分析题',
  comprehensive: '综合题',
  short_answer: '简答题',
  unsupported: '非客观题',
};

export const KIND_BADGES: Record<QuestionKind, string> = {
  single_choice: 'badge-blue',
  multiple_choice: 'badge-blue',
  true_false: 'badge-blue',
  calculation: 'badge-amber',
  comprehensive: 'badge-amber',
  short_answer: 'badge-amber',
  unsupported: 'badge-gray',
};

/** 判断题的固定两个选项（不占用 A–D 选项，答案存 T=正确 / F=错误） */
export const TRUE_FALSE_OPTIONS: readonly { key: 'T' | 'F'; text: string }[] = [
  { key: 'T', text: '正确' },
  { key: 'F', text: '错误' },
];

/** 单个答案 key 的展示文字：判断题 T/F → 正确/错误，其余保持原字母 */
export function answerKeyLabel(kind: QuestionKind, key: string): string {
  if (kind === 'true_false') {
    const k = key.trim().toUpperCase();
    if (k === 'T') return '正确';
    if (k === 'F') return '错误';
  }
  return key;
}

/** 把一组答案 key 格式化成可读文字（如 判断题：T → 正确；选择题：A、B） */
export function formatAnswerKeys(kind: QuestionKind, keys: readonly string[]): string {
  return keys.map((k) => answerKeyLabel(kind, k)).join('、');
}

export const STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: '待校对',
  confirmed: '已确认',
  flagged: '标疑',
};

export const ROLE_LABELS: Record<SourceRole, string> = {
  question: '题目册',
  answer: '答案册',
  mixed: '混排 PDF',
};

export const DOC_TYPE_LABELS: Record<DocumentType, string> = {
  text: '文字版',
  scanned: '扫描版',
  mixed: '混合版',
};

export const WRONG_STATUS_LABELS: Record<WrongStatus, string> = {
  none: '未错',
  active: '错题集中',
  mastered: '已掌握',
  removed: '已移出',
};

export const JOB_STATUS_LABELS: Record<string, string> = {
  pending: '排队中',
  running: '解析中',
  succeeded: '已完成',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
};

export function warningLabel(code: WarningCode): string {
  return WARNING_LABELS[code] ?? code;
}

export const TAG_LABELS: Record<string, string> = {
  important: '★ 重点',
  doubtful: '? 存疑',
  mastered: '✓ 已掌握',
};

export const MODE_LABELS: Record<string, string> = {
  practice: '章节顺序',
  random: '随机抽题',
  wrong_only: '只刷错题',
  tag_only: '只刷标记题',
};

/** 解析形如 "A. xxx  B. yyy" 的选项行（校对台辅助拆分用） */
export function splitOptionLine(line: string): { key: string; text: string } | null {
  const m = line.trim().match(/^([A-Ha-h])\s*[.．、)）:：]\s*(.*)$/);
  if (!m) return null;
  const text = m[2].trim();
  if (!text) return null;
  return { key: m[1].toUpperCase(), text };
}

/** 从一段文本中拆分出多个选项（同一行含多个 "A. … B. …" 时） */
export function splitOptionsFromLine(line: string): { key: string; text: string }[] {
  const t = line.trim();
  if (!t) return [];
  const re = /(?:^|\s)([A-Ha-h])\s*[.．、)）]\s*/g;
  const marks: { key: string; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    marks.push({ key: m[1].toUpperCase(), start: m.index + (m[0].startsWith(' ') || m[0].startsWith('\t') ? 1 : 0), end: re.lastIndex });
  }
  if (marks.length === 0) return [];
  const out: { key: string; text: string }[] = [];
  for (let i = 0; i < marks.length; i++) {
    const textEnd = i + 1 < marks.length ? marks[i + 1].start : t.length;
    const text = t.slice(marks[i].end, textEnd).trim();
    if (text) out.push({ key: marks[i].key, text });
  }
  return out;
}
