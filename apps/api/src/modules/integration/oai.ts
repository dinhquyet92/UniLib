import type { DublinCore } from './dublin-core.js';

/** Phần thuần chữ của OAI-PMH 2.0: đọc tham số, dựng XML. Chuẩn: openarchives.org/OAI/openarchivesprotocol.html */
export type OaiErrorCode =
  | 'badVerb' | 'badArgument' | 'badResumptionToken' | 'cannotDisseminateFormat' | 'idDoesNotExist' | 'noRecordsMatch';

export class OaiError extends Error {
  constructor(readonly code: OaiErrorCode, message: string) {
    super(message);
  }
}

type Verb = 'Identify' | 'ListMetadataFormats' | 'ListSets' | 'ListIdentifiers' | 'ListRecords' | 'GetRecord';
const ARGUMENTS: Record<Verb, { required: string[]; optional: string[] }> = {
  Identify: { required: [], optional: [] },
  ListMetadataFormats: { required: [], optional: ['identifier'] },
  ListSets: { required: [], optional: [] },
  ListIdentifiers: { required: ['metadataPrefix'], optional: ['from', 'until', 'set'] },
  ListRecords: { required: ['metadataPrefix'], optional: ['from', 'until', 'set'] },
  GetRecord: { required: ['identifier', 'metadataPrefix'], optional: [] },
};
const PAGED: readonly Verb[] = ['ListSets', 'ListIdentifiers', 'ListRecords'];

export interface OaiRequest {
  readonly verb: Verb;
  readonly args: Readonly<Record<string, string>>;
}

export function readRequest(raw: Record<string, unknown>): OaiRequest {
  const { verb, ...rest } = raw;
  if (typeof verb !== 'string' || !Object.hasOwn(ARGUMENTS, verb)) throw new OaiError('badVerb', 'Động từ thiếu, lặp lại hoặc không có trong OAI-PMH 2.0');
  const args: Record<string, string> = {};
  for (const [name, value] of Object.entries(rest)) {
    if (typeof value !== 'string') throw new OaiError('badArgument', 'Có tham số bị lặp lại');
    args[name] = value;
  }
  const { required, optional } = ARGUMENTS[verb as Verb];
  if (args.resumptionToken !== undefined && PAGED.includes(verb as Verb)) {
    if (Object.keys(args).length > 1) throw new OaiError('badArgument', 'resumptionToken phải đứng một mình');
    return { verb: verb as Verb, args };
  }
  const missing = required.filter((name) => !args[name]);
  if (missing.length) throw new OaiError('badArgument', `Thiếu tham số: ${missing.join(', ')}`);
  if (Object.keys(args).some((name) => ![...required, ...optional].includes(name))) throw new OaiError('badArgument', 'Có tham số không dùng cho động từ này');
  return { verb: verb as Verb, args };
}

export interface Listing {
  /** Từ thời điểm này (gồm) tới thời điểm kia (không gồm). */
  readonly from: string | null;
  readonly until: string | null;
  readonly set: string | null;
  readonly after: { readonly at: string; readonly id: string } | null;
  /** Số bản ghi đã trả ở các trang trước. */
  readonly cursor: number;
  /** Định dạng của cả danh sách: trang sau phải cùng định dạng với trang đầu. Thiếu là oai_dc. */
  readonly prefix?: string;
}

export const DC_PREFIX = 'oai_dc';

const DAY = /^\d{4}-\d\d-\d\d$/;
const SECOND = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const MICRO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isoSecond = (time: Date) => `${time.toISOString().slice(0, 19)}Z`;

/** Ngày 30/02 không có thật; Date tự đổi thành 01/03 nên phải so lại. */
const real = (text: string) => {
  const time = new Date(text);
  return !Number.isNaN(time.getTime()) && time.getUTCFullYear() > 0 && time.toISOString().startsWith(text.slice(0, 19));
};

function moment(text: string | undefined, end: boolean): string | null {
  if (text === undefined) return null;
  if (!(DAY.test(text) || SECOND.test(text)) || !real(text)) throw new OaiError('badArgument', 'from và until phải có dạng YYYY-MM-DD hoặc YYYY-MM-DDThh:mm:ssZ');
  // until tính cả ngày hay cả giây đó, mà updated_at lẻ tới micro giây.
  return new Date(new Date(text).getTime() + (end ? (DAY.test(text) ? 86_400_000 : 1_000) : 0)).toISOString();
}

