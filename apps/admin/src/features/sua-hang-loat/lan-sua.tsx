'use client';
import { DescriptionList, DetailPage, EmptyState, Notice, Stepper, Tag, Tile, Tiles } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, type Problem, sendTo } from '../../lib/send';
import { describeOperation, fieldLabel, showValue } from './mo-ta';
import styles from './sua-hang-loat.module.css';
import { type Collection, type Options, PROBLEM_LABELS, type Preview, type Run, STATES } from './types';

const BASE = '/bien-muc/hang-loat';
const POLL_MS = 2000;

/** Trang của một lượt sửa: xem trước, áp dụng, tiến độ, kết quả, hoàn tác. Mỗi trạng thái của lượt là một khối riêng. */
export function LanSua({ initial, options }: { initial: Run; options: Options }) {
  const router = useRouter();
  const collections = options.collections ?? [];
  const limits = options.limits ?? { records: 5000, oaiWarning: 1000, previewRows: 200, undoDays: 30 };
  const [run, setRun] = useState(initial);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirm, setConfirm] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const loadPreview = useCallback(async (page: number) => {
    setBusy(true);
    setProblem(null);
    const reply = await sendTo<Preview>('sua-hang-loat', 'POST', `${run.id}/preview`, { page });
    setBusy(false);
    if (reply.ok) {
      setPreview(reply.data);
      if (page === 1) setRun((now) => ({ ...now, state: 'previewed', preview: reply.data.counts }));
    } else setProblem(reply.problem);
  }, [run.id]);

  const reload = useCallback(async () => {
    const reply = await sendTo<Run>('sua-hang-loat', 'GET', run.id);
    if (reply.ok) setRun(reply.data);
    return reply.ok ? reply.data : null;
  }, [run.id]);

  // Vừa vào lượt chưa áp dụng: tính bản xem trước ngay (cũng chốt ngày sửa cuối của từng biểu ghi để dò xung đột).
  useEffect(() => {
    if (initial.state === 'draft' || initial.state === 'previewed') void loadPreview(1);
  }, [initial.state, loadPreview]);

  // Đang chạy nền thì hỏi tiến độ; xong thì tải lại trang để lấy kết quả đầy đủ.
  const working = run.state === 'applying' || run.state === 'undoing';
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(async () => {
      const next = await reload();
      if (next && next.state !== 'applying' && next.state !== 'undoing') router.refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [working, reload, router]);

  const act = async (path: string, body?: object) => {
    setBusy(true);
    setProblem(null);
    const reply = await sendTo<Run>('sua-hang-loat', 'POST', `${run.id}/${path}`, body ?? {});
    setBusy(false);
    if (reply.ok) setRun(reply.data);
    else setProblem(reply.problem);
  };

  const [stateLabel, tone] = STATES[run.state];
  const step = run.state === 'draft' || run.state === 'previewed' ? 1 : working ? 2 : 3;
  const changed = run.preview?.changed ?? 0;
  const mustAcknowledge = changed > limits.oaiWarning;
  const typed = confirm.replace(/[.,\s]/g, '') === String(changed) && changed > 0;
  const fields = problem?.fields ?? {};

  return (
    <DetailPage
      title={`Lượt sửa ngày ${when(run.createdAt)}`}
      crumbs={[{ label: 'Kho tài liệu' }, { label: 'Sửa metadata hàng loạt', href: BASE }, { label: 'Lượt sửa' }]}
      status={<Tag tone={tone}>{stateLabel}</Tag>}
      aside={(
        <>
          <DescriptionList items={[
            ['Người làm', run.createdBy ?? 'Không rõ'],
            ['Đã chọn', `${run.total.toLocaleString('vi')} biểu ghi${run.selection.by === 'list' && run.selection.unmatched ? `, ${run.selection.unmatched} mã không khớp` : ''}`],
            ['Cách chọn', run.selection.by === 'list' ? 'Danh sách mã dán vào' : `Bộ lọc${run.selection.q ? ` “${run.selection.q}”` : ''}`],
            ['Hoàn tác đến', run.undoUntil ? when(run.undoUntil) : 'Sau khi áp dụng xong'],
          ]}
          />
          <h2>Việc đã chọn</h2>
          <ul className={styles.sum}>
            {run.operations.map((op, at) => <li key={at}>{describeOperation(op, collections)}</li>)}
          </ul>
          <p><a href={BASE}>Về danh sách các lượt</a></p>
        </>
      )}
    >
      <Stepper
        label="Các bước"
        steps={[
          { label: 'Chọn và đặt việc', state: 'done' },
          { label: 'Xem trước', state: step === 1 ? 'now' : 'done' },
          { label: 'Áp dụng', state: step === 2 ? 'now' : step > 2 ? 'done' : 'todo' },
          { label: 'Kết quả', state: step === 3 ? 'now' : 'todo' },
        ]}
      />
      {problem && !fields.confirm && !fields.acknowledgeOai && (
        <Notice tone="bad">
          {explain(problem)}{' '}
          <button type="button" onClick={() => void (run.state === 'draft' || run.state === 'previewed' ? loadPreview(1) : reload())}>Thử lại</button>
        </Notice>
      )}

      {(run.state === 'draft' || run.state === 'previewed') && (
        <Review
          preview={preview} busy={busy} collections={collections} run={run} limits={limits}
          onPage={(page) => void loadPreview(page)}
          confirm={confirm} setConfirm={setConfirm} acknowledged={acknowledged} setAcknowledged={setAcknowledged}
          mustAcknowledge={mustAcknowledge} typed={typed} fields={fields}
          onApply={() => void act('apply', { confirm: changed, ...(mustAcknowledge && { acknowledgeOai: acknowledged }) })}
        />
      )}

      {working && <Progress run={run} />}

      {(run.state === 'applied' || run.state === 'undone') && (
        <Result
          run={run} busy={busy} limits={limits}
          onUndo={() => {
            if (window.confirm(`Hoàn tác lượt này? ${run.counts.applied.toLocaleString('vi')} biểu ghi sẽ trở về giá trị cũ ở các trường đã sửa. Biểu ghi đã được sửa tiếp sau đó sẽ giữ nguyên và được liệt kê. Hệ thống LMS sẽ kéo lại các biểu ghi này qua OAI-PMH.`)) void act('undo');
          }}
        />
      )}
    </DetailPage>
  );
}

