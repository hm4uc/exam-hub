// Chia điểm theo đúng thành phần của đề (đề chỉ có trắc nghiệm, có Đúng/Sai, có trả lời ngắn…).
import { DEFAULT_SCORING, type QType, type Scoring } from './types';

export const QTYPES: readonly QType[] = ['mcq', 'tf', 'short'];

type Scored = { type: QType; points?: number | null };

const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function countTypes(questions: Scored[]): Record<QType, number> {
  const n = { mcq: 0, tf: 0, short: 0 };
  for (const q of questions) n[q.type]++;
  return n;
}

/**
 * Chia đủ 10 điểm cho các câu chưa đặt điểm riêng, giữ tỉ lệ thang Bộ giữa các dạng (0,25 : 1 : 0,5).
 * Ví dụ: 20 câu trắc nghiệm → 0,5 mỗi câu; đề chuẩn 12/4/6 → đúng 0,25 / 1 / 0,5.
 * Dạng không có câu nào cần chia thì giữ giá trị mặc định.
 */
export function autoScoring(questions: Scored[], scale10 = true): Scoring {
  const res: Scoring = { ...DEFAULT_SCORING, scale10 };
  const free = questions.filter((q) => q.points == null);
  const left = 10 - questions.reduce((s, q) => s + (q.points ?? 0), 0);
  const weight = free.reduce((s, q) => s + DEFAULT_SCORING[q.type], 0);
  if (left <= 0 || weight === 0) return res;
  const n = countTypes(free);
  for (const t of QTYPES) if (n[t]) res[t] = round4((DEFAULT_SCORING[t] * left) / weight);
  return res;
}

/** Thang đang lưu có còn đúng bằng thang chia tự động không (giáo viên chưa tự chỉnh). */
export function isAutoScoring(scoring: Scoring, questions: Scored[]): boolean {
  const auto = autoScoring(questions);
  const n = countTypes(questions);
  return QTYPES.every((t) => !n[t] || scoring[t] === auto[t]);
}

/** Tổng điểm tối đa của đề, làm tròn để bỏ sai số khi chia lẻ (30 câu × 0,3333 → 10). */
export function totalPoints(questions: Scored[], scoring: Scoring): number {
  return Math.round(questions.reduce((s, q) => s + (q.points ?? scoring[q.type]), 0) * 100) / 100;
}
