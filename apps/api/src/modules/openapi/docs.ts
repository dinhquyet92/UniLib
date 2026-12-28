/** Trang tài liệu tĩnh dựng từ spec: không script, không tải gì từ bên ngoài (mục 3.3). */
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function renderDocs(spec: Json): string {
  const rows: string[] = [];
  for (const [path, verbs] of Object.entries<Json>(spec.paths)) {
    for (const [verb, op] of Object.entries<Json>(verbs)) {
      const params = (op.parameters as Json[]).map((p) => `<li><code>${esc(p.name)}</code> (${esc(p.in)}${p.required ? ', bắt buộc' : ''}) ${esc(p.description)}</li>`).join('');
      const auth = (op.security as Json[]).length === 0 ? 'Không cần đăng nhập' : (op.security as Json[]).some((s) => Object.keys(s).length === 0) ? 'Đăng nhập thì thấy thêm' : `Cần token${(op.security as Json[])[0]?.bearer?.length ? `, scope ${esc((op.security as Json[])[0]?.bearer.join(' '))}` : ''}`;
      rows.push(`<section id="${esc(op.operationId)}"><h3><code>${esc(verb.toUpperCase())} ${esc(path)}</code>${op.deprecated ? ' <em>lỗi thời, ngừng ngày ' + esc(op['x-sunset']) + '</em>' : ''}</h3><p>${esc(op.summary)}. ${esc(op.description)}</p><p>${auth}</p>${params ? `<ul>${params}</ul>` : ''}</section>`);
    }
  }
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(spec.info.title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}code{background:#f2f2f2;padding:.1em .3em;border-radius:3px}section{border-top:1px solid #ddd;padding:.5rem 0}h3{font-size:1.05rem}</style></head>
<body><h1>${esc(spec.info.title)} ${esc(spec.info.version)}</h1><p>${esc(spec.info.description)}</p>
<p>Bản máy đọc được: <a href="/v1/openapi.json">/v1/openapi.json</a>. Lỗi theo RFC 9457 (<code>application/problem+json</code>); gửi kèm <code>traceId</code> khi báo lỗi.</p>${rows.join('')}</body></html>`;
}
