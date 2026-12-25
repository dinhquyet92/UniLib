export const ERESOURCE_MANAGER = 'eresource_manager';

export interface Subscription {
  readonly id: string;
  readonly contractNo: string | null;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly cost: number;
  readonly uses: number;
  readonly costPerUse: number | null;
  readonly daysLeft: number;
  readonly renewed: boolean;
}
export interface Resource {
  readonly id: string;
  readonly name: string;
  readonly provider: string | null;
  readonly url: string | null;
  readonly subscriptions: readonly Subscription[];
  readonly usage: readonly { readonly report: string; readonly months: number; readonly lastMonth: string }[];
}
export interface Resources {
  readonly enabled: boolean;
  readonly warnDays: number;
  readonly resources: readonly Resource[];
}
