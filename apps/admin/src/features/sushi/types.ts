/** GET /v1/analytics/sushi/clients (docs/dac-ta/bao-quan-thong-ke.md, mục 3.7). */
export interface SushiClient {
  readonly id: string;
  readonly name: string;
  readonly customerId: string;
  readonly requestorId: string;
  readonly keyLast4: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}
export interface SushiSettings {
  readonly enabled: boolean;
  /** null: trường chưa có tên miền kho. */
  readonly url: string | null;
  readonly clients: readonly SushiClient[];
}
