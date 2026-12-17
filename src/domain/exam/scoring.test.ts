import { describe, expect, it } from 'vitest';
import { autoScoring, isAutoScoring, totalPoints } from './scoring';
import { DEFAULT_SCORING, type QType } from './types';

const make = (type: QType, n: number, points: number | null = null) => Array.from({ length: n }, () => ({ type, points }));

describe('autoScoring', () => {
  it('20 câu trắc nghiệm → 0,5 mỗi câu', () => {
    const qs = make('mcq', 20);
    expect(autoScoring(qs).mcq).toBe(0.5);
    expect(totalPoints(qs, autoScoring(qs))).toBe(10);
  });

  it('đề chuẩn Bộ 12/4/6 giữ nguyên 0,25 / 1 / 0,5', () => {
    const qs = [...make('mcq', 12), ...make('tf', 4), ...make('short', 6)];
    expect(autoScoring(qs)).toEqual(DEFAULT_SCORING);
  });

  it('chia lẻ vẫn tổng đủ 10', () => {
    const qs = make('mcq', 30);
    expect(autoScoring(qs).mcq).toBe(0.3333);
    expect(totalPoints(qs, autoScoring(qs))).toBe(10);
  });

  it('dạng không có trong đề giữ mặc định (không vượt 10 điểm)', () => {
    const s = autoScoring(make('mcq', 1));
    expect(s).toEqual({ ...DEFAULT_SCORING, mcq: 10 });
  });

  it('câu có điểm riêng được trừ ra, phần còn lại chia cho các câu khác', () => {
    const qs = [...make('mcq', 16), ...make('short', 1, 2)];
    const s = autoScoring(qs);
    expect(s.mcq).toBe(0.5);
    expect(totalPoints(qs, s)).toBe(10);
  });

  it('nhận ra thang giáo viên đã tự chỉnh', () => {
    const qs = make('mcq', 20);
    expect(isAutoScoring(autoScoring(qs), qs)).toBe(true);
    expect(isAutoScoring(DEFAULT_SCORING, qs)).toBe(false);
  });
});
