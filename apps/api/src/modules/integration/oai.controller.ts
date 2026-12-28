import { Body, Controller, Get, Header, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { AccessStatus, type InstanceRights } from '../access/public/rights.js';
import { type Harvested, type PublicRecord, PublicRecords } from '../catalog/public.js';
import { dublinCore } from './dublin-core.js';
import {
  DC_PREFIX, dcXml, DIGITAL, element, envelope, field, headerXml, isoSecond, type Listing, newListing, OaiError, type OaiRequest, readRequest, readSet,
  readToken, setOf, tokenOf, xml,
} from './oai.js';
import { OPENAIRE_NAMESPACE, OPENAIRE_PREFIX, OPENAIRE_SCHEMA, openaireXml } from './oai-openaire.js';
import { type Site, SiteReader } from './site.js';

const PAGE = 1_000;
const MAX_BYTES = 10 * 1024 * 1024;
/** oai_dc luôn đứng đầu: LMS chỉ biết định dạng này (docs/dac-ta/repo-chuan.md, mục 6). */
const FORMATS = [
  { prefix: DC_PREFIX, schema: 'http://www.openarchives.org/OAI/2.0/oai_dc.xsd', namespace: 'http://www.openarchives.org/OAI/2.0/oai_dc/' },
  { prefix: OPENAIRE_PREFIX, schema: OPENAIRE_SCHEMA, namespace: OPENAIRE_NAMESPACE },
] as const;

/** OAI-PMH 2.0 cho thư viện khác và các bên thu thập (docs/08-tuong-thich-dspace.md, mục 8.6). */
@Controller('server/oai/request')
@Access('public')
export class OaiController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SiteReader) private readonly sites: SiteReader,
    @Inject(PublicRecords) private readonly records: PublicRecords,
    @Inject(AccessStatus) private readonly status: AccessStatus,
  ) {}

  @Get()
  @Header('content-type', 'text/xml; charset=utf-8')
  @Header('cache-control', 'no-store')
  get(@Query() query: Record<string, unknown>) {
    return this.answer(query);
  }

  @Post()
  @HttpCode(200)
  @Header('content-type', 'text/xml; charset=utf-8')
  @Header('cache-control', 'no-store')
  post(@Body() body: Record<string, unknown> | undefined) {
    return this.answer(body ?? {});
  }

  private async answer(raw: Record<string, unknown>): Promise<string> {
    const site = await this.sites.require();
    const base = `${site.server}/oai/request`;
    let request: OaiRequest | null = null;
    try {
      request = readRequest(raw);
      const body = await this.run(request, site, base);
      return envelope(base, request, element(request.verb, body));
    } catch (error) {
      if (!(error instanceof OaiError)) throw error;
      const quoted = error.code === 'badVerb' || error.code === 'badArgument' ? null : request;
      return envelope(base, quoted, `<error code="${error.code}">${xml(error.message)}</error>`);
    }
  }

  private async run({ verb, args }: OaiRequest, site: Site, base: string): Promise<string> {
    switch (verb) {
      case 'Identify':
        return [
          field('repositoryName', site.name), field('baseURL', base), field('protocolVersion', '2.0'), field('adminEmail', site.email),
          field('earliestDatestamp', isoSecond((await this.records.earliest()) ?? new Date())),
          field('deletedRecord', 'persistent'), field('granularity', 'YYYY-MM-DDThh:mm:ssZ'),
        ].join('');
      case 'ListMetadataFormats':
        if (args.identifier !== undefined) await this.one(args.identifier, site);
        return FORMATS.map(({ prefix, schema, namespace }) =>
          element('metadataFormat', field('metadataPrefix', prefix) + field('schema', schema) + field('metadataNamespace', namespace))).join('');
      case 'ListSets': {
        if (args.resumptionToken !== undefined) throw new OaiError('badResumptionToken', 'Danh sách set chỉ có một trang');
        const sets = (await this.records.collections()).map(({ id, name }) => ({ spec: setOf(id), name: name.vi ?? Object.values(name)[0] ?? id }));
        return [{ spec: DIGITAL, name: 'Tài liệu có bản số' }, ...sets]
          .map(({ spec, name }) => element('set', field('setSpec', spec) + field('setName', name))).join('');
      }
      case 'GetRecord': {
        const prefix = format(args.metadataPrefix);
        const found = await this.one(args.identifier as string, site);
        const [record] = await this.records.of([found.id]);
        return recordXml(found, record, site, prefix, (await this.status.of([found.id])).get(found.id));
      }
      case 'ListIdentifiers':
      case 'ListRecords': {
        if (args.resumptionToken === undefined) format(args.metadataPrefix);
        const listing = args.resumptionToken === undefined ? newListing(args) : readToken(args.resumptionToken);
        if (!FORMATS.some(({ prefix }) => prefix === (listing.prefix ?? DC_PREFIX))) throw new OaiError('badResumptionToken', 'resumptionToken không đúng');
        return this.page(listing, verb === 'ListRecords', site);
      }
    }
  }

  private page(listing: Listing, full: boolean, site: Site): Promise<string> {
    return this.db.transaction(async () => {
      const scope = readSet(listing.set);
      const found = scope ? await this.records.harvest({ ...scope, from: listing.from, until: listing.until, after: listing.after, limit: PAGE + 1 }) : [];
      if (found.length === 0) {
        // Trang trước còn hứa có tiếp, mà phần đó vừa bị sửa nên đã chuyển xuống cuối hoặc ra khỏi khoảng thời gian.
        if (listing.cursor > 0) return `<resumptionToken cursor="${listing.cursor}"/>`;
        throw new OaiError('noRecordsMatch', 'Không có bản ghi nào khớp');
      }
      const wanted = found.slice(0, PAGE).map(({ id }) => id);
      const details = new Map((full ? await this.records.of(wanted) : []).map((record) => [record.id, record]));
      const rights = full ? await this.status.of([...details.keys()]) : new Map<string, InstanceRights>();
      const parts: string[] = [];
      let bytes = 0;
      for (const entry of found.slice(0, PAGE)) {
        const part = full ? recordXml(entry, details.get(entry.id), site, listing.prefix ?? DC_PREFIX, rights.get(entry.id)) : headerXml(header(entry, site));
        bytes += Buffer.byteLength(part);
        if (parts.length > 0 && bytes > MAX_BYTES) break;
        parts.push(part);
      }
      const last = found[parts.length - 1] as Harvested;
      const more = parts.length < found.length;
      if (more || listing.cursor > 0) {
        const next = more ? tokenOf({ ...listing, after: { at: last.at, id: last.id }, cursor: listing.cursor + parts.length }) : '';
        parts.push(`<resumptionToken cursor="${listing.cursor}">${next}</resumptionToken>`);
      }
      return parts.join('');
    });
  }

  private async one(identifier: string, site: Site): Promise<Harvested> {
    const start = `oai:${new URL(site.web).hostname}:`;
    const found = identifier.startsWith(start) ? await this.records.harvested(identifier.slice(start.length)) : null;
    if (!found) throw new OaiError('idDoesNotExist', 'Không có định danh này');
    return found;
  }
}

function format(prefix: string | undefined): string {
  if (!FORMATS.some((one) => one.prefix === prefix)) throw new OaiError('cannotDisseminateFormat', `Chỉ có định dạng ${FORMATS.map((one) => one.prefix).join(', ')}`);
  return prefix as string;
}

const header = ({ handle, at, live, collections, digital }: Harvested, site: Site, deleted = !live) => ({
  identifier: `oai:${new URL(site.web).hostname}:${handle}`, at, deleted,
  sets: [...(digital ? [DIGITAL] : []), ...collections.map(setOf)],
});

/** record trống khi tài liệu vừa bị gỡ giữa hai câu truy vấn: báo là đã gỡ. */
function recordXml(entry: Harvested, record: PublicRecord | undefined, site: Site, prefix: string, rights?: InstanceRights): string {
  const deleted = !entry.live || !record;
  if (deleted) return element('record', headerXml(header(entry, site, true)));
  const metadata = prefix === OPENAIRE_PREFIX ? openaireXml(record, site.web, site.server, rights) : dcXml(dublinCore(record, site.web, rights));
  return element('record', headerXml(header(entry, site)) + element('metadata', metadata));
}
