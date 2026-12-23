import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

/** Danh tính S3 của một trường, theo docs/07 mục 7.4. Mỗi phần mềm chỉ có khoá nó cần. */
export type Identity = 'upload' | 'worker' | 'media';
export type Bucket = 'quarantine' | 'originals' | 'serving';

export interface StoredObject {
  readonly body: Readable;
  readonly length: number;
}

/** Không có tệp dưới khoá đó. */
export class ObjectMissingError extends Error {}

const CACHE_MS = 60_000;
const SLUG = /^[a-z][a-z0-9]{1,20}$/;

export function s3Client(endpoint: string, credentials: { accessKeyId: string; secretAccessKey: string }): S3Client {
  return new S3Client({
    endpoint,
    region: 'us-east-1', // SeaweedFS không dùng, SDK bắt buộc có
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials,
  });
}

export const bucketName = (slug: string, bucket: Bucket): string => {
  if (!SLUG.test(slug)) throw new Error('Mã trường không hợp lệ');
  return `${slug}-${bucket}`;
};

/**
 * Cửa duy nhất tới kho tệp, chỉ dùng S3 API. Mỗi trường một bộ bucket và một bộ khoá, đọc
 * từ <secretsDir>/<mã trường>/s3-<danh tính>.
 */
export class ObjectStorage {
  private readonly clients = new Map<string, { expiresAt: number; client: Promise<S3Client> }>();

  constructor(
    private readonly endpoint: string,
    private readonly secretsDir: string,
    private readonly identity: Identity,
  ) {}

  async put(slug: string, bucket: Bucket, key: string, body: Buffer | Readable, length: number, mediaType: string): Promise<void> {
    const client = await this.client(slug);
    await client.send(
      new PutObjectCommand({
        Bucket: bucketName(slug, bucket), Key: key, Body: body, ContentLength: length, ContentType: mediaType,
      }),
    );
  }

  /** range: [từ, đến], tính cả hai đầu. */
  async get(slug: string, bucket: Bucket, key: string, range?: readonly [number, number], signal?: AbortSignal): Promise<StoredObject> {
    const client = await this.client(slug);
    try {
      const reply = await client.send(
        new GetObjectCommand({
          Bucket: bucketName(slug, bucket), Key: key, ...(range && { Range: `bytes=${range[0]}-${range[1]}` }),
        }),
        { ...(signal && { abortSignal: signal }) },
      );
      return { body: reply.Body as Readable, length: reply.ContentLength ?? 0 };
    } catch (error) {
      if (error instanceof NoSuchKey) throw new ObjectMissingError(key);
      throw error;
    }
  }

  async delete(slug: string, bucket: Bucket, key: string): Promise<void> {
    const client = await this.client(slug);
    await client.send(new DeleteObjectCommand({ Bucket: bucketName(slug, bucket), Key: key }));
  }

  private client(slug: string): Promise<S3Client> {
    const cached = this.clients.get(slug);
    if (cached && cached.expiresAt > Date.now()) return cached.client;
    const client = this.connect(slug);
    this.clients.set(slug, { expiresAt: Date.now() + CACHE_MS, client });
    client.catch(() => this.clients.delete(slug));
    return client;
  }

  private async connect(slug: string): Promise<S3Client> {
    if (!SLUG.test(slug)) throw new Error('Mã trường không hợp lệ');
    const { accessKeyId, secretAccessKey } = JSON.parse(
      await readFile(join(this.secretsDir, slug, `s3-${this.identity}`), 'utf8'),
    );
    return s3Client(this.endpoint, { accessKeyId, secretAccessKey });
  }
}
