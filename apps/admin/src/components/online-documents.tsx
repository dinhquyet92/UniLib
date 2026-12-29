'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { when } from '../lib/cataloging';
import { BASES, dmy, type OnlineDocument, type OnlineSection, processingNotes, shiftDay, sizeOf, type Upload, whoReads } from '../lib/online';
import { explain, type Problem, send } from '../lib/send';
import { checkFile, transfer } from '../lib/transfer';
import { Field } from './field';
import { draftOf, type PolicyDraft, PolicyFields, toPolicy } from './policy-fields';
import { RightsFields } from './rights-fields';

const WORKING = ['queued', 'scanning', 'storing'];
/** Lượt đang gửi từ chính thẻ này. trouble: đã ngừng gửi, chờ bấm gửi tiếp. */
interface Job { readonly file: File; readonly sent: number; readonly trouble?: string }

export function OnlineDocuments({ recordId, published, section: initial }: { recordId: string; published: boolean; section: OnlineSection }) {
  const router = useRouter();
  const [section, setSection] = useState(initial);
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [dialog, setDialog] = useState<{ kind: 'policy' | 'version'; document: OnlineDocument } | null>(null);
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null);
  const [adding, setAdding] = useState(0); // đổi số thì biểu mẫu thêm mới được làm lại từ đầu
  const latest = useRef(initial);
  const turn = useRef(0); // câu trả lời của lần hỏi cũ không được đè lên thay đổi mới hơn
  const running = useRef(new Map<string, AbortController>());

  const adopt = useCallback((next: OnlineSection) => {
    const old = latest.current;
    turn.current++;
    latest.current = next;
    setSection(next);
    const versionOf = ({ documents }: OnlineSection, id: string) => documents.find((document) => document.id === id)?.versions[0]?.version ?? 0;
    const done = old.uploads.filter(({ id, objectId }) => !next.uploads.some((upload) => upload.id === id) && versionOf(next, objectId) > versionOf(old, objectId));
    if (done.length) setMessage({ text: `Đã quét sạch và đưa vào kho: ${done.map(({ label, fileName }) => label || fileName).join(', ')}.`, good: true });
    return old.uploads.some(({ id, state }) => WORKING.includes(state) && !next.uploads.some((upload) => upload.id === id && WORKING.includes(upload.state)));
  }, []);
  useEffect(() => void adopt(initial), [adopt, initial]);
  const merge = (upload: Upload) => {
    const uploads = latest.current.uploads.filter(({ id }) => id !== upload.id);
    adopt({ ...latest.current, uploads: ['done', 'cancelled'].includes(upload.state) ? uploads : [...uploads, upload] });
  };
  const reload = useCallback(async () => {
    const mine = turn.current;
    const sent = await send<OnlineSection>('GET', `records/${recordId}/online`);
    if (sent.ok && mine === turn.current && adopt(sent.data)) router.refresh(); // có lượt vừa xong: lịch sử cũng đổi
  }, [adopt, recordId, router]);

  // Hỏi lại trong lúc còn tệp đang quét, kể cả của đồng nghiệp hay của lần mở trang trước.
  const waiting = section.uploads.some(({ state, id }) => WORKING.includes(state) || (state === 'receiving' && !jobs[id]));
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const next = () => (timer = setTimeout(async () => {
      if (!document.hidden) await reload();
      if (!stopped) next();
    }, 2_000));
    next();
    return () => ((stopped = true), clearTimeout(timer));
  }, [waiting, reload]);

  // Rời trang khi đang gửi: hỏi lại; nếu vẫn rời thì huỷ ngay, không để lượt dở nằm chờ hết hạn.
  const sending = Object.keys(jobs).length > 0;
  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const leave = () => {
      for (const [id, controller] of running.current) {
        controller.abort();
        void fetch(`/api/bien-muc/uploads/${id}/cancel`, { method: 'POST', headers: { 'x-unilib': '1' }, keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', leave);
    };
  }, [sending]);
  // Thả tệp trượt ra ngoài khung thì trình duyệt mở tệp đó và mất hết những gì đang nhập.
  useEffect(() => {
    const ignore = (event: DragEvent) => event.dataTransfer?.types.includes('Files') && event.preventDefault();
    window.addEventListener('dragover', ignore);
    window.addEventListener('drop', ignore);
    return () => (window.removeEventListener('dragover', ignore), window.removeEventListener('drop', ignore));
  }, []);

  const drop = (id: string) => {
    running.current.delete(id);
    setJobs(({ [id]: _, ...rest }) => rest);
  };
  async function run(upload: Upload, file: File) {
    const { id } = upload;
    const controller = new AbortController();
    running.current.set(id, controller);
    setMessage(null);
    setJobs((old) => ({ ...old, [id]: { file, sent: upload.received * upload.partSize } }));
    merge(upload);
    const outcome = await transfer(upload, file, controller.signal, (sent) => setJobs((old) => (old[id] ? { ...old, [id]: { file, sent } } : old)));
    if (outcome === 'aborted') return;
    if ('upload' in outcome) {
      drop(id);
      merge(outcome.upload);
    } else if (outcome.problem.code === 'stopped' || outcome.problem.status === 404) {
      drop(id);
      setMessage({ text: explain(outcome.problem), good: false });
      void reload();
    } else setJobs((old) => (old[id] ? { ...old, [id]: { ...old[id], trouble: transferProblem(outcome.problem) } } : old));
  }
  async function cancel({ id }: Upload) {
    running.current.get(id)?.abort();
    drop(id);
    const sent = await send<Upload>('POST', `uploads/${id}/cancel`);
    if (sent.ok) merge(sent.data);
    else setMessage({ text: explain(sent.problem), good: false });
    if (!sent.ok) void reload();
  }
  async function resume(upload: Upload) {
    const job = jobs[upload.id];
    if (job) return run(latest.current.uploads.find(({ id }) => id === upload.id) ?? upload, job.file);
    const sent = await send<Upload>('POST', `uploads/${upload.id}/retry`);
    if (sent.ok) merge(sent.data);
    else setMessage({ text: explain(sent.problem), good: false });
  }
  async function stop(document: OnlineDocument) {
    if (!window.confirm(`Ngừng cho đọc “${document.label}”? Người đang đọc cũng phải dừng ngay. Có thể mở lại bất cứ lúc nào.`)) return;
    const sent = await send<OnlineSection>('POST', `digital-objects/${document.id}/close`);
    if (sent.ok) saved(sent.data, `Đã ngừng cho đọc “${document.label}”.`);
    else setMessage({ text: explain(sent.problem), good: false });
  }
  function saved(next: OnlineSection, text: string) {
    adopt(next);
    setDialog(null);
    setMessage({ text, good: true });
    router.refresh();
  }

  const { documents, uploads, editable } = section;
  return (
    <section className="panel" aria-labelledby="doc-online">
      <h2 id="doc-online">Bản đọc online{documents.length > 0 && ` (${documents.length})`}</h2>
      {documents.length === 0 && uploads.length === 0 && <p className="muted">Chưa có tệp nào cho bạn đọc đọc online.</p>}
      {documents.length > 0 && (
        <ul className="online">
          {documents.map((document) => (
            <Document key={document.id} document={document} section={section} published={published}>
              {editable && (
                <div className="row-buttons">
                  <button type="button" aria-label={`Đổi quyền đọc của ${document.label}`} onClick={() => setDialog({ kind: 'policy', document })}>Đổi quyền đọc</button>
                  <button type="button" aria-label={`Tải phiên bản mới của ${document.label}`} onClick={() => setDialog({ kind: 'version', document })}>Tải phiên bản mới</button>
                  {document.policy.settings && document.policy.settings.level !== 'closed' && (
                    <button type="button" aria-label={`Ngừng cho đọc ${document.label}`} onClick={() => void stop(document)}>Ngừng cho đọc</button>
                  )}
                </div>
              )}
            </Document>
          ))}
        </ul>
      )}
      {uploads.length > 0 && (
        <ul className="online" aria-label="Tệp đang xử lý">
          {uploads.map((upload) => (
            <UploadRow key={upload.id} upload={upload} job={jobs[upload.id]} editable={editable} onCancel={() => void cancel(upload)} onRetry={() => void resume(upload)} />
          ))}
        </ul>
      )}
      <p role="status" className={message?.good ? 'good' : 'bad'}>{message?.text}</p>
      {editable
        ? <AddDocument key={adding} recordId={recordId} section={section} published={published} startOpen={adding === 0 && !documents.length && !uploads.length}
            onBegin={(upload, file) => { setAdding(adding + 1); void run(upload, file); }} />
        : <p className="muted">Bản đọc online dùng chung cho cả trường, nên chỉ người phụ trách biên mục toàn trường mới thêm hoặc đổi được.</p>}
      {dialog?.kind === 'policy' && (
        <PolicyDialog recordId={recordId} document={dialog.document} section={section} published={published} onClose={() => setDialog(null)}
          onSaved={(next) => saved(next, 'Đã lưu quyền đọc.')} onStale={() => { setDialog(null); void reload(); }} />
      )}
      {dialog?.kind === 'version' && (
        <VersionDialog document={dialog.document} maxBytes={section.maxBytes} onClose={() => setDialog(null)}
          onBegin={(upload, file) => { setDialog(null); void run(upload, file); }} />
      )}
    </section>
  );
}