function Review({ preview, busy, collections, run, limits, onPage, confirm, setConfirm, acknowledged, setAcknowledged, mustAcknowledge, typed, fields, onApply }: {
  preview: Preview | null; busy: boolean; collections: readonly Collection[]; run: Run; limits: NonNullable<Options['limits']>;
  onPage: (page: number) => void; confirm: string; setConfirm: (value: string) => void; acknowledged: boolean; setAcknowledged: (value: boolean) => void;
  mustAcknowledge: boolean; typed: boolean; fields: Record<string, string>; onApply: () => void;
}) {
  if (!preview) {
    return <p role="status" aria-busy="true">{busy ? 'Đang tính bản xem trước…' : 'Chưa có bản xem trước.'}</p>;
  }
  const { counts } = preview;
  return (
    <>
      <Tiles>
        <Tile value={counts.changed.toLocaleString('vi')} label="Sẽ sửa" tone={counts.changed ? 'info' : undefined} />
        <Tile value={counts.unchanged.toLocaleString('vi')} label="Không đổi" hint="đã đúng như mong muốn" />
        <Tile value={counts.errors.toLocaleString('vi')} label="Bỏ qua vì lỗi" tone={counts.errors ? 'bad' : undefined} hint={counts.errors ? 'xem lý do ở bảng' : undefined} />
        <Tile value={counts.total.toLocaleString('vi')} label="Đã chọn" />
      </Tiles>

      {counts.changed === 0 && counts.errors === 0 ? (
        <EmptyState title="Không có biểu ghi nào cần sửa" action={<a className="ul-btn" href={BASE}>Chọn lại</a>}>
          Mọi biểu ghi đã chọn đã có đúng giá trị này. Hãy đổi việc hoặc chọn biểu ghi khác.
        </EmptyState>
      ) : (
        <div className={styles.table}>
          <table>
            <caption>Xem trước: {Math.min(preview.shownMax, counts.changed + counts.errors).toLocaleString('vi')} dòng đầu</caption>
            <thead><tr><th scope="col">Biểu ghi</th><th scope="col">Trước</th><th scope="col">Sau</th></tr></thead>
            <tbody>
              {preview.rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row"><a href={`/bien-muc/${row.id}`}>{row.title || row.id}</a></th>
                  {row.status === 'error' ? (
                    <td colSpan={2}><Tag tone="bad">Bỏ qua</Tag> {row.message}</td>
                  ) : (
                    <>
                      <td className={styles.before}>
                        {Object.entries(row.changes).map(([field, { from }]) => <span key={field}><span className={styles['field-name']}>{fieldLabel(field)}</span>{showValue(field, from, collections)}</span>)}
                      </td>
                      <td>
                        {Object.entries(row.changes).map(([field, { to }]) => <span key={field}><span className={styles['field-name']}>{fieldLabel(field)}</span>{showValue(field, to, collections)}</span>)}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {preview.pages > 1 && (
            <nav className="ul-pager" aria-label="Trang xem trước">
              <span>Trang {preview.page} trên {preview.pages}. Chỉ xem được {preview.shownMax} dòng đầu, nhưng áp dụng cho cả {counts.changed.toLocaleString('vi')} biểu ghi.</span>
              <span className="ul-actions">
                <button type="button" disabled={busy || preview.page <= 1} onClick={() => onPage(preview.page - 1)}>Trước</button>
                <button type="button" disabled={busy || preview.page >= preview.pages} onClick={() => onPage(preview.page + 1)}>Sau</button>
              </span>
            </nav>
          )}
        </div>
      )}

      {counts.changed > 0 && (
        <section aria-labelledby="ap-dung" className="ul-form">
          <h2 id="ap-dung">Áp dụng</h2>
          {mustAcknowledge && (
            <Notice tone="warn">
              Lượt này sửa hơn {limits.oaiWarning.toLocaleString('vi')} biểu ghi. Mỗi biểu ghi sửa xong có ngày cập nhật mới, nên hệ thống LMS sẽ kéo lại
              từng biểu ghi qua OAI-PMH trong lần thu thập kế tiếp. Nên làm ngoài giờ cao điểm và báo trước cho bên quản LMS.
            </Notice>
          )}
          {mustAcknowledge && (
            <>
              <label className={styles.choice}>
                <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} aria-describedby={fields.acknowledgeOai ? 'oai-loi' : undefined} />
                Tôi đã biết LMS sẽ kéo lại các biểu ghi này
              </label>
              {fields.acknowledgeOai && <p className="error" id="oai-loi">{fields.acknowledgeOai}</p>}
            </>
          )}
          <Field id="xac-nhan" label={`Gõ số biểu ghi sẽ sửa (${counts.changed.toLocaleString('vi')}) để xác nhận`} hint="Việc áp dụng chạy nền, theo từng lô 200 biểu ghi. Biểu ghi bị người khác sửa giữa chừng sẽ được bỏ qua, không bị ghi đè." error={fields.confirm}>
            {(aria) => <input {...aria} className={styles.confirm} inputMode="numeric" autoComplete="off" value={confirm} onChange={(event) => setConfirm(event.target.value)} />}
          </Field>
          <div className="ul-actions">
            <button type="button" className="main" disabled={busy || !typed || (mustAcknowledge && !acknowledged)} onClick={onApply}>
              {busy ? 'Đang gửi…' : `Áp dụng cho ${counts.changed.toLocaleString('vi')} biểu ghi`}
            </button>
            <button type="button" disabled={busy} onClick={() => onPage(1)}>Tính lại bản xem trước</button>
            <a className="button" href={BASE}>Bỏ lượt này</a>
          </div>
        </section>
      )}
    </>
  );
}

function Progress({ run }: { run: Run }) {
  const undoing = run.state === 'undoing';
  const c = run.counts;
  const done = undoing ? c.undone + c.undo_conflict : c.applied + c.unchanged + c.conflict + c.error;
  const all = undoing ? c.applied + c.undone + c.undo_conflict : done + c.pending;
  return (
    <section aria-labelledby="tien-do" aria-live="polite">
      <h2 id="tien-do">{undoing ? 'Đang hoàn tác' : 'Đang áp dụng'}</h2>
      <p><progress className={styles.progress} max={Math.max(all, 1)} value={done} aria-label="Tiến độ" /></p>
      <p>Đã xử lý {done.toLocaleString('vi')} trên {all.toLocaleString('vi')} biểu ghi{!undoing && `; ${c.conflict.toLocaleString('vi')} xung đột, ${c.error.toLocaleString('vi')} lỗi`}.</p>
      <p>Trang này tự cập nhật. Bạn có thể đóng trang, việc vẫn chạy nền.</p>
    </section>
  );
}

function Result({ run, busy, limits, onUndo }: { run: Run; busy: boolean; limits: NonNullable<Options['limits']>; onUndo: () => void }) {
  const c = run.counts;
  const undone = run.state === 'undone';
  return (
    <>
      <Tiles>
        {undone ? (
          <>
            <Tile value={c.undone.toLocaleString('vi')} label="Đã hoàn tác" tone="ok" />
            <Tile value={c.undo_conflict.toLocaleString('vi')} label="Không hoàn tác được" tone={c.undo_conflict ? 'warn' : undefined} hint={c.undo_conflict ? 'giữ nguyên, xem danh sách' : undefined} />
          </>
        ) : (
          <>
            <Tile value={c.applied.toLocaleString('vi')} label="Đã sửa" tone="ok" />
            <Tile value={c.conflict.toLocaleString('vi')} label="Xung đột, bỏ qua" tone={c.conflict ? 'warn' : undefined} hint={c.conflict ? 'có người sửa giữa chừng' : undefined} />
            <Tile value={c.error.toLocaleString('vi')} label="Lỗi" tone={c.error ? 'bad' : undefined} />
            <Tile value={c.unchanged.toLocaleString('vi')} label="Không đổi" />
          </>
        )}
      </Tiles>

      {run.problems.length === 0 ? (
        <Notice tone="ok">{undone ? 'Đã trả mọi biểu ghi về giá trị cũ.' : 'Không có biểu ghi nào bị bỏ qua.'}</Notice>
      ) : (
        <div className={styles.table}>
          <table>
            <caption>Biểu ghi không được xử lý ({run.problems.length}{run.problems.length >= 200 ? ' dòng đầu' : ''})</caption>
            <thead><tr><th scope="col">Biểu ghi</th><th scope="col">Tình trạng</th><th scope="col">Lý do</th></tr></thead>
            <tbody>
              {run.problems.map((row) => (
                <tr key={row.id}>
                  <th scope="row"><a href={`/bien-muc/${row.id}`}>{row.title}</a></th>
                  <td><Tag tone={row.state === 'error' ? 'bad' : 'warn'}>{PROBLEM_LABELS[row.state] ?? row.state}</Tag></td>
                  <td>{row.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!undone && (
        <section aria-labelledby="hoan-tac">
          <h2 id="hoan-tac">Hoàn tác</h2>
          {run.canUndo ? (
            <>
              <p>Hoàn tác được đến {run.undoUntil ? when(run.undoUntil) : `${limits.undoDays} ngày sau khi áp dụng`}. Chỉ trả lại các trường đã sửa, và chỉ cho biểu ghi chưa bị sửa tiếp.</p>
              <button type="button" disabled={busy} onClick={onUndo}>Hoàn tác lượt này</button>
            </>
          ) : (
            <p>{c.applied === 0 ? 'Lượt này không sửa biểu ghi nào nên không có gì để hoàn tác.' : `Đã quá ${limits.undoDays} ngày kể từ lúc áp dụng, không hoàn tác được nữa.`}</p>
          )}
        </section>
      )}
    </>
  );
}
