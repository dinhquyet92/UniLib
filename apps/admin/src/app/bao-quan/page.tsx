import { EmptyState, Notice, ReportPage, Tabs, Tag, Tile, Tiles } from '@unilib/ui';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Shell } from '../../components/shell';
import styles from '../../features/bao-quan/bao-quan.module.css';
import { FailureActions } from '../../features/bao-quan/failure-actions';
import { SettingsForm } from '../../features/bao-quan/settings-form';
import {
  ACTION_LABEL, type Failures, type FailureState, ROLE, ROLE_LABEL, type Off, STATE_TAG, STATES, type Summary,
} from '../../features/bao-quan/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import { when } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Báo cáo toàn vẹn tệp' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PATH = '/bao-quan';
const number = new Intl.NumberFormat('vi');
const link = (state: '' | FailureState, cursor?: string) => {
  const query = new URLSearchParams({ ...(state && { state }), ...(cursor && { cursor }) }).toString();
  return query ? `${PATH}?${query}` : PATH;
};
const CRUMBS = [{ label: 'Báo cáo' }, { label: 'Báo cáo toàn vẹn tệp' }];

/** Báo cáo toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md, mục 4). Cờ `preservation` tắt thì chỉ có một dòng nói đang tắt. */
export default async function IntegrityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const state = typeof raw.state === 'string' && Object.hasOwn(STATES, raw.state) ? (raw.state as '' | FailureState) : '';
  const cursor = typeof raw.cursor === 'string' && UUID.test(raw.cursor) ? raw.cursor : undefined;
  const { user, token } = await requireRole(ROLE, link(state, cursor));
  return (
    <Shell user={user} at={PATH}>
      <Suspense fallback={<Loading />}>
        <Report token={token} state={state} cursor={cursor} />
      </Suspense>
    </Shell>
  );
}

function Loading() {
  return (
    <div className="ul-page" aria-busy="true">
      <h1>Báo cáo toàn vẹn tệp</h1>
      <p className={styles.loading} role="status">Đang tải báo cáo...</p>
    </div>
  );
}

