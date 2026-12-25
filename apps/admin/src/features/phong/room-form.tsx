'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import { type Day, nameOf, type Room } from './types';

const blank = (libraryId: string) =>
  ({ libraryId, name: '', capacity: '1', features: '', openFrom: '07:00', openTo: '21:00', maxMinutes: '120', active: true });

/** Thêm phòng mới (room = null) hoặc sửa một phòng. */
export function RoomForm({ room, libraries }: { room: Room | null; libraries: Day['libraries'] }) {
  const router = useRouter();
  const [values, setValues] = useState(room
    ? { ...room, capacity: String(room.capacity), maxMinutes: String(room.maxMinutes), features: room.features.join(', ') }
    : blank(libraries[0]?.id ?? ''));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = room?.id ?? 'moi';

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage('');
    setProblem('');
    const body = { ...values, features: values.features.split(',') };
    const reply = await sendTo('phong', room ? 'PUT' : 'POST', room ? `manage/${room.id}` : 'manage', body);
    setBusy(false);
    if (!reply.ok) {
      setErrors(reply.problem.fields ?? {});
      return setProblem(explain(reply.problem));
    }
    if (!room) setValues(blank(values.libraryId));
    setMessage('Đã lưu phòng.');
    router.refresh();
  };
  const input = (key: 'name' | 'capacity' | 'features' | 'openFrom' | 'openTo' | 'maxMinutes', label: string, type = 'text', hint?: string) => (
    <Field id={`${prefix}-${key}`} label={label} hint={hint} error={errors[key]}>
      {(aria) => <input {...aria} type={type} step={type === 'time' ? 900 : undefined} value={values[key]}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })} />}
    </Field>
  );
  return (
    <form onSubmit={save} noValidate aria-label={room ? `Sửa ${room.name}` : 'Thêm phòng'}>
      <Field id={`${prefix}-libraryId`} label="Cơ sở" error={errors.libraryId}>
        {(aria) => (
          <select {...aria} value={values.libraryId} onChange={(e) => setValues({ ...values, libraryId: e.target.value })}>
            {libraries.map((l) => <option key={l.id} value={l.id}>{nameOf(l.name)}</option>)}
          </select>
        )}
      </Field>
      {input('name', 'Tên phòng hoặc chỗ ngồi')}
      {input('capacity', 'Sức chứa', 'number', 'Chỗ ngồi đơn thì ghi 1.')}
      {input('features', 'Tiện nghi', 'text', 'Cách nhau bằng dấu phẩy, ví dụ: máy chiếu, bảng trắng.')}
      {input('openFrom', 'Mở từ', 'time')}
      {input('openTo', 'Đến', 'time')}
      {input('maxMinutes', 'Số phút tối đa mỗi lượt', 'number')}
      <label><input type="checkbox" checked={values.active} onChange={(e) => setValues({ ...values, active: e.target.checked })} /> Đang cho đặt</label>
      <p><button type="submit" className="main" disabled={busy}>{room ? 'Lưu thay đổi' : 'Thêm phòng'}</button></p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
    </form>
  );
}
