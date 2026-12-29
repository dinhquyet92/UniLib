// Nộp và duyệt luận văn (docs/13): kiểu dữ liệu và lời thường cho trạng thái. Dùng ở cả máy chủ lẫn trình duyệt.
import type { PolicySettings } from './online';
import type { PeriodView, SubmissionRestriction } from './restrictions';

export type SubmissionState =
  | 'draft' | 'submitted' | 'advisor_review' | 'library_review' | 'changes_requested' | 'approved' | 'published' | 'rejected';

export const STATES: Record<SubmissionState, string> = {
  draft: 'Đang soạn',
  submitted: 'Đã nộp',
  advisor_review: 'Chờ giảng viên hướng dẫn',
  library_review: 'Chờ thư viện duyệt',
  changes_requested: 'Đã trả lại để sửa',
  approved: 'Đã duyệt, chờ công bố',
  published: 'Đã công bố',
  rejected: 'Đã từ chối',
};
/** Màu nhãn: dùng lại các lớp có sẵn. */
export const TONES: Partial<Record<SubmissionState, string>> = {
  library_review: 'staff', approved: 'staff', published: 'public', changes_requested: 'error', rejected: 'error',
};
export const DEGREES: Record<string, string> = { bachelor: 'Đại học', master: 'Thạc sĩ', doctor: 'Tiến sĩ' };

export interface SubmissionMetadata {
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: 'vi' | 'en';
  readonly year: number | null;
  readonly abstract: { readonly vi: string | null; readonly en: string | null };
  readonly keywords: readonly string[];
  readonly orgUnit: string | null;
  readonly program: string | null;
}
export interface SubmissionView {
  readonly id: string;
  readonly version: number;
  readonly state: SubmissionState;
  readonly target: { readonly label: string; readonly degree: string | null };
  readonly metadata: SubmissionMetadata;
  readonly submitter: { readonly name: string; readonly code: string | null };
  readonly advisor: { readonly name: string; readonly email: string | null } | null;
  readonly submittedAt: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string;
  readonly licenceAgreedAt: string | null;
  readonly instanceId: string;
  readonly handle: string | null;
  readonly files: { readonly objectId: string; readonly label: string; readonly versions: { readonly version: number; readonly pages: number | null; readonly size: number; readonly hasText: boolean | null; readonly createdAt: string }[] }[];
  readonly events: { readonly at: string; readonly by: string; readonly from: SubmissionState; readonly to: SubmissionState; readonly note: string | null }[];
  readonly access: { readonly settings: PolicySettings | null } | null;
  readonly restriction: SubmissionRestriction | null;
  /** null khi trường chưa bật tính năng tuân thủ luận văn. */
  readonly period: PeriodView | null;
  readonly can: { readonly decide: boolean; readonly publish: boolean };
  readonly limits: { readonly today: string };
}
export interface SubmissionSummary {
  readonly id: string;
  readonly title: string;
  readonly state: SubmissionState;
  readonly target: string;
  readonly submitter: string;
  readonly updatedAt: string;
  readonly submittedAt: string | null;
  readonly restricted: boolean;
}

