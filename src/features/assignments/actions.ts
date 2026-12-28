'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { zodFieldErrors } from '@/lib/validation';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';
import { recordTrace } from '@/server/trace';
import * as service from './service';

export type AsgState = { error?: string; fieldErrors?: Record<string, string>; ok?: boolean } | undefined;

const fromForm = (f: FormData) => ({
  exam_id: String(f.get('exam_id') ?? ''),
  class_id: String(f.get('class_id') ?? ''),
  restrict_to_class: f.get('restrict_to_class') === 'on',
  title: String(f.get('title') ?? ''),
  opens_at: String(f.get('opens_at') ?? ''),
  closes_at: String(f.get('closes_at') ?? ''),
  duration_minutes: f.get('duration_minutes'),
  max_attempts: f.get('max_attempts'),
  shuffle_questions: f.get('shuffle_questions') === 'on',
  shuffle_choices: f.get('shuffle_choices') === 'on',
  access_password: String(f.get('access_password') ?? ''),
  result_mode: String(f.get('result_mode') ?? 'score_answers'),
  result_release: String(f.get('result_release') ?? 'on_submit'),
});

export async function createAssignment(_: AsgState, form: FormData): Promise<AsgState> {
  const me = await requireTeacher();
  const parsed = service.AssignmentCreateSchema.safeParse(fromForm(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message, fieldErrors: zodFieldErrors(parsed.error) };
  const v = parsed.data;
  const data = await service.createAssignment(await supabaseServer(), v);
  if (!data) return { error: 'Chưa tạo được link bài làm. Hãy thử lại.' };
  void recordTrace({
    level: 'info',
    category: 'admin',
    event: 'assignment_created',
    user_id: me.id,
    username: me.username,
    assignment_code: data.code,
    path: `/gv/de/${v.exam_id}/giao`,
    message: `Tạo link "${v.title}"`,
    meta: { assignment_id: data.id, class_id: v.class_id, restrict_to_class: v.class_id ? v.restrict_to_class : false },
  });
  revalidatePath('/gv');
  revalidatePath(`/gv/de/${v.exam_id}`);
  redirect(`/gv/bai-giao/${data.id}`);
}

/** Tạo nhanh 1 link làm bài mặc định cho đề chưa có link nào. */
export async function createQuickAssignment(examId: string) {
  const me = await requireTeacher();
  if (!z.string().uuid().safeParse(examId).success) return;
  const supabase = await supabaseServer();
  const { data: exam } = await supabase.from('exams').select('id, title').eq('id', examId).maybeSingle();
  if (!exam) return;
  const { data } = await supabase
    .from('assignments')
    .insert({
      exam_id: exam.id,
      class_id: null,
      title: exam.title,
      opens_at: new Date().toISOString(),
      closes_at: null,
      duration_minutes: 45,
      max_attempts: 1,
      shuffle_questions: true,
      shuffle_choices: true,
      access_password: null,
      result_mode: 'score_answers',
      result_release: 'on_submit',
      restrict_to_class: false,
      is_quick_link: true,
    })
    .select('id, code')
    .maybeSingle();
  await supabase.from('exams').update({ status: 'published' }).eq('id', exam.id);
  void recordTrace({
    level: 'info',
    category: 'admin',
    event: 'assignment_created',
    user_id: me.id,
    username: me.username,
    assignment_code: data?.code ?? null,
    path: `/gv/de/${exam.id}`,
    message: `Tạo link nhanh cho "${exam.title}"`,
  });
  revalidatePath('/gv');
  revalidatePath(`/gv/de/${exam.id}`);
}

export async function updateAssignment(id: string, _: AsgState, form: FormData): Promise<AsgState> {
  await requireTeacher();
  const parsed = service.AssignmentUpdateSchema.safeParse({
    title: String(form.get('title') ?? ''),
    class_id: String(form.get('class_id') ?? ''),
    restrict_to_class: form.get('restrict_to_class') === 'on',
    opens_at: String(form.get('opens_at') ?? ''),
    closes_at: String(form.get('closes_at') ?? ''),
    duration_minutes: form.get('duration_minutes'),
    max_attempts: form.get('max_attempts'),
    shuffle_questions: form.get('shuffle_questions') === 'on',
    shuffle_choices: form.get('shuffle_choices') === 'on',
    result_mode: String(form.get('result_mode') ?? 'score_answers'),
    result_release: String(form.get('result_release') ?? 'on_submit'),
    access_password: String(form.get('access_password') ?? ''),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message, fieldErrors: zodFieldErrors(parsed.error) };
  const res = await service.updateAssignment(await supabaseServer(), id, parsed.data);
  if (!res.ok) return { error: 'Chưa lưu được.' };
  revalidatePath('/gv');
  revalidatePath(`/gv/bai-giao/${id}`);
  if (res.examId) revalidatePath(`/gv/de/${res.examId}`);
  return { ok: true };
}

async function setOpen(id: string, open: boolean) {
  await requireTeacher();
  const examId = await service.setAssignmentOpen(await supabaseServer(), id, open);
  revalidatePath('/gv');
  revalidatePath(`/gv/bai-giao/${id}`);
  if (examId) revalidatePath(`/gv/de/${examId}`);
}
export async function closeNow(id: string) { await setOpen(id, false); }
export async function reopenNow(id: string) { await setOpen(id, true); }

export async function deleteAssignment(id: string) {
  await requireTeacher();
  const examId = await service.deleteAssignment(await supabaseServer(), id);
  revalidatePath('/gv');
  if (examId) revalidatePath(`/gv/de/${examId}`);
  redirect('/gv');
}
