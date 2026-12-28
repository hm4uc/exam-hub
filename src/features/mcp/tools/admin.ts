import 'server-only';
import { z } from 'zod';
import * as invites from '@/features/invites/service';
import { fail, read, type Kit } from '../kit';

// Công cụ chỉ có khi tài khoản kết nối là quản trị viên (RLS của các bảng này cũng chỉ mở cho admin).

export function adminTools({ db, actor, origin, tool }: Kit) {
  const link = (code: string) => `${origin}/dang-ky-giao-vien?ma=${code}`;

  tool('list_invites', { title: 'Danh sách mã mời', description: 'Các mã mời đăng ký giáo viên, mới nhất trước.', input: {} }, async () => {
    const rows = read(await db.from('teacher_invites').select('code, note, uses, max_uses, expires_at').order('created_at', { ascending: false }));
    return { invites: rows.map((i) => ({ ...i, link: link(i.code) })) };
  });

  tool('create_invite', {
    title: 'Tạo mã mời giáo viên', description: 'Tạo mã mời và trả link đăng ký để gửi cho giáo viên.',
    input: { note: z.string().max(120).default(''), max_uses: z.int().min(1).max(100).default(1), days: z.int().min(0).max(365).default(14).describe('Số ngày hiệu lực, 0 = không hết hạn.') }, write: true,
  }, async (input) => {
    const r = await invites.createInvite(db, actor.id, input);
    return r.ok ? { code: r.code, link: link(r.code), max_uses: input.max_uses } : fail(r.error);
  });

  tool('delete_invite', { title: 'Xoá mã mời', description: 'Xoá một mã mời; link đăng ký của mã đó hết dùng được.', input: { code: z.string().max(20) }, write: true, overwrites: true }, async ({ code }) => {
    const gone = read(await db.from('teacher_invites').delete().eq('code', code.trim().toLowerCase()).select('code'));
    return gone.length ? { code, deleted: true } : fail('Không tìm thấy mã mời.');
  });

  tool('read_logs', {
    title: 'Xem nhật ký hệ thống', description: 'Nhật ký sự cố và thao tác toàn hệ thống, mới nhất trước.',
    input: {
      hours: z.int().min(1).max(720).default(24), level: z.enum(['info', 'warn', 'error']).optional(),
      category: z.enum(['auth', 'exam', 'nav', 'error', 'network', 'admin']).optional(), limit: z.int().min(1).max(200).default(50),
    },
  }, async ({ hours, level, category, limit }) => {
    let q = db.from('trace_events').select('id, created_at, level, category, event, message, path, username, assignment_code, attempt_id, meta')
      .gte('created_at', new Date(Date.now() - hours * 3600_000).toISOString()).order('created_at', { ascending: false }).limit(limit);
    if (level) q = q.eq('level', level);
    if (category) q = q.eq('category', category);
    return { events: read(await q) };
  });

  tool('purge_logs', {
    title: 'Dọn nhật ký cũ', description: 'Xoá vĩnh viễn các dòng nhật ký cũ hơn số ngày đã cho.', input: { older_than_days: z.int().min(1).max(365) }, write: true, overwrites: true,
  }, async ({ older_than_days }) => ({ deleted: read(await db.rpc('purge_old_traces', { p_days: older_than_days })) }));
}
