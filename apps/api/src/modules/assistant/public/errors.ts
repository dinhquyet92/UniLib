import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';

/** Trường chưa bật, chưa có nhà cung cấp mô hình, hoặc máy chủ không có OpenSearch. */
export class AssistantOff extends ServiceUnavailableException {
  constructor() {
    super('Trợ lý AI chưa được bật');
  }
}

export type BudgetLimit = 'person_budget' | 'school_budget' | 'index_budget';
const MESSAGES: Record<BudgetLimit, string> = {
  person_budget: 'Bạn đã dùng hết lượt hỏi trợ lý AI của hôm nay. Mai bạn hỏi tiếp được.',
  school_budget: 'Trợ lý AI của trường đã hết hạn mức hôm nay. Mai bạn hỏi tiếp được, hoặc hỏi thủ thư.',
  index_budget: 'Đã hết hạn mức lập chỉ mục của hôm nay',
};

/** Hết hạn mức trong ngày. */
export class BudgetExceeded extends HttpException {
  constructor(readonly limit: BudgetLimit) {
    super({ statusCode: HttpStatus.TOO_MANY_REQUESTS, reason: limit, message: MESSAGES[limit] }, HttpStatus.TOO_MANY_REQUESTS);
  }
}