const transferProblem = (problem: Problem) => {
  if (problem.status === 0) return 'Mất kết nối. Phần đã gửi vẫn còn, bấm gửi tiếp khi có mạng.';
  if (problem.status === 401) return 'Phiên làm việc đã hết. Mở trang này ở một thẻ khác, đăng nhập lại, rồi quay về đây bấm gửi tiếp.';
  return problem.status >= 500 ? 'Máy chủ đang gặp lỗi. Phần đã gửi vẫn còn, bấm gửi tiếp sau ít phút.' : explain(problem);
};

function Document({ document: { label, versions, policy }, section, published, children }: {
  document: OnlineDocument; section: OnlineSection; published: boolean; children: ReactNode;
}) {
  const [now, ...older] = versions;
  const { settings, courses, status } = policy;
  const who = now ? whoReads(settings, { ...section, published, courses }) : { open: false, text: 'Không ai đọc được: chưa có tệp nào quét sạch.' };
  const open = status === 'ok' && who.open;
  const notes = processingNotes(now?.processing ?? null);
  return (
    <li>
      <div className="online-head"><h3>{label}</h3><span className={`tag ${open ? 'public' : 'withdrawn'}`}>{open ? 'Đang cho đọc' : 'Không ai đọc được'}</span></div>
      <p>{who.text}</p>
      {now && <p className="muted">Phiên bản {now.version}, {now.pages !== null && `${now.pages} trang, `}{sizeOf(now.size)}, tải lên {when(now.createdAt)}</p>}
      {settings && (
        <p className="muted">
          {BASES[settings.basis] ?? settings.basis}: {settings.licenceName}. Hiệu lực từ {dmy(settings.validFrom)}{settings.validUntil ? ` đến hết ${dmy(shiftDay(settings.validUntil, -1))}` : ', không thời hạn'}.
        </p>
      )}
      {settings?.allowAi && <p className="muted">Giấy phép cho phép trợ lý AI dùng nội dung.</p>}
      {settings?.offlineAllowed && <p className="muted">Bạn đọc được lưu đệm mã hoá trên máy để đọc offline.</p>}
      {notes.info.map((text) => <p key={text} className="muted">{text}</p>)}
      {notes.warning && <p className="notice">{notes.warning}</p>}
      {now?.hasText === false && !now.processing?.ocrProblem && (
        <p className="notice">Tệp này chỉ có ảnh chụp trang, không có chữ. Bạn đọc không tìm được trong tài liệu và người khiếm thị không nghe đọc được. Nên thay bằng bản đã nhận dạng chữ (OCR).</p>
      )}
      {older.length > 0 && (
        <details>
          <summary>{older.length} phiên bản cũ</summary>
          <ul>{older.map(({ version, pages, size, createdAt }) => <li key={version}>Phiên bản {version}, {pages !== null && `${pages} trang, `}{sizeOf(size)}, tải lên {when(createdAt)}</li>)}</ul>
        </details>
      )}
      {children}
    </li>
  );
}

