import 'server-only';
import { notFound } from 'next/navigation';
import { ApiError, callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import type { InvoiceChoices } from './invoice-form';
import { ACQUISITIONS, type FundsView, type Sources, type Vendor, type Year } from './types';

/** Người đang xem và hàm gọi API thay mặt họ; không thấy mục thì ra trang 404. */
export async function open(path: string) {
  const { user, token } = await requireRole(ACQUISITIONS, path);
  const host = await currentHost();
  const get = async <T,>(from: string): Promise<T> => {
    try {
      return await callApi<T>(host, `/v1/${from}`, { token });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
      throw error;
    }
  };
  return { user, get };
}
export type Get = Awaited<ReturnType<typeof open>>['get'];

/** Dữ liệu cho biểu mẫu hoá đơn: chỉ các năm đang mở mới nhận hoá đơn. */
export async function invoiceForm(get: Get): Promise<InvoiceChoices> {
  const [{ vendors }, { years }, sources] = await Promise.all([get<{ vendors: Vendor[] }>('vendors'), get<{ years: Year[] }>('fiscal-years'), get<Sources>('invoices/sources')]);
  const views = await Promise.all(years.filter(({ status }) => status === 'open').map(({ year }) => get<FundsView>(`funds?year=${year}`)));
  return {
    vendors, sources, years: views.map(({ year, funds }) => ({ year: year!, funds })),
    today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()),
  };
}
