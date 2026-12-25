import type { Features } from '../events/public/features.js';
import type { OpenSearch } from '../discovery/public.js';
import { CHUNKING } from './chunks.js';
import { AssistantOff } from './public/errors.js';
import type { AssistantProvider } from './public/provider.js';

export const FEATURE = 'assistant';

export interface Parts {
  readonly provider: AssistantProvider;
  readonly search: OpenSearch;
}

/** Trợ lý chạy được khi đủ ba thứ: trường bật cờ, máy chủ có nhà cung cấp mô hình, và có OpenSearch. */
export class Readiness {
  constructor(
    private readonly features: Features,
    readonly provider: AssistantProvider | null,
    readonly search: OpenSearch | null,
  ) {}

  enabled(): Promise<boolean> {
    return this.features.isOn(FEATURE);
  }

  async parts(): Promise<Parts | null> {
    const { provider, search } = this;
    return provider && search && (await this.enabled()) ? { provider, search } : null;
  }

  async require(): Promise<Parts> {
    const parts = await this.parts();
    if (!parts) throw new AssistantOff();
    return parts;
  }
}

/** Vector chỉ so được với nhau khi cùng mô hình và cùng cách cắt đoạn. */
export const modelVersion = ({ embedding }: AssistantProvider) => `${embedding.model}/${embedding.dimensions}/c${CHUNKING}`;
