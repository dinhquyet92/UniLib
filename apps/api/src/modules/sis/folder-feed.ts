import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { CsvError, readEnrolments, readSections } from '../course/public/sync.js';
import { LIMITS, readPeople } from './people-csv.js';
import { type SisBatch, SisFeed } from './public/feed.js';

interface Drop {
  readonly name: string;
  readonly at: number;
  readonly version: string;
  /** null: tệp quá lớn, không đọc. */
  readonly data: Buffer | null;
}

/**
 * Tệp CSV mà phòng đào tạo đẩy vào <SIS_DROP_DIR>/<mã ngắn của trường>/ (docs/dac-ta/sis.md, mục 4). Chỉ đọc, không xoá hay
 * di chuyển tệp nào.
 */
export class FolderFeed extends SisFeed {
  readonly source = 'folder';

  constructor(
    private readonly root: string | null,
    private readonly tenants: TenantContext,
    /** Tệp vừa đổi trong khoảng này có thể đang tải lên dở. */
    private readonly settleMs = 60_000,
  ) {
    super();
  }

  async *batches(): AsyncGenerator<SisBatch> {
    const people = [await this.pick('people-full.csv'), await this.pick('people.csv')];
    // Tệp mới hơn áp sau, để thắng khi hai tệp nói khác nhau về một người.
    for (const drop of people.filter((one) => one !== null).sort((a, b) => a.at - b.at)) {
      yield { kind: 'people', ...about(drop), complete: drop.name === 'people-full.csv', read: () => readPeople(whole(drop)) };
    }
    const sections = await this.pick('sections.csv');
    if (sections) yield { kind: 'sections', ...about(sections), read: () => readSections(whole(sections)) };
    const enrolments = await this.pick('enrolments.csv');
    if (enrolments) yield { kind: 'enrolments', ...about(enrolments), read: () => readEnrolments(whole(enrolments)) };
  }

  private async pick(name: string): Promise<Drop | null> {
    if (!this.root) return null;
    // Người đẩy tệp ghi được vào thư mục này: không đi theo liên kết (tới tệp bí mật hay thư mục trường khác), không chờ ở ống dẫn.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(join(this.root, this.tenants.require().slug, name), flags).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw new Error(`Không mở được ${name}: ${error.code === 'ELOOP' ? 'tệp là một liên kết' : error.code}`);
    });
    if (!file) return null;
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error(`${name} không phải tệp thường`);
      // ctime do máy này ghi; mtime có thể do rsync chép từ máy gửi, lệch giờ.
      if (Date.now() - stat.ctimeMs < this.settleMs) return null;
      if (stat.size > LIMITS.maxBytes) return { name, at: stat.ctimeMs, version: `${stat.size}:${stat.ctimeMs}`, data: null };
      const data = await file.readFile();
      return { name, at: stat.ctimeMs, version: createHash('sha256').update(data).digest('hex'), data };
    } finally {
      await file.close();
    }
  }
}

const about = ({ name, version }: Drop) => ({ name, version });

function whole({ data }: Drop): Buffer {
  if (!data) throw new CsvError(`Tệp quá lớn. Mỗi tệp tối đa ${LIMITS.maxBytes / 1024 / 1024} MB.`);
  return data;
}
