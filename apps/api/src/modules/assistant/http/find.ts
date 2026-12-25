import { BadRequestException } from '@nestjs/common';
import type { Principal } from '../../../auth/public.js';
import type { CatalogReader, InstanceCard } from '../../catalog/public.js';
import type { SearchService } from '../../discovery/public.js';
import { redact } from '../assistant.js';
import type { Budget } from '../budget.js';
import { fuse } from '../chunk-index.js';
import { verify } from '../citations.js';
import type { Readiness } from '../readiness.js';
import { PROVIDER_TIMEOUT_MS } from '../metered.js';

export interface FoundRecord {
  readonly id: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly publishedYear: number | null;
  readonly language: string;
  readonly kind: string;
  /** Lời giải thích của mô hình, chỉ có khi câu trích kèm theo đúng là của biểu ghi này. */
  readonly reason: string | null;
  readonly quote: string | null;
}
export type Found =
  | { readonly status: 'found'; readonly queries: readonly string[]; readonly results: readonly FoundRecord[] }
  | { readonly status: 'unknown' };

const MAX_QUERIES = 4;
const RESULTS = 8;
const ABSTRACT_CHARS = 800;

/** Tìm tài liệu bằng câu hỏi tự nhiên (docs/dac-ta/assistant-ung-dung.md, mục 3). Chỉ siêu dữ liệu công khai được gửi đi. */
export class Finder {
  constructor(
    private readonly ready: Readiness,
    private readonly budget: Budget,
    private readonly search: SearchService,
    private readonly catalog: CatalogReader,
  ) {}

  async find(raw: string, viewer: Principal): Promise<Found> {
    const question = redact(raw.normalize('NFC').replace(/\s+/g, ' ').trim());
    if (question.length < 3 || question.length > 200) throw new BadRequestException('Câu hỏi dài từ 3 đến 200 ký tự');
    const { provider } = await this.ready.require();
    const payer = { personId: viewer.person!.id };

    const { value: planned } = await this.budget.run(payer, provider.planCeiling(question), async () => {
      const reply = await provider.plan(question, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
      return { value: reply.queries, cost: reply.cost };
    });
    const queries = [...new Set(planned.map((q) => q.replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean))].slice(0, MAX_QUERIES);

    const lists: string[][] = [];
    for (const q of new Set([question, ...queries])) {
      const found = await this.search.find({ q, kinds: [], periods: [], languages: [], ready: false, sort: 'relevance', page: 1, pageSize: RESULTS }, viewer);
      lists.push(found.ids);
    }
    const cards = await this.catalog.cards(fuse(lists).slice(0, RESULTS));
    if (cards.length === 0) return { status: 'unknown' };

    const sources = cards.map((card, n) => ({ ref: `S${n + 1}`, title: card.title, text: describe(card) }));
    const request = { question, sources, maxOutputTokens: 600 };
    const { value: claims } = await this.budget.run(payer, provider.recommendCeiling(request), async () => {
      const reply = await provider.recommend(request, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
      return { value: reply.claims, cost: reply.cost };
    });
    // Mỗi biểu ghi giữ lý do đầu tiên có câu trích đúng của chính nó; thứ tự mô hình nêu là thứ tự hiện.
    const why = new Map<string, { reason: string; quote: string }>();
    for (const { text, citations } of verify(claims, sources).claims) {
      const { ref, quote } = citations[0]!;
      if (!why.has(ref)) why.set(ref, { reason: text, quote });
    }
    const card = new Map(cards.map((found, n) => [`S${n + 1}`, found]));
    const order = [...why.keys(), ...[...card.keys()].filter((ref) => !why.has(ref))];
    return {
      status: 'found',
      queries,
      results: order.map((ref) => {
        const { id, title, authors, publishedYear, language, kind } = card.get(ref)!;
        return { id, title, authors, publishedYear, language, kind, reason: why.get(ref)?.reason ?? null, quote: why.get(ref)?.quote ?? null };
      }),
    };
  }
}

/** Chữ của biểu ghi mà mô hình được xem, mỗi phần một dòng để câu trích không vắt qua hai phần. */
function describe({ title, subtitle, authors, abstract }: InstanceCard): string {
  const summaries = Object.values(abstract ?? {}).filter((v): v is string => typeof v === 'string');
  return [title, subtitle, authors.join(', '), ...summaries.map((text) => text.slice(0, ABSTRACT_CHARS))].filter(Boolean).join('\n');
}
