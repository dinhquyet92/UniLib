import { firstDay, lastDay } from '../months.js';
import { type Cell, tsv } from '../table.js';
import { type Entry, type Performance, PLATFORM, type Report } from './build.js';
import { REPORTS } from './request.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const created = (report: Report) => report.created.toISOString().replace(/\.\d+Z$/, 'Z');
const NAME = { ir: 'Item', tr: 'Title', dr: 'Database', pr: 'Platform' } as const;

/** Theo mục 3.3.8 của COUNTER 5.1: JSON bỏ tháng và số đo bằng 0; định danh và trường tuỳ chọn thiếu thì bỏ. */
export function toJson(report: Report) {
  const { key, request, months } = report;
  const performance = ({ dataType, counts }: Performance) => ({
    Data_Type: dataType,
    Performance: Object.fromEntries([...counts].map(([metric, values]) => [
      metric, Object.fromEntries(values.flatMap((value, i) => (value ? [[months[i]!, value]] : []))),
    ])),
  });
  const entry = ({ name, publisher, ids, performance: rows }: Entry) => ({
    [NAME[key]]: name,
    ...(key !== 'pr' && {
      Item_ID: Object.fromEntries(Object.entries(ids)), Platform: PLATFORM, Publisher: publisher,
    }),
    Attribute_Performance: rows.map(performance),
  });
  const items = report.entries.map(entry);
  return {
    Report_Header: {
      Release: '5.1', Report_ID: REPORTS[key].id, Report_Name: REPORTS[key].name, Created: created(report), Created_By: PLATFORM,
      Institution_ID: { Proprietary: [`${PLATFORM}:${report.institution.id}`] }, Institution_Name: report.institution.name, Registry_Record: '',
      Report_Filters: {
        Begin_Date: firstDay(request.from), End_Date: lastDay(request.to),
        ...(request.metrics && { Metric_Type: request.metrics }), ...(request.dataTypes && { Data_Type: request.dataTypes }),
      },
      Report_Attributes: {},
      ...(report.exceptions.length > 0 && { Exceptions: report.exceptions }),
    },
    // IR gom mục theo tài liệu mẹ; UniLib không có tài liệu mẹ nên chỉ một nhóm.
    Report_Items: key === 'ir' ? (items.length ? [{ Items: items }] : []) : items,
  };
}

/** Cột bắt buộc của từng báo cáo, đúng thứ tự (bảng 4.b, 4.g, 4.k, 4.p); cột tuỳ chọn chỉ có khi được hỏi nên không có ở đây. */
const IDS = ['DOI', 'Proprietary_ID', 'ISBN', 'Print_ISSN', 'Online_ISSN', 'URI'];
const COLUMNS = {
  ir: ['Item', 'Publisher', 'Publisher_ID', 'Platform', ...IDS],
  tr: ['Title', 'Publisher', 'Publisher_ID', 'Platform', ...IDS],
  dr: ['Database', 'Publisher', 'Publisher_ID', 'Platform', 'Proprietary_ID'],
  pr: ['Platform'],
} as const;

export function toTsv(report: Report): string {
  const { key, request, months } = report;
  const filters = [request.metrics && `Metric_Type=${request.metrics.join('|')}`, request.dataTypes && `Data_Type=${request.dataTypes.join('|')}`];
  const head: Cell[][] = [
    ['Report_Name', REPORTS[key].name], ['Report_ID', REPORTS[key].id], ['Release', '5.1'], ['Institution_Name', report.institution.name],
    ['Institution_ID', `${PLATFORM}:${report.institution.id}`], ['Metric_Types', report.metrics.join('; ')],
    ['Report_Filters', filters.filter(Boolean).join('; ')], ['Report_Attributes', ''],
    ['Exceptions', report.exceptions.map(({ Code, Message, Data }) => `${Code}: ${Message}${Data ? ` (${Data})` : ''}`).join('; ')],
    ['Reporting_Period', `Begin_Date=${firstDay(request.from)}; End_Date=${lastDay(request.to)}`],
    ['Created', created(report)], ['Created_By', PLATFORM], ['Registry_Record', ''], [],
    [...COLUMNS[key], 'Data_Type', 'Metric_Type', 'Reporting_Period_Total', ...months.map((month) => `${MONTHS[Number(month.slice(5)) - 1]}-${month.slice(0, 4)}`)],
  ];
  const lead = ({ name, publisher, ids }: Entry): Cell[] => {
    if (key === 'pr') return [name];
    const start = [name, publisher, '', PLATFORM];
    if (key === 'dr') return [...start, ids.Proprietary ?? ''];
    return [...start, ids.DOI ?? '', ids.Proprietary ?? '', ids.ISBN ?? '', '', ids.Online_ISSN ?? '', ids.URI ?? ''];
  };
  // Số đo có tổng bằng 0 không có dòng; build.ts đã bỏ.
  const body = report.entries.flatMap((entry) => entry.performance.flatMap(({ dataType, counts }) => [...counts].map(([metric, values]): Cell[] => [
    ...lead(entry), dataType, metric, values.reduce((sum, value) => sum + value, 0), ...values,
  ])));
  return tsv([...head, ...body]);
}
