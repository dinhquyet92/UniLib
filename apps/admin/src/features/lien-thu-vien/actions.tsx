'use client';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { type Detail, nameOf, type Partner } from './types';
import { useAction, valuesOf } from './use-action';

type Act = 'approve' | 'ship' | 'receive' | 'return' | 'cancel';
type Ask = 'partnerId' | 'libraryId' | 'barcode' | 'dueAt' | 'reason';
interface Step { readonly act: Act; readonly label: string; readonly confirm: string; readonly asks: readonly Ask[] }

/** Việc làm được ở trạng thái hiện tại, và điều sẽ xảy ra. */
function stepsOf({ role, kind, state, partnerId, libraryId, barcode }: Detail): Step[] {
  const lender = role === 'lender';
  const loan = kind === 'loan';
  const item: Ask[] = lender && loan ? ['barcode'] : [];
  const due: Ask[] = loan ? ['dueAt'] : [];
  const cancel: Step = { act: 'cancel', label: 'Huỷ', confirm: lender ? 'Từ chối yêu cầu này? Không mở lại được.' : 'Huỷ yêu cầu này? Bạn đọc thấy lý do, và không mở lại được.', asks: ['reason'] };
  if (state === 'requested') {
    return [{
      act: 'approve', label: 'Duyệt', asks: [...(partnerId ? [] : ['partnerId' as const]), ...(libraryId ? [] : ['libraryId' as const]), ...item],
      confirm: !lender ? 'Ghi là đã gửi yêu cầu tới thư viện đối tác. Hệ thống không tự gửi thư: hãy dùng thư soạn sẵn ở dưới.'
        : loan ? 'Đồng ý cho mượn. Cuốn đã quét được giữ lại, quầy không cho bạn đọc mượn nữa.' : 'Đồng ý cung cấp bản sao.',
    }, cancel];
  }
  if (state === 'approved') {
    return [{
      act: 'ship', label: 'Đã gửi', asks: [...item, ...due],
      confirm: lender ? (barcode ? `Ghi là đã gửi cuốn ${barcode}. Gửi cuốn khác thì quét mã của cuốn đó.` : 'Ghi là đã gửi cho thư viện đối tác.') : 'Ghi là thư viện đối tác báo đã gửi.',
    }, cancel];
  }
  if (state === 'shipped') {
    return [{ act: 'receive', label: 'Đã nhận', asks: due, confirm: lender ? 'Ghi là thư viện đối tác báo đã nhận.' : 'Ghi là tài liệu đã tới quầy. Bạn đọc được báo tới nhận.' }];
  }
  if (state === 'received' && loan) {
    return [{ act: 'return', label: 'Đã trả', asks: [], confirm: lender ? 'Ghi là sách đã về. Bạn đọc mượn lại được cuốn này.' : 'Ghi là đã gửi trả thư viện đối tác.' }];
  }
  return [];
}

