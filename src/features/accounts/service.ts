import 'server-only';
// Nghiệp vụ tài khoản và bài làm, dùng chung cho web (Server Action) và AI (MCP).
// Thao tác trên auth.users dùng service role nên RLS không che: mọi hàm phải kiểm tra `me` (loadTarget) trước.
// Không cho tự xoá / tự khoá / tự hạ quyền.
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { TEACHER_CODE_RE, maxLocalLength, withTeacherPrefix } from '@/domain/tenant';
import { zodFieldErrors } from '@/lib/validation';
import type { UserRole } from '@/server/auth';
import { supabaseAdmin } from '@/server/supabase/admin';
import { usernameToEmail } from '@/server/supabase/env';

/** Người thực hiện: phiên web hoặc chủ tài khoản đã cấp quyền cho AI. */
export interface Manager { id: string; role: UserRole; username: string; teacher_code: string | null }

export type Res = { ok: true; message?: string; password?: string; username?: string } | { ok: false; error: string; fieldErrors?: Record<string, string> };

const uuid = z.string().uuid();
const Username = z.string().trim().toLowerCase().regex(/^[a-z0-9._]{3,30}$/, 'Tên đăng nhập dài 3–30 ký tự: chữ không dấu, số, dấu chấm, gạch dưới.');
const FullName = z.string().trim().min(1, 'Nhập họ tên.').max(80, 'Họ tên quá dài.');
const Password = z.string().min(6, 'Mật khẩu cần ít nhất 6 ký tự.').max(72, 'Mật khẩu quá dài.');
const Role = z.enum(['student', 'teacher']);
const ClassId = z.union([z.literal(''), z.string().uuid()]).transform((v) => v || null);

/** Mật khẩu tạm dễ đọc (không có ký tự dễ nhầm). */
function tempPassword() {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => a[b % a.length]).join('');
}

/** Tài khoản đích mà người dùng hiện tại được quản lý: admin → bất kỳ; giáo viên → chỉ học sinh của mình. */
async function loadTarget(me: Manager, id: string) {
  const { data } = await supabaseAdmin().from('profiles').select('id, username, role, owner_id, class_id').eq('id', id).maybeSingle();
  if (!data) return null;
  if (me.role === 'admin') return data;
  return data.role === 'student' && data.owner_id === me.id ? data : null;
}

async function teacherCodeOf(ownerId: string | null) {
  if (!ownerId) return null;
  const { data } = await supabaseAdmin().from('profiles').select('teacher_code').eq('id', ownerId).maybeSingle();
  return data?.teacher_code ?? null;
}

async function usernameTaken(username: string, exceptId?: string) {
  const { data } = await supabaseAdmin().from('profiles').select('id').ilike('username', username).maybeSingle();
  return !!data && data.id !== exceptId;
}

// ---------------------------------------------------------------- thêm

const TeacherCode = z.string().trim().toLowerCase().regex(TEACHER_CODE_RE, 'Mã giáo viên gồm 2–12 ký tự chữ không dấu hoặc số.');
const CreateSchema = z.object({
  full_name: FullName, username: Username, role: Role, class_id: ClassId,
  password: z.union([z.literal(''), Password]),
});

export interface AccountInput { full_name: string; username: string; role: string; class_id: string }

