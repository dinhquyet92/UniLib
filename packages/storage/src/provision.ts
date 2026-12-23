import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CreateAccessKeyCommand, CreateUserCommand, IAMClient, PutUserPolicyCommand } from '@aws-sdk/client-iam';
import {
  CreateBucketCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectLockConfigurationCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { type Bucket, bucketName, type Identity, s3Client } from './object-storage.js';

export interface ProvisionOptions {
  readonly endpoint: string;
  /** Khoá quản trị kho. Chỉ người vận hành có, không đưa cho ứng dụng nào. */
  readonly admin: { accessKeyId: string; secretAccessKey: string };
  readonly secretsDir: string;
  readonly retentionDays?: number;
}

const GRANTS: Record<Identity, [Bucket, string[]][]> = {
  upload: [['quarantine', ['s3:PutObject']]],
  worker: [
    ['quarantine', ['s3:GetObject', 's3:DeleteObject']],
    ['originals', ['s3:GetObject', 's3:PutObject']],
    ['serving', ['s3:GetObject', 's3:PutObject', 's3:DeleteObject']],
  ],
  media: [['serving', ['s3:GetObject']]],
};

/** Tạo bộ bucket và ba danh tính của một trường. Chạy lại được khi đứt giữa chừng. */
export async function provisionTenant(slug: string, options: ProvisionOptions): Promise<void> {
  const s3 = s3Client(options.endpoint, options.admin);
  const iam = new IAMClient({ endpoint: options.endpoint, region: 'us-east-1', credentials: options.admin });

  await createBucket(s3, bucketName(slug, 'quarantine'));
  await createBucket(s3, bucketName(slug, 'serving'));
  await createBucket(s3, bucketName(slug, 'originals'), true); // khoá chống xoá chỉ bật được lúc tạo
  await s3.send(
    new PutObjectLockConfigurationCommand({
      Bucket: bucketName(slug, 'originals'),
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: options.retentionDays ?? 30 } },
      },
    }),
  );
  await s3.send(
    new PutBucketLifecycleConfigurationCommand({
      Bucket: bucketName(slug, 'quarantine'),
      LifecycleConfiguration: {
        Rules: [{ ID: 'xoa-sau-7-ngay', Status: 'Enabled', Filter: { Prefix: '' }, Expiration: { Days: 7 } }],
      },
    }),
  );

  const dir = join(options.secretsDir, slug);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [identity, grants] of Object.entries(GRANTS)) {
    const user = `${slug}-${identity}`;
    await iam.send(new CreateUserCommand({ UserName: user })).catch(ignore('EntityAlreadyExists', 'EntityAlreadyExistsException'));
    await iam.send(
      new PutUserPolicyCommand({
        UserName: user,
        PolicyName: 'unilib',
        PolicyDocument: JSON.stringify({
          Version: '2012-10-17',
          Statement: grants.map(([bucket, actions]) => ({
            Effect: 'Allow', Action: actions, Resource: [`arn:aws:s3:::${bucketName(slug, bucket)}/*`],
          })),
        }),
      }),
    );
    const file = join(dir, `s3-${identity}`);
    if (existsSync(file)) continue; // chạy lại không cấp thêm khoá
    const { AccessKey } = await iam.send(new CreateAccessKeyCommand({ UserName: user }));
    if (!AccessKey?.AccessKeyId || !AccessKey.SecretAccessKey) throw new Error(`Kho không cấp khoá cho ${user}`);
    const secret = { accessKeyId: AccessKey.AccessKeyId, secretAccessKey: AccessKey.SecretAccessKey };
    await writeFile(file, JSON.stringify(secret), { mode: 0o600 });
  }
}

const ignore = (...names: string[]) => (error: Error) => {
  if (!names.includes(error.name)) throw error;
};

async function createBucket(s3: S3Client, name: string, lock = false): Promise<void> {
  await s3
    .send(new CreateBucketCommand({ Bucket: name, ObjectLockEnabledForBucket: lock }))
    .catch(ignore('BucketAlreadyOwnedByYou', 'BucketAlreadyExists'));
}
