import { troLy } from '../../i18n/areas/tro-ly';

/** Kiểu câu trả lời của /v1/assistant (apps/api/src/modules/assistant/http). */
export interface Course {
  readonly id: string;
  readonly code: string;
  readonly title: { readonly vi?: string; readonly en?: string };
  readonly teaching: boolean;
  readonly off: boolean;
}

export interface AssistantState {
  readonly enabled: boolean;
  readonly budget: { readonly ok: boolean; readonly reason: 'person_budget' | 'school_budget' | null };
  readonly courses: readonly Course[];
}

export type Refused = { readonly status: 'refused'; readonly reason: 'off' | 'person_budget' | 'school_budget' | 'course_off' | 'consent' };

export interface Citation {
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly page: number;
  readonly quote: string;
}

export type Answer =
  | { readonly status: 'answered'; readonly claims: readonly { readonly text: string; readonly citations: readonly Citation[] }[] }
  | { readonly status: 'unknown' }
  | Refused;

export interface FoundRecord {
  readonly id: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly publishedYear: number | null;
  readonly language: string;
  readonly kind: string;
  readonly reason: string | null;
  readonly quote: string | null;
}

export type Found =
  | { readonly status: 'found'; readonly queries: readonly string[]; readonly results: readonly FoundRecord[] }
  | { readonly status: 'unknown' }
  | Refused;

export const REFUSED: Record<Refused['reason'], string> = troLy.vi.refused;
