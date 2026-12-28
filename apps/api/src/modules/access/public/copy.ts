import { createHash, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { Principal } from '../../../auth/public.js';
import type { Database, Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import type { Addresses } from '../../../tenancy/addresses.js';
import type { TenantContext } from '../../../tenancy/tenant-context.js';
import { audit } from '../../catalog/public/audit.js';
import type { Features } from '../../events/public/features.js';
import { type DigitalObject, isOnsite, loadMember, loadObjects } from '../access-facts.js';
import { ANONYMOUS, decide, type Level, type ReasonCode, type Subject } from '../decide.js';
import { today } from '../online-access.js';
import { fileName } from '../public-files.js';
import type { Grant } from '../read-sessions.js';

/** Cờ theo trường, mặc định tắt. Khai ở modules/copy-request. */
export const COPY_FEATURE = 'request_copy';
export const COPY_TICKET_SECONDS = 120;

/** Người đang xem và địa chỉ mạng của họ. */
export interface CopyReader {
  readonly principal: Principal | null;
  readonly ip: string | null;
}

export interface CopyFile {
  readonly objectId: string;
  readonly instanceId: string;
  readonly label: string;
  /** request: gửi được ngay; sign_in: đăng nhập rồi mới biết chắc; null: không có nút. */
  readonly ask: 'request' | 'sign_in' | null;
}

/** Chỉ những lý do này mới xin được bản sao (docs/dac-ta/repo-chuan.md, mục 3.7). */
const ASKABLE: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['embargo', 'affiliation', 'course', 'offsite']);
/** Khách chưa đăng nhập được xét như một thành viên không thuộc nhóm hay lớp nào, chỉ để biết có nên mời đăng nhập. */
const SOMEONE: Subject = { signedIn: true, personId: 'ai-do', affiliations: [], courseIds: [] };

const hash = (value: string) => createHash('sha256').update(value).digest();
const refuse = (status: 401 | 403 | 404, reason: string): Grant => ({ ok: false, status, reason });
const ctx = (onsite: boolean) => ({ today: today(), onsite, pagesPerHour: 1 });

/**
 * Phần quyền của yêu cầu bản sao: tài liệu nào xin được, và đổi vé lấy tệp. Mọi câu trả lời đều hỏi decide(); ở đây chỉ chọn
 * lý do từ chối nào thì có nút. Sổ yêu cầu (gửi, duyệt, từ chối) ở modules/copy-request.
 */
export class CopyAccess {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly addresses: Addresses,
    private readonly features: Features,
  ) {}

  enabled(): Promise<boolean> {
    return this.features.isOn(COPY_FEATURE);
  }

  /** Các tệp của một tài liệu công khai, hay một tệp. Rỗng: không có, không công khai, hoặc trường chưa bật. */
  async files(by: { readonly instanceId: string } | { readonly objectId: string }, reader: CopyReader): Promise<CopyFile[]> {
    if (!(await this.enabled())) return [];
    return this.db.transaction(async (tx) => {
      const personId = reader.principal?.person?.id ?? null;
      const objects = (await loadObjects(tx, by, personId)).filter(({ published }) => published);
      if (objects.length === 0) return [];
      const member = personId && (await loadMember(tx, personId, today()));
      const subject = member || { ...ANONYMOUS, signedIn: reader.principal !== null };
      const [onsite, readable] = [await isOnsite(tx, reader.ip), await this.withFile(tx, objects.map(({ id }) => id))];
      return objects.map((object) => ({
        objectId: object.id, instanceId: object.instanceId, label: object.label,
        ask: readable.has(object.id) ? askable(object, subject, onsite) : null,
      }));
    });
  }

  /**
   * Nếu duyệt lúc này thì người xin có tải được không: đã công bố, có tệp, giấy phép còn hạn và cho tải. 'ok' là được. Gọi từ
   * endpoint đã kiểm vai trò thủ thư.
   */
  deliverable(tx: Tx, objectId: string, personId: string): Promise<ReasonCode> {
    return this.verdict(tx, objectId, personId, true);
  }

  /**
   * Vé tải cho một yêu cầu đã duyệt của chính người này. device: băm cookie của trình duyệt ở tên miền phát tệp. Trả lý do nếu
   * không cấp được. Chưa trừ lượt: chỉ trừ khi đổi vé.
   */
  async issue(tx: Tx, requestId: string, objectId: string, personId: string, device: Buffer): Promise<
    { readonly ticket: string; readonly expiresInSeconds: number; readonly mediaUrl: string } | { readonly refused: ReasonCode }
  > {
    const verdict = await this.verdict(tx, objectId, personId, false);
    if (verdict !== 'ok') return { refused: verdict };
    const mediaUrl = await this.mediaUrl();
    if (!mediaUrl) throw new ServiceUnavailableException('Trường chưa có tên miền phát tệp');
    const ticket = randomBytes(32).toString('base64url');
    // Mỗi yêu cầu chỉ có một vé sống: bấm lại thì vé trước mất hiệu lực.
    await tx.query(sql`DELETE FROM access.copy_download WHERE request_id = ${requestId} AND used_at IS NULL`);
    await tx.query(sql`
      INSERT INTO access.copy_download (request_id, person_id, device_hash, ticket_hash, expires_at)
      VALUES (${requestId}, ${personId}, ${device}, ${hash(ticket)}, now() + make_interval(secs => ${COPY_TICKET_SECONDS}))`);
    return { ticket, expiresInSeconds: COPY_TICKET_SECONDS, mediaUrl };
  }

  mediaUrl(): Promise<string | null> {
    return this.addresses.of('media');
  }

  /** media-gateway đổi vé. Vé dùng một lần: đã qua bước kiểm trình duyệt thì vé coi như đã dùng, kể cả khi bước sau từ chối. */
  redeem(ticket: string, device: string): Promise<Grant> {
    return this.db.transaction(async (tx): Promise<Grant> => {
      // Khoá dòng vé: hai lần đổi cùng lúc thì lần sau thấy vé đã dùng.
      const [held] = await tx.query<{ id: string; requestId: string; personId: string; deviceHash: Buffer; used: boolean; alive: boolean }>(sql`
        SELECT id, request_id AS "requestId", person_id AS "personId", device_hash AS "deviceHash",
               used_at IS NOT NULL AS used, expires_at > clock_timestamp() AS alive
          FROM access.copy_download WHERE ticket_hash = ${hash(ticket)} FOR UPDATE`);
      if (!held) return refuse(401, 'ticket_unknown');
      if (held.used) return refuse(401, 'ticket_used');
      if (!held.alive) return refuse(401, 'ticket_expired');
      if (!held.deviceHash.equals(hash(device))) return refuse(403, 'ticket_other_device');
      await tx.query(sql`UPDATE access.copy_download SET used_at = clock_timestamp() WHERE id = ${held.id}`);
      if (!(await this.enabled())) return refuse(403, 'copy_off');

      // Gateway không đăng nhập thay ai. Vé đã chỉ rõ người, nên từ đây RLS cho thấy đúng yêu cầu của người đó.
      await tx.query(sql`SELECT set_config('app.person_id', ${held.personId}, true)`);
      const [request] = await tx.query<{ objectId: string }>(sql`
        SELECT digital_object_id AS "objectId" FROM access.copy_request
         WHERE id = ${held.requestId} AND person_id = ${held.personId}
           AND status = 'approved' AND valid_until > clock_timestamp() AND downloads_left > 0 FOR UPDATE`);
      if (!request) return refuse(403, 'copy_ended');
      const verdict = await this.verdict(tx, request.objectId, held.personId, false);
      if (verdict !== 'ok') return refuse(403, verdict);

      const [file] = await tx.query<{ key: string; size: string; mediaType: string; pages: number | null; title: string; label: string }>(sql`
        SELECT f.storage_key AS key, f.byte_size AS size, f.media_type AS "mediaType", f.page_count AS pages, i.title, o.label
          FROM repository.file f
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
         WHERE f.digital_object_id = ${request.objectId} AND f.role = 'reading' AND f.scan_status = 'clean'
         ORDER BY f.version DESC LIMIT 1`);
      if (!file) return refuse(404, 'not_found');
      await tx.query(sql`UPDATE access.copy_request SET downloads_left = downloads_left - 1 WHERE id = ${held.requestId}`);
      await audit(tx, held.personId, 'copy_request.download', `copy-requests/${held.requestId}`, { objectId: request.objectId });
      return {
        ok: true, slug: this.tenants.require().slug, key: file.key, size: Number(file.size), mediaType: file.mediaType, pages: file.pages,
        fileName: fileName(file.title, file.label, file.mediaType), delayMs: 0,
      };
    });
  }

  /** assume: xét như đã duyệt, để thủ thư không duyệt một yêu cầu mà người xin vẫn không tải được. */
  private async verdict(tx: Tx, objectId: string, personId: string, assume: boolean): Promise<ReasonCode> {
    const member = await loadMember(tx, personId, today());
    if (!member) return 'not_member';
    const [object] = await loadObjects(tx, { objectId }, personId);
    if (!object) return 'withdrawn';
    return decide(member, 'download', assume ? { ...object, exception: true } : object, ctx(false)).reason;
  }

  /** hasFile của decide() gồm cả video HLS; bản sao chỉ gửi được tệp đọc. */
  private async withFile(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT digital_object_id AS id FROM repository.file
       WHERE digital_object_id = ANY (${ids}::uuid[]) AND role = 'reading' AND scan_status = 'clean'`);
    return new Set(rows.map(({ id }) => id));
  }
}

/** Người chưa được đọc vì embargo, nhóm, học phần hay nơi đọc, mà giấy phép cho tải: duyệt rồi thì tải được thật. */
function askable(object: DigitalObject, subject: Subject, onsite: boolean): CopyFile['ask'] {
  if (object.exception) return null; // đã có bản sao được duyệt
  const who = subject.signedIn ? subject : SOMEONE;
  if (who.personId === null) return null; // đăng nhập mà chưa có hồ sơ ở trường: chưa có ai để gắn yêu cầu
  if (!ASKABLE.has(decide(who, 'download', object, ctx(onsite)).reason)) return null;
  if (!decide(who, 'download', { ...object, exception: true }, ctx(onsite)).allow) return null;
  return subject.signedIn ? 'request' : 'sign_in';
}

/** Mức chỉ cho đọc trên trang: gửi bản sao là đưa tệp ra ngoài trình đọc, nên màn hình duyệt phải nhắc. */
export const readOnlyLevel = (level: Level | null): boolean => level === 'read_online' || level === 'controlled_loan';
