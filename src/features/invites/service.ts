import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

// Mã mời giáo viên, dùng chung cho web và MCP. RLS chỉ cho quản trị viên đọc/ghi bảng này.

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ALPHABET[b % ALPHABET.length]).join('');

const InviteSchema = z.object({
  note: z.string().trim().max(120, 'Ghi chú tối đa 120 ký tự.'),
  max_uses: z.coerce.number().int().min(1, 'Số lượt từ 1 đến 100.').max(100, 'Số lượt từ 1 đến 100.'),
  days: z.coerce.number().int().min(0).max(365, 'Hạn tối đa 365 ngày.'),
});

export async function createInvite(db: SupabaseClient, createdBy: string, input: Record<keyof z.input<typeof InviteSchema>, unknown>): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const parsed = InviteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { note, max_uses, days } = parsed.data;
  const code = newCode();
  const { error } = await db.from('teacher_invites').insert({
    code,
    note: note || null,
    max_uses,
    expires_at: days ? new Date(Date.now() + days * 86400_000).toISOString() : null,
    created_by: createdBy,
  });
  return error ? { ok: false, error: 'Chưa tạo được mã mời. Hãy thử lại.' } : { ok: true, code };
}
