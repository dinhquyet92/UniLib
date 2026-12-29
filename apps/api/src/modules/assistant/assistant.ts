import { BadRequestException } from '@nestjs/common';
import type { AssistantEvents } from '@unilib/contracts/events/assistant';
import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { aiAllowed } from '../privacy/public/consent.js';
import { emitter } from '../events/public/emit.js';
import type { Budget } from './budget.js';
import { verify } from './citations.js';
import { AssistantOff, BudgetExceeded } from './public/errors.js';
import type { AnswerRequest } from './public/provider.js';
import type { Readiness } from './readiness.js';
import type { Retriever } from './retriever.js';

class AiConsentMissing extends Error {}

export interface Citation {
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly page: number;
  /** Câu nguyên văn, đã kiểm là có trong trang này. */
  readonly quote: string;
}
export interface AnsweredClaim {
  readonly text: string;
  readonly citations: readonly Citation[];
}
export type Answer =
  | { readonly status: 'answered'; readonly claims: readonly AnsweredClaim[] }
  /** Tài liệu người này đọc được không có câu trả lời. Gợi ý hỏi thủ thư. */
  | { readonly status: 'unknown' }
  | { readonly status: 'refused'; readonly reason: 'off' | 'person_budget' | 'school_budget' | 'consent' };

const MAX_QUESTION = 500;
const MAX_OUTPUT_TOKENS = 800;
const ANSWER_TIMEOUT_MS = 60_000;
const emit = emitter<AssistantEvents>();

/** Hỏi đáp trên học liệu, có trích dẫn đến từng trang (docs/dac-ta/assistant.md). Không lưu câu hỏi và câu trả lời. */
export class Assistant {
  constructor(
    private readonly db: Database,
    private readonly ready: Readiness,
    private readonly retriever: Retriever,
    private readonly budget: Budget,
  ) {}

  async ask(raw: string, principal: Principal, options: { readonly courseId?: string } = {}): Promise<Answer> {
    const question = redact(raw.normalize('NFC').replace(/\s+/g, ' ').trim());
    if (question.length < 3 || question.length > MAX_QUESTION) throw new BadRequestException(`Câu hỏi dài từ 3 đến ${MAX_QUESTION} ký tự`);
    try {
      return await this.answer(question, principal, options);
    } catch (error) {
      if (error instanceof AiConsentMissing) return { status: 'refused', reason: 'consent' };
      if (error instanceof AssistantOff) return { status: 'refused', reason: 'off' };
      if (error instanceof BudgetExceeded && error.limit !== 'index_budget') return { status: 'refused', reason: error.limit };
      throw error;
    }
  }

  private async answer(question: string, principal: Principal, options: { readonly courseId?: string }): Promise<Answer> {
    const { provider } = await this.ready.require();
    const passages = await this.retriever.search(question, principal, options);
    if (passages.length === 0) return this.done({ status: 'unknown' }, 0, 0);
    const personId = principal.person!.id; // có đoạn văn thì chắc chắn là thành viên
    // Câu hỏi sắp rời khỏi hệ thống: trường đã bật "Dữ liệu của tôi" thì phải có đồng ý của người hỏi (docs/dac-ta/phap-ly-vn.md, mục 3.2).
    if (!(await this.db.transaction((tx) => aiAllowed(tx, personId)))) throw new AiConsentMissing();

    const sources = passages.map(({ title, page, text }, n) => ({ ref: `S${n + 1}`, title, page, text }));
    const request: AnswerRequest = { question, sources, maxOutputTokens: MAX_OUTPUT_TOKENS };
    const { value, cost } = await this.budget.run({ personId }, provider.answerCeiling(request), async () => {
      const reply = await provider.answer(request, AbortSignal.timeout(ANSWER_TIMEOUT_MS));
      return { value: reply.claims, cost: reply.cost };
    });
    const { claims, dropped } = verify(value, sources);
    if (claims.length === 0) return this.done({ status: 'unknown' }, dropped, cost);
    const origin = new Map(sources.map(({ ref }, n) => [ref, passages[n]!]));
    return this.done({
      status: 'answered',
      claims: claims.map(({ text, citations }) => ({
        text,
        citations: citations.map(({ ref, quote }) => {
          const { objectId, instanceId, title, label, page } = origin.get(ref)!;
          return { objectId, instanceId, title, label, page, quote };
        }),
      })),
    }, dropped, cost);
  }

  /** Sự kiện chỉ có số đếm: không người hỏi, không câu hỏi, không tài liệu nào. */
  private async done(answer: Extract<Answer, { status: 'answered' | 'unknown' }>, dropped: number, cost: number): Promise<Answer> {
    const citations = answer.status === 'answered' ? answer.claims.reduce((sum, claim) => sum + claim.citations.length, 0) : 0;
    await this.db.transaction((tx) => emit(tx, 'vn.edu.unilib.assistant.answered.v1', 'assistant/answers', { outcome: answer.status, citations, dropped, cost }));
    return answer;
  }
}

/** Email và dãy số dài (điện thoại, căn cước, mã sinh viên) không cần cho câu trả lời thì không gửi đi. Tên người thì không nhận ra được. */
export const redact = (text: string): string =>
  text.replace(/[^\s@]+@[^\s@]+/g, '[đã ẩn]').replace(/\d{7,}|\d(?:[ .-]?\d){8,}/g, '[đã ẩn]');