export function newListing({ from, until, set, metadataPrefix }: Readonly<Record<string, string>>): Listing {
  if (from && until && from.length !== until.length) throw new OaiError('badArgument', 'from và until phải cùng dạng');
  const listing = { from: moment(from, false), until: moment(until, true), set: set ?? null, after: null, cursor: 0, prefix: metadataPrefix ?? DC_PREFIX };
  if (listing.from && listing.until && listing.from >= listing.until) throw new OaiError('badArgument', 'from phải trước until');
  return listing;
}

/**
 * Vị trí cuối cùng nằm ngay trong token: máy chủ không nhớ gì, nên token không bao giờ hết hạn. Định dạng oai_dc không có
 * phần tử thứ bảy, nên token của oai_dc vẫn y như trước và token cũ vẫn đọc được (mặc định oai_dc).
 */
export const tokenOf = ({ from, until, set, after, cursor, prefix }: Listing) =>
  Buffer.from(JSON.stringify([from, until, set, after?.at, after?.id, cursor, ...(prefix === undefined || prefix === DC_PREFIX ? [] : [prefix])])).toString('base64url');

export function readToken(token: string): Listing {
  const time = (value: unknown) => value === null || (typeof value === 'string' && real(value) && value.length === 24);
  try {
    const [from, until, set, at, id, cursor, ...more] = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    const prefix = more.length === 0 ? DC_PREFIX : more[0]; // token cũ không có phần tử này: oai_dc
    if (
      more.length <= 1 && typeof prefix === 'string' && /^[\w.-]{1,40}$/.test(prefix) && time(from) && time(until) && (set === null || typeof set === 'string') && typeof at === 'string' && MICRO.test(at)
      && real(at) && typeof id === 'string' && UUID.test(id) && Number.isSafeInteger(cursor) && cursor > 0
    ) return { from, until, set, after: { at, id }, cursor, ...(more.length === 0 ? {} : { prefix }) };
  } catch { /* không phải token của mình */ }
  throw new OaiError('badResumptionToken', 'resumptionToken không đúng');
}

export const DIGITAL = 'digital';
export const setOf = (collection: string) => `col_${collection}`;
/** null: set không có thật. */
export function readSet(set: string | null): { collection: string | null; digital: boolean } | null {
  if (set === null) return { collection: null, digital: false };
  if (set === DIGITAL) return { collection: null, digital: true };
  const id = set.slice(4);
  return set.startsWith('col_') && UUID.test(id) ? { collection: id, digital: false } : null;
}

/** Bỏ ký tự XML 1.0 không cho phép: một ký tự lạ trong một nhan đề đủ làm hỏng cả trang của bên thu thập. */
export const xml = (text: string) =>
  text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export const element = (name: string, content: string) => `<${name}>${content}</${name}>`;
export const field = (name: string, text: string) => element(name, xml(text));

export interface Header {
  readonly identifier: string;
  readonly at: string;
  readonly sets: readonly string[];
  readonly deleted: boolean;
}
export const headerXml = ({ identifier, at, sets, deleted }: Header) =>
  `<header${deleted ? ' status="deleted"' : ''}>${field('identifier', identifier)}${field('datestamp', `${at.slice(0, 19)}Z`)}${sets.map((set) => field('setSpec', set)).join('')}</header>`;

const URN: Record<string, string> = { 'dc.identifier.isbn': 'urn:isbn:', 'dc.identifier.issn': 'urn:issn:' };
const ELEMENT: Record<string, string> = { 'dc.contributor.author': 'creator' };

export function dcXml(list: readonly DublinCore[]): string {
  const rows = list.map(({ field: name, value }) => field(`dc:${ELEMENT[name] ?? name.split('.')[1]}`, `${URN[name] ?? ''}${value}`));
  return `<oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/oai_dc/ http://www.openarchives.org/OAI/2.0/oai_dc.xsd">${rows.join('')}</oai_dc:dc>`;
}

/** request null: động từ hoặc tham số sai, khi đó chuẩn cấm nhắc lại chúng. */
export function envelope(baseUrl: string, request: OaiRequest | null, body: string): string {
  const attributes = request ? Object.entries({ verb: request.verb, ...request.args }).map(([name, value]) => ` ${name}="${xml(value)}"`).join('') : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/ http://www.openarchives.org/OAI/2.0/OAI-PMH.xsd"><responseDate>${isoSecond(new Date())}</responseDate><request${attributes}>${xml(baseUrl)}</request>${body}</OAI-PMH>
`;
}
