import 'server-only';

/** Địa chỉ công khai của trang theo header do proxy (Vercel) đặt; chạy tại máy thì theo Host. */
export function publicOrigin(h: Headers): string {
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto')?.split(',')[0] ?? (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}
export const MCP_PATH = '/api/mcp';
