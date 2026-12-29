import { createHash, randomBytes } from 'node:crypto';
import { NotImplementedException, ServiceUnavailableException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { UsageSink } from '../analytics/public/usage.js';
import type { Features } from '../events/public/features.js';
import type { Addresses } from '../../tenancy/addresses.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { type DigitalObject, isOnsite, loadMember, loadObjects } from './access-facts.js';
import { type Action, ANONYMOUS, type Decision, decide, type Subject } from './decide.js';
import { FEATURE as OFFLINE, type OfflineSettings, type ReaderDevices } from './devices.js';
import { today } from './online-access.js';

const TICKET_MINUTES = 5;
/** Mỗi lần gia hạn vé kéo dài lượt mượn tới đây; đóng máy đột ngột thì sau chừng này là nhả chỗ. */
const LOAN_MINUTES = 15;
const SESSION_HOURS = 12;
const SLOW_MS = 1_500;
/** Hai khe 10 phút của read_usage: khe hiện tại và khe liền trước. */
const BURST_SLOTS = 2;

export interface Reader {
  readonly principal: Principal | null;
  readonly ip: string | null;
}

export interface ReadingOption {
  readonly id: string;
  readonly label: string;
  readonly allow: boolean;
  readonly reason: Decision['reason'];
  /** Ngày bắt đầu đọc được, khi lý do là embargo hoặc giấy phép chưa bắt đầu. */
  readonly availableFrom: string | null;
  readonly download: boolean;
  readonly watermark: boolean;
  /** Chỉ có ở tài liệu giới hạn số người đọc cùng lúc. */
  readonly copies: { readonly limit: number; readonly inUse: number } | null;
}

export interface Ticket {
  readonly ticket: string;
  readonly expiresInSeconds: number;
}

export type OpenResult = ReadingOption & (
  | {
      readonly allow: true;
      readonly session: Ticket & {
        readonly mediaUrl: string;
        readonly watermarkCode: string | null;
        /** Trường và tài liệu cùng cho lưu đệm mã hoá trên máy (docs/dac-ta/doc-offline.md). Chỉ khi mode là 'pages'. */
        readonly offline?: boolean;
        /** Tệp ảnh trang; khoá đệm tính theo tệp này. */
        readonly fileId?: string;
      } & (
        | { readonly mode: 'pdf' }
        /** Tài liệu được bảo vệ: chỉ phát ảnh trang đã đóng dấu, không có PDF nào trên đường truyền. */
        | {
            readonly mode: 'pages';
            readonly pages: number;
            readonly sizes: ReadonlyArray<readonly [number, number]>;
            readonly outline: readonly OutlineItem[];
          }
      );
    }
  | { readonly allow: false }
);

export interface OutlineItem {
  readonly title: string;
  readonly page: number;
  readonly children: readonly OutlineItem[];
}

/** Câu trả lời cho media-gateway khi xin một trang ảnh. KEK không ở API: chỉ có DEK đã bọc. */
export interface PageGrant {
  readonly ok: true;
  readonly protected: true;
  readonly slug: string;
  readonly tenantId: string;
  readonly personId: string | null;
  readonly fileId: string;
  /** Khoá khối trang trong kho: `<storage_key của tệp page_images>/<trang>`. */
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly kekVersion: number;
  readonly nonce: string;
  readonly wrapped: string;
  /** Chữ đóng vào ảnh: mã bạn đọc, giờ UTC, mã vé rút gọn. */
  readonly watermark: string;
  readonly delayMs: number;
}

/** Câu trả lời cho media-gateway. */
export type Grant =
  | {
      readonly ok: true;
      readonly slug: string;
      readonly key: string;
      readonly size: number;
      readonly mediaType: string;
      readonly pages: number | null;
      readonly fileName: string;
      readonly delayMs: number;
    }
  | { readonly ok: false; readonly status: 401 | 403 | 404 | 429 | 503; readonly reason: string; readonly retryAfter?: number };

/** Mở khoá đệm: gateway đã kiểm thử thách, API kiểm chữ ký của thiết bị và quyền đọc. */
export type CacheGrant =
  | {
      readonly ok: true;
      readonly cache: true;
      readonly tenantId: string;
      readonly personId: string;
      readonly fileId: string;
      readonly deviceId: string;
      readonly nextSeq: number;
      readonly maxMb: number;
    }
  | { readonly ok: false; readonly status: 401 | 403 | 404 | 409 | 503; readonly reason: string; readonly retryAfter?: number };

export interface CacheUnlock {
  readonly deviceId: string;
  readonly nonce: string;
  readonly seq: number;
  /** Chữ ký base64 của thiết bị trên `unlock|<nonce>|<seq>`. */
  readonly sig: string;
}

export interface GrantRequest {
  readonly ticket: string;
  /** Mã trong cookie của trình duyệt trên tên miền phát tệp. */
  readonly device: string;
  readonly purpose: 'open' | 'content' | 'download' | 'page' | 'cache_unlock';
  /** Số byte sắp phát. */
  readonly bytes: number;
  /** Số trang (từ 1), chỉ khi purpose là 'page'. */
  readonly page?: number;
  /** Chỉ khi purpose là 'cache_unlock'. */
  readonly unlock?: CacheUnlock;
}

interface SessionRow {
  readonly id: string;
  readonly objectId: string;
  readonly personId: string | null;
  readonly onsite: boolean;
  readonly deviceHash: Buffer | null;
  readonly alive: boolean;
  readonly key: string;
  readonly size: string;
  readonly mediaType: string;
  readonly pages: number | null;
  readonly version: number;
}

const hash = (value: string) => createHash('sha256').update(value).digest();

/** Phiên đọc và vé đọc. Quyền được hỏi lại ở mọi bước, kể cả từng dải byte. */
export class ReadSessions {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly addresses: Addresses,
    private readonly settings: { readonly pagesPerHour: number; readonly readBurstPages: number; readonly offline: OfflineSettings },
    private readonly features: Features,
    private readonly devices: ReaderDevices,
    private readonly sink: UsageSink,
  ) {}

  /** Các bản đọc online của một tài liệu, kèm trạng thái đúng cho người đang xem. */
  list(instanceId: string, reader: Reader): Promise<ReadingOption[]> {
    return this.db.transaction(async (tx) => {
      const objects = (await loadObjects(tx, { instanceId }, person(reader))).filter(({ published }) => published);
      if (objects.length === 0) return [];
      const [subject, onsite] = [await this.subject(tx, reader), await isOnsite(tx, reader.ip)];
      return objects
        .map((object) => this.describe(object, subject, onsite))
        .filter(({ reason }) => reason !== 'closed'); // bản chưa mở cho bạn đọc thì không nhắc tới
    });
  }

  /** null: không có, hoặc chưa từng công bố. */
  object(objectId: string, reader: Reader) {
    return this.db.transaction(async (tx) => {
      const [object] = await loadObjects(tx, { objectId }, person(reader));
      if (!object || (object.visibility === 'staff' && !object.reviewing)) return null;
      const option = this.describe(object, await this.subject(tx, reader), await isOnsite(tx, reader.ip));
      // Ai cũng tải được thì cho luôn địa chỉ tệp, để liên kết từ LMS mở thẳng (docs/08 mục 8.5).
      const repo = this.decide(object, ANONYMOUS, 'download', false).allow ? await this.addresses.of('repo') : null;
      return {
        ...option, instanceId: object.instanceId, title: object.published || object.reviewing ? object.title : null,
        reviewing: object.reviewing,
        openUrl: repo && contentUrl(repo, object.id),
      };
    });
  }

  /** null: không có tài liệu này. */
  open(objectId: string, reader: Reader): Promise<OpenResult | null> {
    return this.db.transaction(async (tx) => {
      const find = async () => (await loadObjects(tx, { objectId }, person(reader)))[0];
      let object = await find();
      if (!object || (object.visibility === 'staff' && !object.reviewing)) return null;
      const [subject, onsite] = [await this.subject(tx, reader), await isOnsite(tx, reader.ip)];
      const option = this.describe(object, subject, onsite);
      if (!option.allow) return { ...option, allow: false };
      const protectedDoc = isProtected(this.decide(object, subject, 'read', onsite));

      if (object.level === 'controlled_loan' && !object.reviewing) {
        const got = await this.borrow(tx, objectId, subject.personId as string);
        object = (await find()) as DigitalObject;
        // Người khác vừa lấy chỗ cuối cùng giữa lúc kiểm và lúc mượn.
        if (!got) return { ...this.describe(object, subject, onsite), allow: false, reason: 'no_copies' };
      }
      const [file] = await tx.query<{ id: string; version: number }>(sql`
        SELECT id, version FROM repository.file
         WHERE digital_object_id = ${objectId} AND role = 'reading' AND scan_status = 'clean'
           AND media_type = 'application/pdf'
         ORDER BY version DESC LIMIT 1`);
      const mediaUrl = await this.addresses.of('media');
      if (!file) throw new NotImplementedException('Trình đọc hiện chỉ mở được PDF');
      if (!mediaUrl) throw new ServiceUnavailableException('Trường chưa có tên miền phát tệp');
      // Tài liệu được bảo vệ chỉ phát ảnh trang; chưa dựng xong thì chờ, không lùi về PDF gốc.
      const bundle = protectedDoc ? await this.pageBundle(tx, objectId, file.version) : null;
      if (protectedDoc && bundle?.state !== 'ready') throw new ServiceUnavailableException({ reason: 'preparing' });

      const ticket = newTicket();
      await tx.query(sql`
        INSERT INTO access.read_session (digital_object_id, file_id, person_id, onsite, ticket_hash, ticket_expires_at)
        VALUES (${objectId}, ${file.id}, ${subject.personId}, ${onsite}, ${hash(ticket)},
                now() + make_interval(mins => ${TICKET_MINUTES}))`);
      if (!object.reviewing) this.sink.record({ kind: 'request', instanceId: object.instanceId, objectId, personId: subject.personId });
      return {
        ...this.describe(object, subject, onsite),
        allow: true,
        session: {
          ticket,
          expiresInSeconds: TICKET_MINUTES * 60,
          mediaUrl,
          // Đủ để thư viện tra ngược, không đủ để người ngoài biết là ai.
          watermarkCode: subject.personId && watermarkCode(subject.personId),
          ...(bundle?.state === 'ready'
            ? {
                mode: 'pages' as const, pages: bundle.sizes.length, sizes: bundle.sizes, outline: bundle.outline, fileId: bundle.id,
                offline: Boolean(subject.personId) && object.offlineAllowed && (await this.features.isOn(OFFLINE)),
              }
            : { mode: 'pdf' as const }),
        },
      };
    });
  }

  /** Đổi vé cũ lấy vé mới. null: phiên không còn, hoặc là của người khác; phải mở lại từ đầu. */
  renew(ticket: string, reader: Reader): Promise<(Decision & { readonly session: Ticket | null }) | null> {
    return this.db.transaction(async (tx) => {
      const [session] = await tx.query<{ id: string; objectId: string }>(sql`
        SELECT id, digital_object_id AS "objectId" FROM access.read_session
         WHERE ticket_hash = ${hash(ticket)} AND closed_at IS NULL
           AND person_id IS NOT DISTINCT FROM ${person(reader)}::uuid
           AND started_at > now() - make_interval(hours => ${SESSION_HOURS})
           FOR UPDATE`);
      if (!session) return null;
      const [object] = await loadObjects(tx, { objectId: session.objectId }, person(reader));
      if (!object) return null;
      const [subject, onsite] = [await this.subject(tx, reader), await isOnsite(tx, reader.ip)];
      const decision = this.decide(object, subject, 'read', onsite);
      if (!decision.allow) return { ...decision, session: null };
      if (object.level === 'controlled_loan' && !object.reviewing && !(await this.borrow(tx, session.objectId, subject.personId as string))) {
        return { allow: false, reason: 'no_copies', obligations: [], session: null };
      }
      const next = newTicket();
      await tx.query(sql`
        UPDATE access.read_session
           SET ticket_hash = ${hash(next)}, onsite = ${onsite},
               ticket_expires_at = now() + make_interval(mins => ${TICKET_MINUTES})
         WHERE id = ${session.id}`);
      return { ...decision, session: { ticket: next, expiresInSeconds: TICKET_MINUTES * 60 } };
    });
  }

  /**
   * Tệp của một phiên đọc còn hiệu lực, để tìm trong toàn văn (modules/fulltext). Hỏi lại quyền đọc như
   * khi gia hạn vé nhưng không đổi vé. null: vé hết hạn, của người khác, hoặc không còn quyền đọc.
   */
  searchTarget(ticket: string, reader: Reader): Promise<{ readonly sessionId: string; readonly fileId: string } | null> {
    return this.db.transaction(async (tx) => {
      const [session] = await tx.query<{ id: string; objectId: string; fileId: string }>(sql`
        SELECT id, digital_object_id AS "objectId", file_id AS "fileId" FROM access.read_session
         WHERE ticket_hash = ${hash(ticket)} AND closed_at IS NULL AND ticket_expires_at > now()
           AND person_id IS NOT DISTINCT FROM ${person(reader)}::uuid
           AND started_at > now() - make_interval(hours => ${SESSION_HOURS})`);
      if (!session) return null;
      const [object] = await loadObjects(tx, { objectId: session.objectId }, person(reader));
      if (!object) return null;
      const [subject, onsite] = [await this.subject(tx, reader), await isOnsite(tx, reader.ip)];
      return this.decide(object, subject, 'read', onsite).allow ? { sessionId: session.id, fileId: session.fileId } : null;
    });
  }

  /** Đóng trình đọc: nhả chỗ ngay cho người khác, trừ khi còn đọc ở thẻ hay thiết bị khác. */
  async close(ticket: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [session] = await tx.query<{ objectId: string; personId: string | null }>(sql`
        UPDATE access.read_session SET closed_at = now()
         WHERE ticket_hash = ${hash(ticket)} AND closed_at IS NULL
        RETURNING digital_object_id AS "objectId", person_id AS "personId"`);
      if (!session?.personId) return;
      await tx.query(sql`
        UPDATE access.digital_loan d SET ended_at = clock_timestamp()
         WHERE digital_object_id = ${session.objectId} AND person_id = ${session.personId}
           AND ended_at IS NULL AND lcp_licence_id IS NULL
           AND NOT EXISTS (SELECT FROM access.read_session s
                            WHERE (s.tenant_id, s.digital_object_id, s.person_id) = (d.tenant_id, d.digital_object_id, d.person_id)
                              AND s.closed_at IS NULL AND s.ticket_expires_at > now())`);
    });
  }

  /** media-gateway hỏi trước khi phát mỗi dải. */
  grant(request: GrantRequest): Promise<Grant | PageGrant | CacheGrant> {
    return this.db.transaction(async (tx): Promise<Grant | PageGrant | CacheGrant> => {
      const [session] = await tx.query<SessionRow>(sql`
        SELECT s.id, s.digital_object_id AS "objectId", s.person_id AS "personId", s.onsite, s.device_hash AS "deviceHash",
               s.ticket_expires_at > clock_timestamp() AS alive,
               f.storage_key AS key, f.byte_size AS size, f.media_type AS "mediaType", f.page_count AS pages, f.version
          FROM access.read_session s
          JOIN repository.file f ON (f.tenant_id, f.id) = (s.tenant_id, s.file_id) AND f.scan_status = 'clean'
         WHERE s.ticket_hash = ${hash(request.ticket)} AND s.closed_at IS NULL`);
      if (!session) return refuse(401, 'ticket_unknown');
      if (!session.alive) return refuse(401, 'ticket_expired');
      if (!(await this.bindDevice(tx, session, request))) return refuse(403, 'ticket_other_device');

      const subject = session.personId ? await loadMember(tx, session.personId, today()) : ANONYMOUS;
      if (!subject) return refuse(403, 'not_member');
      const [object] = await loadObjects(tx, { objectId: session.objectId }, session.personId);
      if (!object) return refuse(403, 'withdrawn');
      const reading = this.decide(object, subject, 'read', session.onsite);
      if (!reading.allow) return refuse(403, reading.reason);
      const protectedDoc = isProtected(reading);
      if ((request.purpose === 'page' || request.purpose === 'cache_unlock') && !protectedDoc) return refuse(403, 'not_protected');
      // Tài liệu được bảo vệ không bao giờ phát PDF, dù là từng dải hay cả tệp.
      if (protectedDoc && (request.purpose === 'content' || request.purpose === 'download')) return refuse(403, 'protected');
      if (request.purpose === 'download') {
        const download = this.decide(object, subject, 'download', session.onsite);
        if (!download.allow) return refuse(403, download.reason);
      }
      // Lượt mượn đã hết hạn: còn chỗ trống hay không thì cũng phải xin lại.
      if (object.level === 'controlled_loan' && !object.reviewing && !object.copies.mine) return refuse(401, 'loan_expired');

      const limit = reading.obligations.find((item) => item.kind === 'max_pages_per_hour')?.value;
      if (request.purpose === 'cache_unlock') return this.cacheGrant(tx, session, request, subject.personId ?? null, object.offlineAllowed);
      if (request.purpose === 'page') {
        return this.pageGrant(tx, session, request, subject.personId ?? null, limit);
      }

      const size = Number(session.size);
      let delayMs = 0;
      if (limit !== undefined && session.personId && request.purpose !== 'open') {
        const pages = session.pages ?? 1;
        const asked = Math.min(1, request.bytes / Math.max(size, 1)) * pages;
        const used = await this.usage(tx, session.personId, session.objectId, asked, pages, limit * 2);
        if (used === null) return { ok: false, status: 429, reason: 'too_fast', retryAfter: 600 };
        if (used > limit) delayMs = SLOW_MS;
      }
      if (request.purpose === 'download' && !object.reviewing) {
        this.sink.record({ kind: 'request', instanceId: object.instanceId, objectId: session.objectId, personId: session.personId });
      }
      return {
        ok: true, slug: this.tenants.require().slug, key: session.key, size, mediaType: session.mediaType,
        pages: session.pages, fileName: `${object.title} - ${object.label}.pdf`, delayMs,
      };
    });
  }

  /**
   * Chữ của một trang cho trợ năng, chỉ ở tài liệu được bảo vệ. Hỏi lại quyền như khi gia hạn vé và tính
   * một trang vào hạn mức. null: không có vé, trang hay tài liệu thuộc loại này; 'too_fast': vượt hạn mức.
   */
  pageText(ticket: string, page: number, reader: Reader): Promise<{ readonly text: string; readonly delayMs: number } | 'too_fast' | null> {
    return this.db.transaction(async (tx) => {
      const [session] = await tx.query<{ id: string; objectId: string; fileId: string; version: number }>(sql`
        SELECT s.id, s.digital_object_id AS "objectId", s.file_id AS "fileId", f.version
          FROM access.read_session s
          JOIN repository.file f ON (f.tenant_id, f.id) = (s.tenant_id, s.file_id)
         WHERE s.ticket_hash = ${hash(ticket)} AND s.closed_at IS NULL AND s.ticket_expires_at > now()
           AND s.person_id IS NOT DISTINCT FROM ${person(reader)}::uuid
           AND s.started_at > now() - make_interval(hours => ${SESSION_HOURS})`);
      if (!session) return null;
      // Số trang theo bản dựng ảnh: chữ chỉ phát cho tài liệu đã dựng xong và chưa bị thu hồi.
      const bundle = await this.pageBundle(tx, session.objectId, session.version);
      if (bundle.state !== 'ready' || page > bundle.sizes.length) return null;
      const [object] = await loadObjects(tx, { objectId: session.objectId }, person(reader));
      if (!object) return null;
      const [subject, onsite] = [await this.subject(tx, reader), await isOnsite(tx, reader.ip)];
      const decision = this.decide(object, subject, 'read', onsite);
      if (!decision.allow || !isProtected(decision) || !subject.personId) return null;
      if (object.level === 'controlled_loan' && !object.reviewing && !object.copies.mine) return null;
      const limit = decision.obligations.find((item) => item.kind === 'max_pages_per_hour')?.value;
      const metered = await this.meter(tx, subject.personId, session.objectId, bundle.sizes.length, limit, watermarkCode(subject.personId));
      if (metered === null) return 'too_fast';
      const [row] = await tx.query<{ body: string }>(sql`
        SELECT body FROM repository.page_text WHERE file_id = ${session.fileId} AND page = ${page}`);
      return { text: row?.body ?? '', delayMs: metered };
    });
  }

  /** Địa chỉ cổng bạn đọc được phép gọi sang tên miền phát tệp. */
  origins(): Promise<string[]> {
    return this.db.transaction(async (tx) =>
      (await tx.query<{ domain: string }>(sql`SELECT domain FROM tenancy.my_domain WHERE app = 'web'`)).map(({ domain }) => domain),
    );
  }

  /** Việc nền: đóng lượt mượn quá hạn, xoá lịch sử đọc đã hết thời gian giữ. */
  @BackgroundJob({ name: 'Đóng phiên đọc và lượt mượn số hết hạn', everyMs: 10 * 60_000, scope: 'tenant' })
  async cleanUp(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(sql`UPDATE access.digital_loan SET ended_at = due_at WHERE ended_at IS NULL AND due_at <= now()`);
      await tx.query(sql`DELETE FROM access.read_session WHERE started_at < now() - interval '30 days'`);
      await tx.query(sql`DELETE FROM access.read_usage WHERE slot < now() - interval '1 day'`);
    });
  }

  private decide(object: DigitalObject, subject: Subject, action: Action, onsite: boolean): Decision {
    return decide(subject, action, object, { today: today(), onsite, pagesPerHour: this.settings.pagesPerHour });
  }

  private describe(object: DigitalObject, subject: Subject, onsite: boolean): ReadingOption {
    const { allow, reason, obligations } = this.decide(object, subject, 'read', onsite);
    const { limit, inUse } = object.copies;
    // Hết embargo mà giấy phép chưa bắt đầu thì vẫn chưa đọc được: lấy ngày muộn hơn.
    const from = [object.embargoUntil, object.licenceFrom].filter((day) => day !== null).sort().at(-1) ?? null;
    return {
      id: object.id,
      label: object.label,
      allow,
      reason,
      availableFrom: reason === 'embargo' || reason === 'licence_not_started' ? from : null,
      download: allow && !obligations.some(({ kind }) => kind === 'no_download'),
      watermark: obligations.some(({ kind }) => kind === 'watermark'),
      copies: object.level === 'controlled_loan' && limit !== null ? { limit, inUse } : null,
    };
  }

  private async subject(tx: Tx, { principal }: Reader): Promise<Subject> {
    if (!principal) return ANONYMOUS;
    const member = principal.person && (await loadMember(tx, principal.person.id, today()));
    return member ?? { ...ANONYMOUS, signedIn: true };
  }

  /** false: đã đủ người đọc. Đang có lượt mượn thì kéo dài lượt đó. */
  private async borrow(tx: Tx, objectId: string, personId: string): Promise<boolean> {
    const [row] = await tx.query<{ loan: string | null }>(sql`
      SELECT access.borrow_digital(${objectId}, ${personId}, make_interval(mins => ${LOAN_MINUTES})) AS loan`);
    if (!row?.loan) return false;
    await tx.query(sql`
      UPDATE access.digital_loan SET due_at = greatest(due_at, clock_timestamp() + make_interval(mins => ${LOAN_MINUTES}))
       WHERE id = ${row.loan}`);
    return true;
  }

  private async bindDevice(tx: Tx, session: SessionRow, { device, purpose }: GrantRequest): Promise<boolean> {
    const given = hash(device);
    if (session.deviceHash) return session.deviceHash.equals(given);
    if (purpose !== 'open') return false;
    const bound = await tx.query(sql`
      UPDATE access.read_session SET device_hash = ${given} WHERE id = ${session.id} AND device_hash IS NULL RETURNING id`);
    return bound.length === 1;
  }

  /** Bản dựng trang của một phiên bản đọc, kèm khoá bọc. */
  private async pageBundle(tx: Tx, objectId: string, version: number) {
    const [file] = await tx.query<{ id: string; storageKey: string; outline: unknown; revoked: boolean | null }>(sql`
      SELECT f.id, f.storage_key AS "storageKey", f.processing -> 'outline' AS outline, k.revoked_at IS NOT NULL AS revoked
        FROM repository.file f
        JOIN repository.file_key k ON (k.tenant_id, k.file_id) = (f.tenant_id, f.id)
       WHERE f.digital_object_id = ${objectId} AND f.version = ${version} AND f.role = 'page_images'`);
    if (!file) return { state: 'missing' as const };
    if (file.revoked) return { state: 'revoked' as const };
    const sizes = (await tx.query<{ width: number; height: number }>(sql`
      SELECT width, height FROM repository.page_image WHERE file_id = ${file.id} ORDER BY page`))
      .map(({ width, height }) => [width, height] as const);
    if (sizes.length === 0) return { state: 'missing' as const };
    return { state: 'ready' as const, id: file.id, storageKey: file.storageKey, sizes, outline: outlineOf(file.outline) };
  }

  /** Mở khoá đệm: cùng điều kiện như đọc online, thêm tài liệu cho phép offline và thiết bị đã đăng ký ký đúng thử thách. */
  private async cacheGrant(
    tx: Tx, session: SessionRow, request: GrantRequest, personId: string | null, offlineAllowed: boolean,
  ): Promise<CacheGrant> {
    const unlock = request.unlock;
    if (!personId || !unlock) return refuseCache(403, 'not_member');
    if (!offlineAllowed) return refuseCache(403, 'offline_off');
    const bundle = await this.pageBundle(tx, session.objectId, session.version);
    if (bundle.state === 'revoked') return refuseCache(403, 'revoked');
    if (bundle.state !== 'ready') return refuseCache(503, 'preparing');
    const opened = await this.devices.unlock(tx, personId, unlock);
    if (!opened.ok) return refuseCache(opened.status, opened.reason);
    return {
      ok: true, cache: true, tenantId: this.tenants.require().id, personId, fileId: bundle.id, deviceId: opened.deviceId,
      nextSeq: opened.nextSeq, maxMb: this.settings.offline.cacheMbMax,
    };
  }

  private async pageGrant(
    tx: Tx, session: SessionRow, request: GrantRequest, personId: string | null, limit: number | undefined,
  ): Promise<Grant | PageGrant> {
    const page = request.page;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return refuse(404, 'no_page');
    const bundle = await this.pageBundle(tx, session.objectId, session.version);
    if (bundle.state === 'revoked') return refuse(403, 'revoked');
    if (bundle.state !== 'ready') return refuse(503, 'preparing');
    if (page > bundle.sizes.length) return refuse(404, 'no_page');
    const [key] = await tx.query<{ kekVersion: number; nonce: Buffer; wrapped: Buffer }>(sql`
      SELECT kek_version AS "kekVersion", nonce, wrapped FROM repository.file_key WHERE file_id = ${bundle.id} AND revoked_at IS NULL`);
    if (!key) return refuse(403, 'revoked');
    const code = personId ? watermarkCode(personId) : 'BD-KHACH';
    let delayMs = 0;
    if (personId) {
      const metered = await this.meter(tx, personId, session.objectId, bundle.sizes.length, limit, code);
      if (metered === null) return { ok: false, status: 429, reason: 'too_fast', retryAfter: 600 };
      delayMs = metered;
    }
    const [width, height] = bundle.sizes[page - 1] as readonly [number, number];
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    return {
      ok: true, protected: true, slug: this.tenants.require().slug, tenantId: this.tenants.require().id, personId, fileId: bundle.id,
      key: `${bundle.storageKey}/${page}`, width, height, kekVersion: key.kekVersion,
      nonce: key.nonce.toString('base64'), wrapped: key.wrapped.toString('base64'),
      watermark: `${code} · ${stamp} · ${createHash('sha256').update(request.ticket).digest('hex').slice(0, 6)}`,
      delayMs,
    };
  }

  /**
   * Tính một trang vào hạn mức theo giờ và ngưỡng bùng nổ của một tài liệu. Trả độ trễ cần thêm (ms),
   * hoặc null nếu phải chặn (và không cộng).
   */
  private async meter(
    tx: Tx, personId: string, objectId: string, pages: number, limit: number | undefined, code: string,
  ): Promise<number | null> {
    const [recent] = await tx.query<{ used: number }>(sql`
      SELECT coalesce(sum(pages), 0)::float8 AS used FROM access.read_usage
       WHERE person_id = ${personId} AND digital_object_id = ${objectId}
         AND slot >= date_bin('10 minutes', now(), 'epoch') - make_interval(mins => ${(BURST_SLOTS - 1) * 10})`);
    if ((recent?.used ?? 0) + 1 > this.settings.readBurstPages) {
      // Không in tên người: chỉ mã bạn đọc đã dùng trên dấu ảnh, đủ để thư viện tra ngược.
      console.warn(JSON.stringify({
        event: 'read_burst', tenant: this.tenants.require().slug, object: objectId, reader: code,
        pagesInWindow: recent?.used ?? 0, limit: this.settings.readBurstPages,
      }));
      return null;
    }
    if (limit === undefined) return 0;
    const used = await this.usage(tx, personId, objectId, 1, pages, limit * 2);
    if (used === null) return null;
    return used > limit ? SLOW_MS : 0;
  }

  /**
   * Cộng số trang sắp phát, trả tổng trong một giờ qua; null nếu vượt trần (và không cộng).
   * Đọc đi đọc lại một tài liệu không tính quá số trang của nó: điều cần chặn là lấy hàng loạt.
   */
  private async usage(tx: Tx, personId: string, objectId: string, asked: number, pages: number, max: number): Promise<number | null> {
    const [row] = await tx.query<{ others: number; own: number }>(sql`
      SELECT coalesce(sum(least(u.pages, coalesce(f.page_count, 1))) FILTER (WHERE u.digital_object_id <> ${objectId}), 0) AS others,
             coalesce(sum(u.pages) FILTER (WHERE u.digital_object_id = ${objectId}), 0) AS own
        FROM (SELECT tenant_id, digital_object_id, sum(pages) AS pages FROM access.read_usage
               WHERE person_id = ${personId} AND slot > now() - interval '1 hour' GROUP BY 1, 2) u
        LEFT JOIN LATERAL (SELECT max(page_count) AS page_count FROM repository.file f
               WHERE (f.tenant_id, f.digital_object_id) = (u.tenant_id, u.digital_object_id)) f ON true`);
    const total = (row?.others ?? 0) + Math.min(pages, (row?.own ?? 0) + asked);
    if (total > max) return null;
    await tx.query(sql`
      INSERT INTO access.read_usage AS u (person_id, digital_object_id, slot, pages)
      VALUES (${personId}, ${objectId}, date_bin('10 minutes', now(), 'epoch'), ${asked})
      ON CONFLICT (tenant_id, person_id, digital_object_id, slot) DO UPDATE SET pages = u.pages + EXCLUDED.pages`);
    return total;
  }
}

export const contentUrl = (repo: string, objectId: string) => `${repo}/server/api/core/bitstreams/${objectId}/content`;
const isProtected = (decision: Decision) => decision.obligations.some(({ kind }) => kind === 'no_download');
const watermarkCode = (personId: string) => `BD-${personId.slice(-8).toUpperCase()}`;
const newTicket = () => randomBytes(32).toString('base64url');
const person = ({ principal }: Reader) => principal?.person?.id ?? null;
const refuse = (status: 401 | 403 | 404 | 503, reason: string): Grant => ({ ok: false, status, reason });
const refuseCache = (status: 401 | 403 | 404 | 409 | 503, reason: string): CacheGrant => ({ ok: false, status, reason });

/** Mục lục lấy từ JSON do worker ghi: chỉ nhận đúng dạng, bỏ phần lạ. */
function outlineOf(raw: unknown, depth = 0): OutlineItem[] {
  if (!Array.isArray(raw) || depth > 8) return [];
  return raw.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const { title, page, children } = item as Record<string, unknown>;
    if (typeof title !== 'string' || typeof page !== 'number' || !Number.isInteger(page) || page < 1) return [];
    return [{ title: title.slice(0, 300), page, children: outlineOf(children, depth + 1) }];
  });
}
