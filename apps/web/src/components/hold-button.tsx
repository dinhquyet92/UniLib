import './circulation.css';
import { me } from '../lib/auth';
import { holdOptions, myCirculation, OUTCOMES } from '../lib/circulation';

const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

/**
 * Nút "Đặt trước" ở trang tài liệu: chỉ hiện khi có cơ sở mọi bản đều đang được mượn hay giữ.
 * Biểu mẫu thường, chạy cả khi trình duyệt tắt JavaScript.
 */
export async function HoldButton({ instanceId, back, outcome }: { instanceId: string; back: string; outcome?: string }) {
  const options = (await holdOptions(instanceId)).filter(({ canHold }) => canHold);
  const message = outcome ? OUTCOMES[outcome] : undefined;
  if (!options.length && !message) return null;
  const user = options.length ? await me() : null;
  const mine = user?.kind === 'member' ? await myCirculation() : null;
  const held = mine?.holds.find((hold) => hold.instanceId === instanceId);
  const borrowed = mine?.loans.some((loan) => loan.instanceId === instanceId);
  return (
    <div className="hold">
      {message && <p className="notice" role="status">{message}</p>}
      {options.length > 0 && (held || borrowed ? (
        !message && <p className="muted">{borrowed ? 'Bạn đang mượn tài liệu này.' : 'Bạn đã đặt trước tài liệu này. Xem hàng chờ ở trang Tài khoản.'}</p>
      ) : user?.kind === 'member' ? (
        <form action="/api/muon/dat-truoc" method="post" className="hold-form">
          <input type="hidden" name="id" value={instanceId} />
          <input type="hidden" name="ve" value={back} />
          {options.length === 1 ? (
            <input type="hidden" name="coSo" value={options[0]!.id} />
          ) : (
            <label>
              Nhận tại{' '}
              <select name="coSo">{options.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}</select>
            </label>
          )}
          {options.some(({ transfer }) => transfer) && <p className="muted">Cơ sở khác còn sách, thư viện sẽ chuyển tới nơi bạn chọn nhận.</p>}
          <button type="submit" className="button primary">
            Đặt trước{options.length === 1 && `, nhận tại ${nameOf(options[0]!.name)}`}
          </button>
        </form>
      ) : user ? (
        <p className="muted">Tài khoản khách chưa đặt trước được. Hãy mang thẻ tới quầy để nối tài khoản.</p>
      ) : (
        <a className="button" href={`/api/auth/login?ve=${encodeURIComponent(back)}`}>Đăng nhập để đặt trước</a>
      ))}
    </div>
  );
}
