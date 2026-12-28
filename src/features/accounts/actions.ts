'use server';
// Quản lý tài khoản: giáo viên (admin) có toàn quyền thêm / sửa / xoá mọi tài khoản và bài làm.
// Luật nằm ở service.ts (dùng chung với MCP); ở đây chỉ xác định người gọi, ghi nhật ký, làm mới trang.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';
import { recordTrace } from '@/server/trace';
import * as service from './service';

export type Res = service.Res;

const uuid = z.string().uuid();
const FullName = z.string().trim().min(1, 'Nhập họ tên.').max(80, 'Họ tên quá dài.');
const field = (f: FormData, k: string) => String(f.get(k) ?? '');
const accountInput = (f: FormData) => ({ full_name: field(f, 'full_name'), username: field(f, 'username'), role: field(f, 'role'), class_id: field(f, 'class_id') });

const refresh = (id?: string) => {
  revalidatePath('/gv/hoc-sinh');
  if (id) revalidatePath(`/gv/hoc-sinh/${id}`);
  revalidatePath('/gv/lop');
};

export async function createAccount(_: unknown, form: FormData): Promise<Res> {
  const me = await requireTeacher();
  const res = await service.createAccount(me, { ...accountInput(form), password: field(form, 'password'), teacher_code: field(form, 'teacher_code') });
  if (res.ok) refresh();
  return res;
}

export async function updateAccount(id: string, _: unknown, form: FormData): Promise<Res> {
  const me = await requireTeacher();
  const res = await service.updateAccount(me, id, accountInput(form));
  if (res.ok) refresh(id);
  return res;
}

export async function setStudentClass(id: string, classId: string | null): Promise<Res> {
  await requireTeacher();
  if (!uuid.safeParse(id).success || (classId && !uuid.safeParse(classId).success)) return { ok: false, error: 'Dữ liệu không hợp lệ.' };
  const supabase = await supabaseServer();
  const { error } = await supabase.from('profiles').update({ class_id: classId }).eq('id', id).eq('role', 'student');
  if (error) return { ok: false, error: 'Chưa chuyển lớp được.' };
  refresh(id);
  return { ok: true };
}

export async function renameAccount(id: string, fullName: string): Promise<Res> {
  await requireTeacher();
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Tài khoản không hợp lệ.' };
  const name = FullName.safeParse(fullName);
  if (!name.success) {
    const msg = name.error.issues[0].message;
    return { ok: false, error: msg, fieldErrors: { full_name: msg } };
  }
  const supabase = await supabaseServer();
  const { error } = await supabase.from('profiles').update({ full_name: name.data }).eq('id', id);
  if (error) return { ok: false, error: 'Chưa đổi được tên.' };
  refresh(id);
  return { ok: true };
}

// ---------------------------------------------------------------- mật khẩu, khoá

/** Đặt mật khẩu: `password` rỗng → tạo mật khẩu tạm và bắt đổi ở lần đăng nhập tới. */
export async function setPassword(id: string, password: string, mustChange: boolean): Promise<Res> {
  const me = await requireTeacher();
  const res = await service.setPassword(await supabaseServer(), me, id, password, mustChange);
  if (!res.ok) return res;
  const generated = !password;
  void recordTrace({
    level: 'warn',
    category: 'auth',
    event: 'admin_password_reset_revoke',
    user_id: id,
    username: res.username ?? null,
    path: `/gv/hoc-sinh/${id}`,
    message: `${me.username} đặt lại mật khẩu${id !== me.id ? ' và đăng xuất mọi thiết bị' : ''}`,
    meta: { by: me.username, generated, mustChange: generated || mustChange, revoked: id !== me.id },
  });
  refresh(id);
  return res;
}

export async function setLocked(id: string, locked: boolean): Promise<Res> {
  const me = await requireTeacher();
  const res = await service.setLocked(await supabaseServer(), me, id, locked);
  if (!res.ok) return res;
  void recordTrace({
    level: 'warn',
    category: 'auth',
    event: 'admin_account_locked',
    user_id: id,
    username: res.username ?? null,
    path: `/gv/hoc-sinh/${id}`,
    message: locked ? `${me.username} đã khoá tài khoản` : `${me.username} đã mở khoá tài khoản`,
    meta: { by: me.username, locked },
  });
  refresh(id);
  return res;
}

// ---------------------------------------------------------------- xoá

/** Xoá hẳn tài khoản cùng mọi bài làm của tài khoản đó. */
export async function deleteAccount(id: string): Promise<Res> {
  const me = await requireTeacher();
  const res = await service.deleteAccount(me, id);
  if (!res.ok) return res;
  refresh();
  redirect('/gv/hoc-sinh');
}

/** Xoá một bài làm (học sinh được làm lại nếu bài giao còn mở). */
export async function deleteAttempt(attemptId: string, back?: string): Promise<Res> {
  const me = await requireTeacher();
  if (!uuid.safeParse(attemptId).success) return { ok: false, error: 'Bài làm không hợp lệ.' };
  const t = await service.deleteAttempt(await supabaseServer(), attemptId);
  if (!t) return { ok: false, error: 'Không tìm thấy bài làm.' };
  if (t === 'failed') return { ok: false, error: 'Chưa xoá được bài làm.' };
  void recordTrace({
    level: 'info',
    category: 'admin',
    event: 'attempt_deleted',
    user_id: me.id,
    username: me.username,
    attempt_id: attemptId,
    message: `Xoá bài làm của ${t.guest_name || 'học sinh'}`,
    meta: { assignment_id: t.assignment_id, student_id: t.student_id },
  });
  refresh(t.student_id ?? undefined);
  revalidatePath(`/gv/bai-giao/${t.assignment_id}`);
  revalidatePath('/gv');
  if (back?.startsWith('/gv/')) redirect(back);
  return { ok: true, message: 'Đã xoá bài làm.' };
}