export async function createAccount(me: Manager, input: AccountInput & { password: string; teacher_code: string }): Promise<Res & { id?: string }> {
  const parsed = CreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message, fieldErrors: zodFieldErrors(parsed.error) };
  const { full_name, role, class_id } = parsed.data;
  if (role === 'teacher' && me.role !== 'admin') return { ok: false, error: 'Chỉ quản trị viên mới tạo được tài khoản giáo viên.', fieldErrors: { role: 'Chỉ quản trị viên tạo được giáo viên.' } };
  let teacherCode = '';
  if (role === 'teacher') {
    const tc = TeacherCode.safeParse(input.teacher_code);
    if (!tc.success) return { ok: false, error: tc.error.issues[0].message, fieldErrors: { teacher_code: tc.error.issues[0].message } };
    teacherCode = tc.data;
  }
  // Học sinh của giáo viên có mã "gva" đăng nhập bằng "gva.<tên>".
  const username = role === 'student' ? withTeacherPrefix(me.teacher_code, parsed.data.username) : parsed.data.username;
  if (role === 'student' && parsed.data.username.length > maxLocalLength(me.teacher_code)) {
    const msg = `Tên đăng nhập tối đa ${maxLocalLength(me.teacher_code)} ký tự.`;
    return { ok: false, error: msg, fieldErrors: { username: msg } };
  }
  if (await usernameTaken(username)) {
    const msg = `Tên đăng nhập "${username}" đã có người dùng.`;
    return { ok: false, error: msg, fieldErrors: { username: msg } };
  }
  if (teacherCode) {
    const { data: dupCode } = await supabaseAdmin().from('profiles').select('id').eq('teacher_code', teacherCode).maybeSingle();
    if (dupCode) return { ok: false, error: 'Mã giáo viên này đã được dùng.', fieldErrors: { teacher_code: 'Mã này đã được dùng.' } };
  }
  const generated = !parsed.data.password;
  const password = parsed.data.password || tempPassword();
  const admin = supabaseAdmin();
  const { data, error } = await admin.auth.admin.createUser({
    email: usernameToEmail(username), password, email_confirm: true,
    user_metadata: {
      username, full_name,
      class_id: role === 'student' ? class_id ?? '' : '',
      owner_id: role === 'student' ? me.id : '',
      teacher_code: teacherCode,
    },
  });
  if (error || !data.user) return { ok: false, error: 'Chưa tạo được tài khoản.' };
  // Trigger luôn tạo vai trò học sinh; nâng quyền / bắt đổi mật khẩu ở đây.
  await admin.from('profiles').update({ role, must_change_password: generated }).eq('id', data.user.id);
  return { ok: true, id: data.user.id, message: `Đã tạo tài khoản ${username}.`, username, password: generated ? password : undefined };
}

// ---------------------------------------------------------------- sửa

const UpdateSchema = z.object({ full_name: FullName, username: Username, role: Role, class_id: ClassId });

export async function updateAccount(me: Manager, id: string, input: AccountInput): Promise<Res> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Tài khoản không hợp lệ.' };
  const parsed = UpdateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message, fieldErrors: zodFieldErrors(parsed.error) };
  const { full_name, username: parsedUsername, role, class_id } = parsed.data;
  if (id === me.id && role !== 'teacher') return { ok: false, error: 'Bạn không thể tự bỏ quyền giáo viên của mình.', fieldErrors: { role: 'Không thể tự bỏ quyền giáo viên.' } };

  const admin = supabaseAdmin();
  const cur = await loadTarget(me, id);
  if (!cur) return { ok: false, error: 'Không tìm thấy tài khoản.' };
  // Chỉ quản trị viên được đổi vai trò; giáo viên chỉ sửa học sinh của mình.
  const nextRole = cur.role === 'admin' ? 'admin' : me.role === 'admin' ? role : 'student';
  const username = nextRole === 'student' ? withTeacherPrefix(await teacherCodeOf(cur.owner_id), parsedUsername) : parsedUsername;
  if (username !== cur.username) {
    if (await usernameTaken(username, id)) {
      const msg = `Tên đăng nhập "${username}" đã có người dùng.`;
      return { ok: false, error: msg, fieldErrors: { username: msg } };
    }
    const { error } = await admin.auth.admin.updateUserById(id, { email: usernameToEmail(username), email_confirm: true, user_metadata: { username } });
    if (error) return { ok: false, error: 'Chưa đổi được tên đăng nhập.' };
  }
  const { error } = await admin.from('profiles')
    .update({ full_name, username, role: nextRole, class_id: nextRole === 'student' ? class_id : null }).eq('id', id);
  if (error) {
    // Hoàn lại email đăng nhập nếu bước sau lỗi, để tài khoản không bị lệch.
    if (username !== cur.username) await admin.auth.admin.updateUserById(id, { email: usernameToEmail(cur.username), user_metadata: { username: cur.username } });
    const dup = error.code === '23505';
    const msg = dup ? `Tên đăng nhập "${username}" đã có người dùng.` : 'Chưa lưu được.';
    return { ok: false, error: msg, ...(dup ? { fieldErrors: { username: msg } } : {}) };
  }
  return { ok: true, message: 'Đã lưu.' };
}

