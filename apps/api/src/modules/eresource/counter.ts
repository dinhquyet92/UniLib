/** Đọc báo cáo COUNTER 5.1 dạng JSON hoặc TSV (docs/dac-ta/eresource.md, mục 2). Hàm thuần, không chạm CSDL. */

export interface Count {
  readonly month: string; // yyyy-mm-01
  readonly metric: string;
  readonly count: number;
}
export interface Report {
  readonly report: string;
  readonly counts: readonly Count[];
}

export class CounterError extends Error {}
const fail = (message: string): never => {
  throw new CounterError(message);
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const METRIC = /^[A-Za-z_]{1,60}$/;

export function parseCounter(input: string): Report {
  const content = input.replace(/^\uFEFF/, '');
  const totals = new Map<string, number>();
  const add = (month: string, metric: string, value: unknown) => {
    if (!METRIC.test(metric)) fail(`Loại số đo lạ: ${metric.slice(0, 60)}`);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail(`Số đếm không hợp lệ ở ${metric}, ${month}`);
    const key = `${month}-01 ${metric}`;
    totals.set(key, (totals.get(key) ?? 0) + (value as number));
  };
  const report = content.trimStart().startsWith('{') ? json(content, add) : tsv(content, add);
  if (!/^[A-Z]{2}(_[A-Z0-9]+)?$/.test(report)) fail('Thiếu Report_ID hoặc Report_ID lạ');
  if (!totals.size) fail('Báo cáo không có số liệu nào');
  return { report, counts: [...totals].map(([key, count]) => ({ month: key.slice(0, 10), metric: key.slice(11), count })) };
}

const release = (value: unknown) => {
  if (String(value).trim() !== '5.1') fail('Chỉ nhận báo cáo COUNTER Release 5.1');
};

type Add = (month: string, metric: string, value: unknown) => void;
type Node = Record<string, unknown>;
const object = (value: unknown): value is Node => !!value && typeof value === 'object' && !Array.isArray(value);

function json(content: string, add: Add): string {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    fail('Tệp JSON bị hỏng');
  }
  if (!object(data) || !object(data.Report_Header) || !Array.isArray(data.Report_Items)) fail('Thiếu Report_Header hoặc Report_Items');
  const { Report_Header: header, Report_Items: items } = data as { Report_Header: Node; Report_Items: unknown[] };
  release(header.Release);
  // Khối Performance nằm trong Attribute_Performance, ở mục gốc hoặc lồng trong Items (báo cáo IR).
  const walk = (node: unknown, depth: number): void => {
    if (depth > 8) fail('Báo cáo lồng quá sâu');
    if (Array.isArray(node)) return node.forEach((child) => walk(child, depth + 1));
    if (!object(node)) return;
    if (node.Access_Method === 'TDM') return;
    if (object(node.Performance)) {
      for (const [metric, months] of Object.entries(node.Performance)) {
        if (!object(months)) fail(`Performance của ${metric.slice(0, 60)} không đúng dạng`);
        for (const [month, value] of Object.entries(months as Node)) {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(`Tháng không đúng dạng yyyy-mm: ${month.slice(0, 20)}`);
          add(month, metric, value);
        }
      }
    }
    for (const [name, child] of Object.entries(node)) if (name !== 'Performance') walk(child, depth + 1);
  };
  walk(items, 0);
  return String(header.Report_ID ?? '');
}

function tsv(content: string, add: Add): string {
  const rows = content.split(/\r?\n/).map((line) => line.split('\t').map((cell) => cell.replace(/^"(.*)"$/, '$1').trim()));
  const columns = rows.findIndex((row) => row.includes('Metric_Type'));
  if (columns < 0) fail('Không thấy dòng tên cột có Metric_Type: hãy chọn tệp TSV hoặc JSON của COUNTER 5.1');
  const header = new Map(rows.slice(0, columns).map((row) => [row[0], row[1] ?? '']));
  release(header.get('Release'));
  const names = rows[columns]!;
  const metricAt = names.indexOf('Metric_Type');
  const accessAt = names.indexOf('Access_Method');
  const months = names.flatMap((name, at) => {
    const match = /^([A-Z][a-z]{2})-(\d{4})$/.exec(name);
    const month = match ? MONTHS.indexOf(match[1]!) + 1 : 0;
    return month ? [{ at, month: `${match![2]}-${String(month).padStart(2, '0')}` }] : [];
  });
  if (!months.length) fail('Không thấy cột tháng dạng Jan-2025');
  for (const row of rows.slice(columns + 1)) {
    if (!row.some(Boolean) || (accessAt >= 0 && row[accessAt] === 'TDM')) continue;
    for (const { at, month } of months) {
      const cell = row[at] ?? '';
      if (cell === '') continue;
      add(month, row[metricAt] ?? '', /^\d+$/.test(cell) ? Number(cell) : cell);
    }
  }
  return header.get('Report_ID') ?? '';
}