const STEPS: Partial<Record<Upload['state'], string>> = {
  queued: 'Đã nhận đủ tệp, đang chờ quét virus.', scanning: 'Đang quét virus, làm sạch tệp và nhận dạng chữ nếu là bản quét. Bản quét dài có thể mất vài phút.', storing: 'Tệp sạch, đang cất vào kho.',
};
const SLOW_MS = 5 * 60_000;

function UploadRow({ upload, job, editable, onCancel, onRetry }: { upload: Upload; job?: Job; editable: boolean; onCancel: () => void; onRetry: () => void }) {
  const { state, problem, fileName, label, isNew, size, by, mine, cancellable } = upload;
  const failed = ['rejected', 'infected', 'failed'].includes(state);
  const percent = job ? Math.min(100, Math.floor((job.sent / size) * 100)) : 0;
  const slow = state === 'queued' && Date.now() - Date.parse(upload.updatedAt) > SLOW_MS;
  return (
    <li>
      <div className="online-head">
        <h3>{label || fileName}</h3>
        <span className={`tag ${failed || job?.trouble ? 'error' : 'staff'}`}>{failed ? 'Không nhận tệp' : job?.trouble ? 'Đang dừng' : job ? 'Đang gửi' : 'Đang xử lý'}</span>
      </div>
      <p className="muted">{isNew ? 'Tệp' : 'Phiên bản mới, tệp'} {fileName}, {sizeOf(size)}{!mine && by && `, do ${by} tải lên`}</p>
      {job && !job.trouble && (
        <div className="progress">
          <progress max={100} value={percent} aria-label={`Đang gửi ${fileName}`} />
          <span aria-hidden="true">{percent}%</span>
        </div>
      )}
      <div role="status">
        {job?.trouble ? <p className="error">{job.trouble}</p>
          : job ? <p>Đang gửi tệp. Đừng đóng trang này cho tới khi gửi xong.</p>
          : failed ? <p className="error">{sentence(problem ?? 'Không xử lý được tệp')}</p>
          : state === 'receiving' ? <p>Đang nhận tệp từ một thẻ hoặc một máy khác. Nếu đã bỏ dở thì tự huỷ sau 1 giờ.</p>
          : <p>{problem ? sentence(problem) : STEPS[state]} {slow ? 'Lâu hơn bình thường, hãy báo kỹ thuật nếu vẫn không xong.' : 'Có thể đóng trang này, máy chủ vẫn làm tiếp.'}</p>}
      </div>
      {editable && (
        <div className="row-buttons">
          {job?.trouble && <button type="button" className="main" onClick={onRetry}>Gửi tiếp</button>}
          {state === 'failed' && <button type="button" className="main" onClick={onRetry}>Thử lại</button>}
          {(failed || cancellable) && <button type="button" aria-label={failed ? `Cất lời báo về ${fileName}` : `Huỷ tải ${fileName}`} onClick={onCancel}>{failed ? 'Cất lời báo' : 'Huỷ'}</button>}
        </div>
      )}
    </li>
  );
}
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Chọn hoặc kéo thả một tệp PDF. */
function FilePicker({ id, file, error, maxBytes, onPick }: {
  id: string; file: File | null; error?: string; maxBytes: number; onPick: (file: File | null, error?: string) => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function pick(files: FileList | null) {
    const [first] = files ?? [];
    if (!first) return;
    if (files && files.length > 1) return onPick(null, 'Mỗi lần chỉ tải một tệp. Hãy chọn lại một tệp.');
    const problem = await checkFile(first, maxBytes);
    onPick(problem ? null : first, problem ? `${first.name}: ${problem}` : undefined);
  }
  return (
    <div className={`drop${over ? ' over' : ''}`}
      onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(event) => { event.preventDefault(); setOver(false); if (input.current) input.current.value = ''; void pick(event.dataTransfer.files); }}>
      <Field id={id} label="Tệp PDF" error={error} hint={`Kéo thả tệp vào khung này cũng được. Tối đa ${maxBytes / 1024 / 1024} MB.`}>
        {(aria) => <input {...aria} ref={input} type="file" accept=".pdf,application/pdf" onChange={(event) => void pick(event.target.files)} />}
      </Field>
      {file && <p className="picked" role="status">Đã chọn: <strong>{file.name}</strong>, {sizeOf(file.size)}</p>}
    </div>
  );
}