// ---------------------------------------------------------------- mật khẩu, khoá

/** Đặt mật khẩu: `password` rỗng → tạo mật khẩu tạm và bắt đổi ở lần đăng nhập tới. */
export async function setPassword(db: SupabaseClient, me: Manager, id: string, password: string, mustChange: boolean): Promise<Res> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Tài khoản không hợp lệ.' };
  const generated = !password;
  if (!generated) {
    const p = Password.safeParse(password);
    if (!p.success) {
      const msg = p.error.issues[0].message;
      return { ok: false, error: msg, fieldErrors: { password: msg } };
    }
  }
  const target = await loadTarget(me, id);
  if (!target) return { ok: false, error: 'Không tìm thấy tài khoản.' };
  const pw = password || tempPassword();
  const admin = supabaseAdmin();
  const { error } = await admin.auth.admin.updateUserById(id, { password: pw });
  if (error) return { ok: false, error: 'Chưa đặt được mật khẩu.' };
  await admin.from('profiles').update({ must_change_password: generated || mustChange }).eq('id', id);
  if (id !== me.id) await db.rpc('revoke_sessions', { p_user: id }); // đăng xuất mọi máy
  return { ok: true, message: 'Đã đặt mật khẩu mới và đăng xuất tài khoản khỏi mọi máy.', password: generated ? pw : undefined, username: target.username };
}

export async function setLocked(db: SupabaseClient, me: Manager, id: string, locked: boolean): Promise<Res> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Tài khoản không hợp lệ.' };
  if (id === me.id) return { ok: false, error: 'Bạn không thể tự khoá tài khoản của mình.' };
  const admin = supabaseAdmin();
  const target = await loadTarget(me, id);
  if (!target) return { ok: false, error: 'Không tìm thấy tài khoản.' };
  if (target.role === 'admin' && me.role !== 'admin') return { ok: false, error: 'Không thể khoá tài khoản quản trị.' };
  const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: locked ? '876000h' : 'none' });
  if (error) return { ok: false, error: 'Chưa cập nhật được.' };
  await admin.from('profiles').update({ is_locked: locked }).eq('id', id);
  if (locked) await db.rpc('revoke_sessions', { p_user: id });
  return { ok: true, message: locked ? 'Đã khoá và đăng xuất mọi máy.' : 'Đã mở khoá.', username: target.username };
}

// ---------------------------------------------------------------- xoá

/** Xoá hẳn tài khoản cùng mọi bài làm của tài khoản đó. */
export async function deleteAccount(me: Manager, id: string): Promise<Res> {
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Tài khoản không hợp lệ.' };
  if (id === me.id) return { ok: false, error: 'Bạn không thể tự xoá tài khoản của mình.' };
  const target = await loadTarget(me, id);
  if (!target) return { ok: false, error: 'Không tìm thấy tài khoản.' };
  if (target.role === 'admin' && me.role !== 'admin') return { ok: false, error: 'Không thể xoá tài khoản quản trị.' };
  const { error } = await supabaseAdmin().auth.admin.deleteUser(id);
  if (error) return { ok: false, error: 'Chưa xoá được tài khoản.' };
  return { ok: true };
}

/** Xoá một bài làm (học sinh được làm lại nếu bài giao còn mở). Trả thông tin bài vừa xoá, null nếu không có. */
export async function deleteAttempt(db: SupabaseClient, id: string): Promise<{ student_id: string | null; guest_name: string | null; assignment_id: string } | 'failed' | null> {
  const { data: t } = await db.from('attempts').select('student_id, guest_name, assignment_id').eq('id', id).maybeSingle();
  if (!t) return null;
  const { error } = await db.from('attempts').delete().eq('id', id);
  return error ? 'failed' : t;
}
