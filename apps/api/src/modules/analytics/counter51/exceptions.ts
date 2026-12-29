/** Mã và lời báo của COUNTER 5.1, Appendix D. Lời báo phải đúng nguyên văn bảng D.1; phần giải thích để ở Data. */
const TABLE = {
  1020: ['Client has made too many requests', 429],
  1030: ['Insufficient Information to Process Request', 400],
  2020: ['APIKey Invalid', 401],
  3020: ['Invalid Date Arguments', 400],
  3030: ['No Usage Available for Requested Dates', 200],
  3031: ['Usage Not Ready for Requested Dates', 200],
  3032: ['Usage No Longer Available for Requested Dates', 200],
  3040: ['Partial Data Returned', 200],
  3050: ['Parameter Not Recognized in this Context', 200],
  3060: ['Invalid ReportFilter Value', 200],
} as const;

export interface Exception {
  readonly Code: number;
  readonly Message: string;
  readonly Data?: string;
}
export const exception = (code: keyof typeof TABLE, data?: string): Exception => ({ Code: code, Message: TABLE[code][0], ...(data && { Data: data }) });
export const statusOf = ({ Code }: Exception): number => TABLE[Code as keyof typeof TABLE][1];