/** Đưa con trỏ tới mục sai đầu tiên mỗi khi có lỗi mới. */
function useErrors() {
  const form = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    if (problem?.fields) form.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus();
  }, [problem]);
  return { form, problem, setProblem, errors: problem?.fields ?? {} };
}

function AddDocument({ recordId, section, published, startOpen, onBegin }: {
  recordId: string; section: OnlineSection; published: boolean; startOpen: boolean; onBegin: (upload: Upload, file: File) => void;
}) {
  const [open] = useState(startOpen);
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState('Toàn văn');
  const [draft, setDraft] = useState<PolicyDraft>(() => draftOf(null, section.today));
  const [busy, setBusy] = useState(false);
  const { form, problem, setProblem, errors } = useErrors();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!file) return setProblem({ status: 422, fields: { file: errors.file ?? 'Hãy chọn tệp PDF' } });
    setBusy(true);
    const sent = await send<Upload>('POST', `records/${recordId}/uploads`, { fileName: file.name, size: file.size, label, policy: toPolicy(draft, null) });
    setBusy(false);
    if (sent.ok) onBegin(sent.data, file);
    else setProblem(sent.problem);
  }
  return (
    <details open={open}>
      <summary>Thêm bản đọc online</summary>
      <form ref={form} onSubmit={submit} noValidate>
        <FilePicker id="tep-pdf" file={file} error={errors.file} maxBytes={section.maxBytes}
          onPick={(next, error) => { setFile(next); setProblem(error ? { status: 422, fields: { file: error } } : null); }} />
        <Field id="ten-tep" label="Tên hiện cho bạn đọc" error={errors.label} hint="Ví dụ: Toàn văn, Tập 1, Phụ lục.">
          {(aria) => <input {...aria} value={label} maxLength={100} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        <PolicyFields prefix="moi" recordId={recordId} draft={draft} saved={null} errors={errors} section={section} published={published} onChange={(change) => setDraft({ ...draft, ...change })} />
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <button className="main" type="submit" disabled={busy}>Tải lên</button>
      </form>
    </details>
  );
}

