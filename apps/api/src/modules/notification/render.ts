import type { Data, Lang, TemplateInfo, Wording } from './public/notify.js';

export interface Sender {
  /** Tên thư viện trong nhận diện của trường. */
  readonly library: string;
  /** Địa chỉ cổng bạn đọc, không có dấu / cuối. */
  readonly origin: string;
  readonly color: string;
}
export interface Letter {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const VAR = /\{\{([a-z_]+)\}\}/g;
/** Có ở mọi mẫu. */
export const COMMON_VARS = { thu_vien: 'Tên thư viện', lien_ket: 'Liên kết tới trang xem chi tiết' };
const FOOTER: Record<Lang, string> = {
  vi: 'Đổi cách nhận thông báo:',
  en: 'Change your notification settings:',
};

/** Các chỗ điền viết sai hoặc không có trong mẫu này. */
export function unknownVars(info: TemplateInfo, text: string): string[] {
  const known = { ...info.vars, ...COMMON_VARS };
  const odd = [...text.matchAll(VAR)].filter(([, name]) => !Object.hasOwn(known, name!)).map(([whole]) => whole);
  return /\{\{|\}\}/.test(text.replace(VAR, '')) ? [...odd, '{{'] : odd;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** HTML dựng từ bản chữ đã điền và đã thoát ký tự, nên không giá trị nào thành thẻ được. */
export function render(info: TemplateInfo, wording: Wording, items: readonly Data[], lang: Lang, { library, origin, color }: Sender): Letter {
  const link = `${origin}${info.path(items)}`;
  const vars: Record<string, string> = { ...info.fill(items, lang), thu_vien: library, lien_ket: link };
  const put = (text: string) => text.replace(VAR, (whole, name: string) => vars[name] ?? whole);
  const body = put(wording.body.replaceAll('\r\n', '\n')).trim();
  const settings = `${origin}/tai-khoan#thong-bao`;
  const linked = (text: string) => escape(text).replaceAll(escape(link), `<a href="${escape(link)}">${escape(link)}</a>`);
  const paragraphs = body.split(/\n{2,}/).map((part) => `<p>${linked(part).replaceAll('\n', '<br>')}</p>`).join('\n');
  return {
    subject: put(wording.subject).replace(/\s+/g, ' ').trim(),
    text: `${body}\n\n-- \n${library}\n${FOOTER[lang]} ${settings}\n`,
    html: `<!doctype html>
<html lang="${lang}"><meta charset="utf-8"><body style="margin:0;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#23181a">
<div style="max-width:600px;margin:0 auto;padding:16px">
<p style="border-bottom:3px solid ${color};padding-bottom:8px;font-weight:bold;color:${color}">${escape(library)}</p>
${paragraphs}
<p style="border-top:1px solid #ccc;padding-top:8px;font-size:13px;color:#555">${escape(FOOTER[lang])} <a href="${escape(settings)}">${escape(settings)}</a></p>
</div></body></html>
`,
  };
}
