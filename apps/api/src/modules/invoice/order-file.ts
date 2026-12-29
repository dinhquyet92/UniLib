import type { Order, OrderLine } from '../acquisition/public/orders.js';
import { money } from './input.js';

interface Vendor {
  readonly code: string;
  readonly name: string;
  readonly address: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly taxCode: string | null;
}
type Full = Order & { readonly lines: readonly OrderLine[] };

/** Excel coi ô chữ bắt đầu bằng =, +, -, @ là công thức. */
const cell = (value: string | number | null): string => {
  const text = value === null ? '' : String(value);
  return `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};

/** UTF-8 có BOM để Excel mở đúng dấu. Nội dung không có giờ xuất, nên xuất lại đơn không đổi thì ra cùng một băm. */
export function orderCsv(order: Full, vendor: Vendor | null): string {
  const head = ['Số đơn', 'Ngày lập', 'Mã nhà cung cấp', 'Nhà cung cấp', 'STT', 'ISBN', 'Nhan đề', 'Tác giả', 'Nhà xuất bản', 'Năm', 'Số bản', 'Đơn giá dự kiến', 'Thành tiền'];
  const rows = order.lines.map((line, index) => [
    order.id, order.orderedOn, vendor?.code ?? null, vendor?.name ?? order.vendor, index + 1, line.isbn, line.title, line.authors.join('; '),
    line.publisher, line.publishedYear, line.quantity, line.unitPrice, line.quantity * line.unitPrice,
  ]);
  return `\ufeff${[head, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

const html = (value: string | number | null) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Trang in thay cho PDF. Không có script; CSP chặn mọi thứ ngoài kiểu chữ của chính trang. */
export function orderHtml(order: Full, vendor: Vendor | null, school: string): string {
  const total = order.lines.reduce((sum, { quantity, unitPrice }) => sum + quantity * unitPrice, 0);
  const [year, month, day] = order.orderedOn.split('-');
  const about: [string, string | null][] = [
    ['Số đơn', order.id], ['Ngày lập', `${day}/${month}/${year}`], ['Nhà cung cấp', vendor?.name ?? order.vendor], ['Mã số thuế', vendor?.taxCode ?? null],
    ['Địa chỉ', vendor?.address ?? null], ['Điện thoại', vendor?.phone ?? null], ['Email', vendor?.email ?? null], ['Ghi chú', order.note],
  ];
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width">
<title>Đơn đặt sách ${html(order.orderedOn)}</title>
<style>
body { max-width: 190mm; margin: 12mm auto; padding: 0 5mm; font: 12pt/1.45 serif; }
h1 { font-size: 18pt; text-align: center; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 4px 6px; border: 1px solid; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.so { text-align: right; white-space: nowrap; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
</style>
</head>
<body>
<p>${html(school)}</p>
<h1>Đơn đặt sách</h1>
${about.filter(([, value]) => value).map(([label, value]) => `<p><strong>${html(label)}:</strong> ${html(value)}</p>`).join('\n')}
<table>
<thead><tr><th scope="col">STT</th><th scope="col">ISBN</th><th scope="col">Nhan đề</th><th scope="col">Số bản</th><th scope="col">Đơn giá dự kiến</th><th scope="col">Thành tiền</th></tr></thead>
<tbody>
${order.lines.map((line, index) => `<tr><td>${index + 1}</td><td>${html(line.isbn)}</td><td>${html(line.title)}${[line.authors.join('; '), line.publisher, line.publishedYear].filter(Boolean).map((part) => `, ${html(part)}`).join('')}</td><td class="so">${line.quantity}</td><td class="so">${html(money(line.unitPrice))}</td><td class="so">${html(money(line.quantity * line.unitPrice))}</td></tr>`).join('\n')}
</tbody>
<tfoot><tr><th scope="row" colspan="5">Tổng cộng</th><td class="so">${html(money(total))}</td></tr></tfoot>
</table>
</body>
</html>
`;
}
