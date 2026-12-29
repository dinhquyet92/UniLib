'use client';
import { useState } from 'react';
import styles from './nha-cung-cap.module.css';
import { moment, money, type Order, type Vendor } from './types';
import { Result, useAction } from './use-action';

export function Orders({ orders, vendors }: { orders: readonly Order[]; vendors: readonly Vendor[] }) {
  return <ul className="records">{orders.map((order) => <Row key={order.id} order={order} vendors={vendors} />)}</ul>;
}

function Row({ order, vendors }: { order: Order; vendors: readonly Vendor[] }) {
  const { busy, problem, done, run } = useAction();
  const [vendorId, setVendorId] = useState(order.vendorId ?? '');
  const file = (format: string) => `/api/nha-cung-cap/orders/${order.id}/file?format=${format}`;
  const choices = vendors.filter(({ id, active }) => active || id === order.vendorId);
  return (
    <li>
      <div>
        <h2>Đơn ngày {moment(order.createdAt)}, {order.vendorName ?? order.vendor}</h2>
        <p>{order.lines} đầu sách, dự kiến {money(order.amount)}{order.vendorName && order.vendorName !== order.vendor && ` · lúc lập ghi “${order.vendor}”`}</p>
        <p>{order.exportedAt ? `Xuất tệp lần cuối ${moment(order.exportedAt)}` : 'Chưa xuất tệp lần nào'}</p>
        <div className={styles.hang}>
          <select aria-label="Nhà cung cấp của đơn" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Chưa gắn</option>
            {choices.map(({ id, name, code }) => <option key={id} value={id}>{name} ({code})</option>)}
          </select>
          <button type="button" disabled={busy || vendorId === (order.vendorId ?? '')}
            onClick={() => run('PUT', `orders/${order.id}/vendor`, { vendorId: vendorId || null }, 'Đã lưu nhà cung cấp của đơn.')}>Lưu</button>
        </div>
        <Result problem={problem} done={done} />
      </div>
      <div className="record-side">
        {order.lines > 0 ? (
          <>
            <a className="button" href={file('csv')} download>Xuất tệp CSV</a>
            <a className="button" href={file('html')} target="_blank" rel="noreferrer">In</a>
          </>
        ) : <small>Mọi dòng đã huỷ nên không xuất được.</small>}
      </div>
    </li>
  );
}
