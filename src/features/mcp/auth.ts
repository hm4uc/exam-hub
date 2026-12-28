import 'server-only';
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { Manager } from '@/features/accounts/service';
import { supabaseVerifier, supabaseWithToken } from '@/server/supabase/token';

/** Chủ tài khoản đã cấp quyền; AI hành động với đúng vai trò này. */
export type Actor = Manager;

// Thông báo này nằm trong header WWW-Authenticate nên chỉ dùng ASCII.
const invalid = (message: string) => new OAuthError(OAuthErrorCode.InvalidToken, message);

/**
 * Chỉ nhận token do OAuth server của Supabase cấp sau khi giáo viên bấm đồng ý (có claim client_id).
 * Token phiên web không có client_id nên bị từ chối: kết nối AI phải ngắt riêng được, tách khỏi phiên đăng nhập.
 */
export const tokenVerifier: OAuthTokenVerifier = {
  async verifyAccessToken(token): Promise<AuthInfo> {
    const auth = supabaseVerifier().auth;
    const { data, error } = await auth.getClaims(token).catch(() => ({ data: null, error: true }));
    const claims = data?.claims;
    if (error || !claims?.sub || !claims.exp) throw invalid('Token is invalid or expired.');
    if (typeof claims.client_id !== 'string') throw invalid('Only tokens granted through the AI consent screen are accepted.');

    // Chữ ký còn hạn chưa đủ: hỏi Auth để việc ngắt kết nối có hiệu lực ngay, không phải chờ token hết hạn.
    const [{ error: gone }, { data: p, error: dbError }] = await Promise.all([
      auth.getUser(token),
      supabaseWithToken(token).from('profiles').select('id, username, role, teacher_code, is_locked').eq('id', claims.sub).maybeSingle(),
    ]);
    if (gone) {
      if (gone.status && gone.status >= 400 && gone.status < 500 && gone.status !== 429) throw invalid('This connection was revoked.');
      throw new Error(`Không kiểm tra được token: ${gone.message}`);
    }
    if (dbError) throw new Error(`Không đọc được hồ sơ: ${dbError.message}`);
    const actor: Actor | null = p && !p.is_locked && p.role !== 'student' ? { id: p.id, username: p.username, role: p.role, teacher_code: p.teacher_code } : null;
    return { token, clientId: claims.client_id, scopes: [], expiresAt: claims.exp, extra: { actor } };
  },
};
