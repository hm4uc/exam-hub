import { createMcpHandler, getOAuthProtectedResourceMetadataUrl, requireBearerAuth } from '@modelcontextprotocol/server';
import { tokenVerifier, type Actor } from '@/features/mcp/auth';
import { buildServer } from '@/features/mcp/server';
import { MCP_PATH, publicOrigin } from '@/server/origin';
import { rateLimit } from '@/server/rate-limit';

// Điểm kết nối cho AI ngoài (MCP qua Streamable HTTP, không giữ phiên nên hợp với serverless).
export const maxDuration = 60;

const refuse = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });

async function handle(request: Request): Promise<Response> {
  const origin = publicOrigin(request.headers);
  const gate = requireBearerAuth({ verifier: tokenVerifier, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(MCP_PATH, origin)) });
  const authInfo = await gate(request);
  if (authInfo instanceof Response) return authInfo;
  const actor = authInfo.extra?.actor as Actor | null;
  if (!actor) return refuse(403, 'Chỉ tài khoản giáo viên đang hoạt động mới kết nối AI được.');
  if (!(await rateLimit(`mcp:${actor.id}`, { windowSeconds: 60, limit: 120 }))) return refuse(429, 'Quá nhiều yêu cầu, hãy đợi một phút.', { 'Retry-After': '60' });
  return createMcpHandler((ctx) => buildServer(ctx.authInfo, origin)).fetch(request, { authInfo });
}

export { handle as GET, handle as POST, handle as DELETE };
