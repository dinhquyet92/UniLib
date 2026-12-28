import { COAR_ACCESS, type InstanceRights } from '../access/public/rights.js';
import type { PublicRecord } from '../catalog/public.js';
import { ACCESS_LABEL, languageOf, RESOURCE_TYPE } from './coar.js';
import { fullTitle, pageOf } from './dublin-core.js';
import { element, field, xml } from './oai.js';

export const OPENAIRE_PREFIX = 'oai_openaire';
export const OPENAIRE_SCHEMA = 'https://www.openaire.eu/schema/repo-lit/4.0/openaire.xsd';
export const OPENAIRE_NAMESPACE = 'http://namespace.openaire.eu/schema/oaire/';

const attribute = (name: string, value: string) => ` ${name}="${xml(value)}"`;

/**
 * Bản ghi OpenAIRE Guidelines for Literature Repositories 4.1 (docs/dac-ta/repo-chuan.md, mục 3.6). Địa chỉ tệp (oaire:file)
 * chỉ có khi trạng thái là "open", tức decide(ANONYMOUS, 'download') cho phép; tệp hạn chế không bao giờ có mặt.
 * `rights` trống (tài liệu vừa thay đổi giữa hai truy vấn) được coi là chỉ có thông tin mô tả.
 */
export function openaireXml(record: PublicRecord, web: string, server: string, rights: InstanceRights | undefined): string {
  const status = rights?.status ?? 'metadata_only';
  const embargo = status === 'embargoed' ? rights?.embargoUntil ?? null : null;
  const type = RESOURCE_TYPE[record.kind];
  const open = status === 'open' ? (rights?.files ?? []).filter((file) => file.status === 'open' && file.mediaType) : [];
  // Bắt buộc phải có Creator; sách không ghi tác giả thì dùng nhà xuất bản, rồi mới tới chữ "Không rõ".
  const creators = record.authors.length > 0 ? record.authors : [record.publisher ?? 'Không rõ tác giả'];
  const issued = record.publishedYear === null ? record.publicSince : String(record.publishedYear);

  const dates = [
    `<datacite:date dateType="Issued">${xml(issued)}</datacite:date>`,
    ...(embargo ? [`<datacite:date dateType="Accepted">${xml(record.publicSince)}</datacite:date>`, `<datacite:date dateType="Available">${xml(embargo)}</datacite:date>`] : []),
  ];
  const alternates = record.identifiers.map(({ scheme, value }) =>
    `<datacite:alternateIdentifier alternateIdentifierType="${scheme === 'doi' ? 'DOI' : scheme.toUpperCase()}">${xml(value)}</datacite:alternateIdentifier>`);
  const licence = rights?.licence;
  const abstracts = [record.abstract?.vi, record.abstract?.en].flatMap((text) => (text ? [field('dc:description', text)] : []));

  return [
    `<oaire:resource xmlns:oaire="${OPENAIRE_NAMESPACE}" xmlns:datacite="http://datacite.org/schema/kernel-4" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${OPENAIRE_NAMESPACE} ${OPENAIRE_SCHEMA}">`,
    element('datacite:titles', field('datacite:title', fullTitle(record))),
    element('datacite:creators', creators.map((name) => element('datacite:creator', field('datacite:creatorName', name))).join('')),
    `<datacite:identifier${attribute('identifierType', record.handle ? 'Handle' : 'URL')}>${xml(pageOf(web, record))}</datacite:identifier>`,
    alternates.length > 0 ? element('datacite:alternateIdentifiers', alternates.join('')) : '',
    element('datacite:dates', dates.join('')),
    `<datacite:rights${attribute('rightsURI', COAR_ACCESS[status])}>${ACCESS_LABEL[status]}</datacite:rights>`,
    record.subjects.length > 0 ? element('datacite:subjects', record.subjects.map((label) => field('datacite:subject', label)).join('')) : '',
    `<oaire:resourceType${attribute('resourceTypeGeneral', type.general)}${attribute('uri', type.uri)}>${type.label}</oaire:resourceType>`,
    licence?.rightsUri
      ? `<oaire:licenseCondition${attribute('uri', licence.rightsUri)}${embargo ? attribute('startDate', embargo) : ''}>${xml(licence.name)}</oaire:licenseCondition>` : '',
    field('dc:language', languageOf(record.language)),
    ...abstracts,
    record.publisher ? field('dc:publisher', record.publisher) : '',
    ...open.map((file) =>
      `<oaire:file${attribute('accessRightsURI', COAR_ACCESS.open)}${attribute('mimeType', file.mediaType!)}${attribute('objectType', 'fulltext')}>${xml(`${server}/api/core/bitstreams/${file.objectId}/content`)}</oaire:file>`),
    '</oaire:resource>',
  ].join('');
}