async function Report({ token, state, cursor }: { token: string; state: '' | FailureState; cursor: string | undefined }) {
  const host = await currentHost();
  const summary = await callApi<Summary | Off>(host, '/v1/preservation/fixity', { token });
  if (!summary.enabled) {
    return (
      <ReportPage title="Báo cáo toàn vẹn tệp" crumbs={CRUMBS}>
        <Notice tone="warn">Tính năng bảo quản đang tắt. Quản trị trường bật cờ &quot;Bảo quản tài liệu số&quot; ở mục Tính năng thì việc kiểm toàn vẹn mới chạy.</Notice>
      </ReportPage>
    );
  }
  const list = await callApi<Failures | Off>(host, `/v1/preservation/fixity/failures${link(state, cursor).replace(PATH, '')}`, { token });
  const failures = list.enabled ? list.failures : [];
  const next = list.enabled ? list.next : null;
  const bad = summary.mismatch + summary.missing;
  const date = (iso: string | null) => (iso ? when(iso) : '—');
  const counts: Record<'' | FailureState, number> = {
    '': summary.mismatch + summary.missing + summary.lost, mismatch: summary.mismatch, missing: summary.missing, lost: summary.lost, error: summary.readErrors,
  };
  return (
    <ReportPage
      title="Báo cáo toàn vẹn tệp"
      crumbs={CRUMBS}
      actions={<a className="button" href="/api/bao-quan/fixity/failures/export" download>Xuất CSV</a>}
      filters={<Tabs label="Lọc theo loại lỗi" items={(Object.keys(STATES) as ('' | FailureState)[]).map((value) => ({
        label: STATES[value], href: link(value), current: value === state, count: counts[value],
      }))} />}
      tiles={(
        <>
          {summary.storageUnreachableSince && (
            <Notice tone="bad">
              Kho tệp không đọc được từ {date(summary.storageUnreachableSince)}. Đây chưa phải tệp hỏng: kho hoặc mạng đang có sự cố, việc kiểm tạm nghỉ và tự thử lại. Hãy báo người vận hành.
            </Notice>
          )}
          {summary.total > 0 && summary.checkedInCycle === 0 && (
            <Notice tone="info">
              Chưa có tệp nào được kiểm trong chu kỳ này. Với cài đặt hiện tại ({summary.settings.maxMbps} MB/giây, từ {summary.settings.windowStartHour} giờ đến {summary.settings.windowEndHour} giờ),
              vòng kiểm đầu tiên ước chừng xong sau {number.format(summary.etaDays)} ngày.
            </Notice>
          )}
          <Tiles>
            <Tile value={number.format(summary.total)} label="Tệp được kiểm" hint="bản gốc và bản đọc" />
            <Tile value={`${number.format(summary.percentChecked)}%`} label="Đã kiểm trong chu kỳ" hint={`chu kỳ ${summary.settings.intervalDays} ngày`} />
            <Tile value={number.format(bad)} label="Hỏng hoặc mất" hint={bad ? 'cần xử lý' : 'không có'} tone={bad ? 'bad' : 'ok'} />
            <Tile value={number.format(summary.lost)} label="Đã chấp nhận mất" />
            <Tile value={number.format(summary.readErrors)} label="Lỗi đọc kho (24 giờ)" hint="chưa phải tệp hỏng" tone={summary.readErrors ? 'warn' : undefined} />
            <Tile value={date(summary.oldestCheckAt)} label="Tệp chưa kiểm lâu nhất" />
            <Tile value={date(summary.lastRunAt)} label="Lần chạy cuối của việc nền" hint={summary.lastRunFiles === null ? undefined : `${number.format(summary.lastRunFiles)} tệp`} />
          </Tiles>
        </>
      )}
    >
      <section aria-labelledby="tep-co-van-de">
        <h2 id="tep-co-van-de">Tệp có vấn đề</h2>
        {failures.length === 0 ? (
          <EmptyState title={state === 'error' ? 'Không có lỗi đọc kho trong 24 giờ qua' : 'Chưa có tệp nào hỏng'}>
            {summary.total === 0 ? 'Kho chưa có tệp nào để kiểm.' : 'Việc kiểm toàn vẹn chạy ban đêm; tệp nào lệch mã băm hay mất sẽ hiện ở đây.'}
          </EmptyState>
        ) : (
          <div className="scroll" role="region" aria-label="Tệp có vấn đề" tabIndex={0}>
            <table aria-label="Tệp có vấn đề">
              <thead>
                <tr>
                  {['Tài liệu', 'Tệp', 'Loại lỗi', 'Phát hiện lúc', 'Đã kiểm lại', 'Xử lý', 'Thao tác'].map((name) => <th key={name} scope="col">{name}</th>)}
                </tr>
              </thead>
              <tbody>
                {failures.map((file) => (
                  <tr key={file.id}>
                    <th scope="row">
                      <span className={styles.title}>{file.title}</span>
                      <span className={styles.code}>Mã tệp {file.id}</span>
                    </th>
                    <td>{ROLE_LABEL[file.role]}</td>
                    <td><Tag tone={STATE_TAG[file.state].tone}>{STATE_TAG[file.state].label}</Tag></td>
                    <td>{date(file.detectedAt)}</td>
                    <td>{file.recheckPending ? 'Đang chờ kiểm lại' : file.rechecked ? 'Rồi' : 'Chưa'}</td>
                    <td>
                      {file.resolution ? (
                        <>
                          {ACTION_LABEL[file.resolution.action]}
                          <span className={styles.reason}>{file.resolution.by ?? 'Không rõ người'}, {date(file.resolution.at)}. {file.resolution.reason}</span>
                        </>
                      ) : '—'}
                    </td>
                    <td><FailureActions file={file} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(cursor || next) && (
          <nav className={styles.pager} aria-label="Phân trang">
            {cursor && <a className="button" href={link(state)}>Về trang đầu</a>}
            {next && <a className="button" href={link(state, next)}>Trang sau</a>}
          </nav>
        )}
      </section>

      <section aria-labelledby="cai-dat" className="panel">
        <h2 id="cai-dat">Cài đặt kiểm</h2>
        <p className="hint">Việc kiểm đọc luồng, một tệp mỗi lúc, và nghỉ để không vượt trần tốc độ, nên không tranh băng thông với bạn đọc.</p>
        <SettingsForm settings={summary.settings} />
      </section>
    </ReportPage>
  );
}