export function Actions({ request, partners }: { request: Detail; partners: Partner[] }) {
  const { busy, errors, message, clear, run } = useAction();
  const [open, setOpen] = useState<Act | null>(null);
  const steps = stepsOf(request);
  const step = steps.find(({ act }) => act === open);
  if (steps.length === 0) return null;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (step && await run('POST', `requests/${request.id}/${step.act}`, valuesOf(event.currentTarget))) setOpen(null);
  };
  const has = (ask: Ask) => step?.asks.includes(ask);
  const problem = message(step?.asks ?? []);
  return (
    <section aria-label="Việc cần làm">
      <div className="row-buttons">
        {steps.map(({ act, label }) => (
          <button key={act} type="button" className={act === 'cancel' ? undefined : 'main'} aria-expanded={open === act} onClick={() => { clear(); setOpen(open === act ? null : act); }}>{label}</button>
        ))}
      </div>
      {step && (
        <form key={step.act} onSubmit={submit} noValidate className="ill-act" aria-label={step.label}>
          <p>{step.confirm}</p>
          {has('partnerId') && (
            <Field id="ill-doi-tac" label="Thư viện đối tác" error={errors.partnerId}>
              {(aria) => (
                <select {...aria} name="partnerId" defaultValue="">
                  <option value="">Chọn thư viện</option>
                  {partners.filter(({ active }) => active).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              )}
            </Field>
          )}
          {has('libraryId') && (
            <Field id="ill-co-so" label="Cơ sở xử lý" hint="Bạn đọc nhận tài liệu ở cơ sở này." error={errors.libraryId}>
              {(aria) => (
                <select {...aria} name="libraryId" defaultValue={request.libraries.length === 1 ? request.libraries[0]?.id : ''}>
                  <option value="">Chọn cơ sở</option>
                  {request.libraries.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}
                </select>
              )}
            </Field>
          )}
          {has('barcode') && (
            <Field id="ill-ma-vach" label="Mã vạch cuốn cho mượn" hint={step.act === 'approve' ? 'Quét bây giờ để giữ cuốn, hoặc để trống và quét lúc gửi.' : undefined} error={errors.barcode}>
              {(aria) => <input {...aria} name="barcode" autoComplete="off" defaultValue={request.barcode ?? ''} />}
            </Field>
          )}
          {has('dueAt') && (
            <Field id="ill-han" label={request.role === 'lender' ? 'Hạn đối tác trả' : 'Hạn trả đối tác'} hint={request.dueAt ? 'Để trống thì giữ hạn đã ghi.' : 'Chưa biết thì để trống.'} error={errors.dueAt}>
              {(aria) => <input {...aria} name="dueAt" type="date" />}
            </Field>
          )}
          {has('reason') && (
            <Field id="ill-ly-do" label="Lý do" hint={request.role === 'borrower' ? 'Bạn đọc sẽ thấy lý do này. Tối đa 500 ký tự.' : 'Tối đa 500 ký tự.'} error={errors.reason}>
              {(aria) => <textarea {...aria} name="reason" rows={3} maxLength={500} />}
            </Field>
          )}
          {problem && <p className="bad" role="alert">{problem}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{step.act === 'cancel' ? 'Xác nhận huỷ' : `Xác nhận: ${step.label.toLowerCase()}`}</button>
            <button type="button" disabled={busy} onClick={() => { clear(); setOpen(null); }}>Thôi</button>
          </div>
        </form>
      )}
    </section>
  );
}

export function Fee({ request }: { request: Detail }) {
  const { busy, errors, message, run } = useAction();
  const [saved, setSaved] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaved(false);
    const { amount = '', note } = valuesOf(event.currentTarget);
    const digits = amount.replace(/[\s.]/g, '');
    setSaved(Boolean(await run('PUT', `requests/${request.id}/fee`, { amount: digits === '' ? null : /^\d+$/.test(digits) ? Number(digits) : digits, note })));
  };
  const problem = message(['amount', 'note']);
  return (
    <section aria-labelledby="ill-phi">
      <h2 id="ill-phi">Phí</h2>
      <p className="hint">Chỉ để ghi nhớ, không vào sổ phí của bạn đọc. Thu ngoài hệ thống.</p>
      <form onSubmit={submit} noValidate>
        <Field id="ill-so-tien" label="Số tiền (đồng)" error={errors.amount}>
          {(aria) => <input {...aria} name="amount" inputMode="numeric" autoComplete="off" defaultValue={request.feeAmount?.toLocaleString('vi') ?? ''} />}
        </Field>
        <Field id="ill-phi-ghi-chu" label="Ghi chú phí" error={errors.note}>
          {(aria) => <input {...aria} name="note" maxLength={500} autoComplete="off" defaultValue={request.feeNote ?? ''} />}
        </Field>
        {problem && <p className="bad" role="alert">{problem}</p>}
        <p role="status" className="good">{saved && 'Đã lưu phí.'}</p>
        <button type="submit" disabled={busy}>Lưu phí</button>
      </form>
    </section>
  );
}

/** Thư soạn sẵn: thủ thư chép sang hộp thư của mình rồi tự gửi. */
export function Letter({ letter }: { letter: { to: string | null; subject: string; body: string } }) {
  const [said, setSaid] = useState('');
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid(`Đã chép ${what}.`);
    } catch {
      setSaid('Trình duyệt không cho chép tự động. Hãy chọn nội dung trong ô rồi chép.');
    }
  };
  return (
    <details>
      <summary>Soạn thư</summary>
      <p className="hint">Hệ thống không tự gửi thư. {letter.to ? `Gửi tới ${letter.to}.` : 'Đối tác chưa có địa chỉ email.'}</p>
      <Field id="ill-thu-tieu-de" label="Tiêu đề">{(aria) => <input {...aria} readOnly value={letter.subject} />}</Field>
      <Field id="ill-thu" label="Nội dung">{(aria) => <textarea {...aria} readOnly rows={14} value={letter.body} />}</Field>
      <div className="row-buttons">
        <button type="button" onClick={() => copy(letter.body, 'nội dung thư')}>Chép nội dung</button>
        <button type="button" onClick={() => copy(letter.subject, 'tiêu đề')}>Chép tiêu đề</button>
      </div>
      <p role="status">{said}</p>
    </details>
  );
}

export const PrintSlip = () => <button type="button" onClick={() => window.print()}>In phiếu</button>;
