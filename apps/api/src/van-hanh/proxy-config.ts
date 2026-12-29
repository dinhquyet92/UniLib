import type { DomainRow } from '../tenancy/platform-directory.js';

interface Site { readonly slug: string; readonly domains: readonly DomainRow[] }

const HEAD = `# Sinh bởi \`unilib-admin proxy-config\` từ danh bạ trường (tenancy.domain). Đừng sửa tay: chạy lại lệnh khi thêm trường.
# Caddy không tin X-Forwarded-* từ ngoài và tự đặt lại. Giữ nguyên Host: API suy ra trường từ Host (docs/08 mục 8.2).
# Không đặt rate limit ở đây cho IP của LMS.
(chung) {
\theader {
\t\tStrict-Transport-Security "max-age=31536000"
\t\t-Server
\t}
}
`;

/** Caddyfile cho các trường đang hoạt động: mỗi tên miền đã xác minh một khối, chia đường kho theo docs/08 mục 8.2. */
export function renderCaddyfile(sites: readonly Site[]): string {
  const out = [HEAD];
  for (const { slug, domains } of sites) {
    for (const { domain, app, verified } of domains) {
      if (!verified) continue;
      out.push(`# ${slug}: ${app}`, `${domain} {`, '\timport chung');
      if (app === 'web') out.push('\treverse_proxy web:3000');
      else if (app === 'admin') out.push('\treverse_proxy admin:3000');
      else if (app === 'media') out.push('\treverse_proxy media-gateway:3000');
      else {
        out.push(
          '\t@tep path_regexp tep ^/server/api/core/bitstreams/[0-9a-fA-F-]{36}/content$',
          '\thandle @tep {', '\t\treverse_proxy media-gateway:3000', '\t}',
          '\t@api {', '\t\tpath /server/* /.well-known/unilib /v1/sushi/r51 /v1/sushi/r51/*', '\t}',
          '\thandle @api {', '\t\treverse_proxy api:3000', '\t}',
          '\thandle {', '\t\trespond 404', '\t}',
        );
      }
      out.push('}', '');
    }
  }
  return `${out.join('\n')}\n`;
}
