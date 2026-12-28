import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

// Nghiệp vụ Bài giao dùng chung cho web (Server Action) và AI (MCP). Quyền do RLS quyết định theo `db`.

const OptionalUuid = z.union([z.literal(''), z.string().uuid({ message: 'Lớp không hợp lệ.' })]).transform((v) => v || null);
const OptionalDate = z.union([z.literal(''), z.string().datetime({ offset: true, message: 'Giờ đóng không hợp lệ.' })]).transform((v) => v || null);

const fields = {
  title: z.string().trim().min(1, 'Vui lòng nhập tên bài.').max(200, 'Tên bài tối đa 200 ký tự.'),
  class_id: OptionalUuid,
  restrict_to_class: z.boolean(),
  opens_at: z.string().datetime({ offset: true, message: 'Giờ mở không hợp lệ.' }),
  closes_at: OptionalDate,
  duration_minutes: z.coerce
    .number({ message: 'Thời gian phải là số nguyên từ 1 đến 600 phút.' })
    .int('Thời gian phải là số nguyên từ 1 đến 600 phút.')
    .min(1, 'Thời gian phải từ 1 đến 600 phút.')
    .max(600, 'Thời gian phải từ 1 đến 600 phút.'),
  max_attempts: z.coerce
    .number({ message: 'Số lượt làm phải là số nguyên từ 1 đến 20.' })
    .int('Số lượt làm phải là số nguyên từ 1 đến 20.')
    .min(1, 'Số lượt làm phải từ 1 đến 20.')
    .max(20, 'Số lượt làm phải từ 1 đến 20.'),
  shuffle_questions: z.boolean(),
  shuffle_choices: z.boolean(),
  access_password: z.string().trim().max(40, 'Mật khẩu tối đa 40 ký tự.'),
  result_mode: z.enum(['none', 'score', 'score_answers']),
  result_release: z.enum(['on_submit', 'after_close']),
};
const closesAfterOpens = (v: { opens_at: string; closes_at: string | null }) => !v.closes_at || new Date(v.closes_at) > new Date(v.opens_at);
const closesError = { message: 'Giờ đóng phải sau giờ mở.', path: ['closes_at'] };

export const AssignmentUpdateSchema = z.object(fields).refine(closesAfterOpens, closesError);
export const AssignmentCreateSchema = z.object({ exam_id: z.string().uuid(), ...fields }).refine(closesAfterOpens, closesError);
export type AssignmentUpdate = z.output<typeof AssignmentUpdateSchema>;
export type AssignmentCreate = z.output<typeof AssignmentCreateSchema>;

const toRow = <T extends AssignmentUpdate>(v: T) => ({
  ...v,
  restrict_to_class: v.class_id ? v.restrict_to_class : false,
  access_password: v.access_password || null,
});

/** Tạo Bài giao và đánh dấu đề đã phát hành. null = không tạo được (đề/lớp không thuộc người gọi, lỗi CSDL). */
export async function createAssignment(db: SupabaseClient, v: AssignmentCreate): Promise<{ id: string; code: string } | null> {
  // Bài giao thuộc chủ của đề, kể cả khi admin là người giao (CSDL bắt buộc cùng chủ).
  const { data: exam } = await db.from('exams').select('owner_id').eq('id', v.exam_id).maybeSingle();
  if (!exam) return null;
  const { data, error } = await db.from('assignments').insert({ ...toRow(v), owner_id: exam.owner_id }).select('id, code').single();
  if (error || !data) return null;
  await db.from('exams').update({ status: 'published' }).eq('id', v.exam_id);
  return data;
}

export async function updateAssignment(db: SupabaseClient, id: string, v: AssignmentUpdate): Promise<{ ok: boolean; examId?: string }> {
  const { data, error } = await db.from('assignments').update(toRow(v)).eq('id', id).select('exam_id').maybeSingle();
  return { ok: !error, examId: data?.exam_id };
}

/** Đóng ngay hoặc mở lại ngay (mở lại thì bỏ giờ đóng). Trả exam_id, undefined nếu không tìm thấy. */
export async function setAssignmentOpen(db: SupabaseClient, id: string, open: boolean): Promise<string | undefined> {
  const { data: a } = await db.from('assignments').select('opens_at, exam_id').eq('id', id).maybeSingle();
  if (!a) return undefined;
  const now = new Date();
  const opens = new Date(a.opens_at);
  const patch = open
    ? { closes_at: null, ...(opens > now ? { opens_at: now.toISOString() } : {}) }
    : { closes_at: (opens < now ? now : new Date(opens.getTime() + 1000)).toISOString() };
  const { error } = await db.from('assignments').update(patch).eq('id', id);
  return error ? undefined : a.exam_id;
}

/** Xoá Bài giao cùng mọi Bài làm của nó. Trả exam_id, undefined nếu không xoá được. */
export async function deleteAssignment(db: SupabaseClient, id: string): Promise<string | undefined> {
  const { data } = await db.from('assignments').delete().eq('id', id).select('exam_id').maybeSingle();
  return data?.exam_id;
}