function PolicyDialog({ recordId, document: { id, label: oldLabel, policy }, section, published, onClose, onSaved, onStale }: {
  recordId: string; document: OnlineDocument; section: OnlineSection; published: boolean; onClose: () => void; onSaved: (next: OnlineSection) => void; onStale: () => void;
}) {
  const [label, setLabel] = useState(oldLabel);
  const [draft, setDraft] = useState(() => draftOf(policy.settings, section.today));
  const [busy, setBusy] = useState(false);
  const { form, problem, setProblem, errors } = useErrors();
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const sent = await send<OnlineSection>('PUT', `digital-objects/${id}/policy`, { version: policy.version, oldLabel, label, policy: toPolicy(draft, policy.settings) });
    setBusy(false);
    if (sent.ok) onSaved(sent.data);
    else setProblem(sent.problem);
  }
  return (
    <Dialog title={`Quyền đọc của “${oldLabel}”`} onClose={onClose}>
      {(close) => (
        <form ref={form} onSubmit={save} noValidate>
          <Field id="doi-ten" label="Tên hiện cho bạn đọc" error={errors.label}>
            {(aria) => <input {...aria} value={label} maxLength={100} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <PolicyFields prefix="doi" recordId={recordId} draft={draft} saved={policy.settings} errors={errors} section={section} published={published} courses={policy.courses}
            onChange={(change) => setDraft({ ...draft, ...change })} />
          <p className="hint">Người đang đọc theo quyền mới ngay. Ai không còn đủ điều kiện sẽ phải dừng.</p>
          <RightsFields objectId={id} prefix="doi" />
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            {problem?.code === 'conflict'
              ? <button type="button" className="main" onClick={onStale}>Tải lại bản mới nhất</button>
              : <button type="submit" className="main" disabled={busy}>Lưu quyền đọc</button>}
            <button type="button" onClick={close}>Thôi</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function VersionDialog({ document: { id, label }, maxBytes, onClose, onBegin }: {
  document: OnlineDocument; maxBytes: number; onClose: () => void; onBegin: (upload: Upload, file: File) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const { form, problem, setProblem, errors } = useErrors();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!file) return setProblem({ status: 422, fields: { file: errors.file ?? 'Hãy chọn tệp PDF' } });
    setBusy(true);
    const sent = await send<Upload>('POST', `digital-objects/${id}/uploads`, { fileName: file.name, size: file.size });
    setBusy(false);
    if (sent.ok) onBegin(sent.data, file);
    else setProblem(sent.problem);
  }
  return (
    <Dialog title={`Phiên bản mới của “${label}”`} onClose={onClose}>
      {(close) => (
        <form ref={form} onSubmit={submit} noValidate>
          <p>Quyền đọc giữ nguyên. Người đang đọc vẫn đọc bản cũ cho tới khi mở lại; người mở sau thấy bản mới.</p>
          <FilePicker id="tep-moi" file={file} error={errors.file} maxBytes={maxBytes}
            onPick={(next, error) => { setFile(next); setProblem(error ? { status: 422, fields: { file: error } } : null); }} />
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>Tải lên</button>
            <button type="button" onClick={close}>Thôi</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="wide" onClose={onClose} aria-labelledby="tieu-de-hop">
      <h2 id="tieu-de-hop">{title}</h2>
      {children(() => dialog.current?.close())}
    </dialog>
  );
}
