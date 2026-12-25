import type { AccountSectionProps } from '../../lib/account-section';
import { myPreference, OUTCOMES } from './preference';
import './thong-bao.css';

export const order = 800;

/** Bật tắt email, ngôn ngữ, giờ yên lặng. Biểu mẫu thường, không cần JavaScript. */
export default async function NotificationPreference({ query }: AccountSectionProps) {
  const mine = await myPreference();
  if (!mine) return null;
  const code = query['thong-bao'];
  const outcome = typeof code === 'string' && Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code] : undefined;
  return (
    <section id="thong-bao" aria-labelledby="thong-bao-ten">
      <h2 id="thong-bao-ten">Thông báo qua email</h2>
      {outcome && <p className={code === 'luu' ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      <p className="muted">
        {mine.address
          ? `Thư nhắc hạn trả, báo sách đặt trước đã về và trạng thái luận văn gửi tới ${mine.address}.`
          : 'Hồ sơ của bạn chưa có địa chỉ email nên thư viện chưa gửi thư được. Hãy báo quầy thư viện để bổ sung.'}
      </p>
      <form action="/api/thong-bao" method="post" className="notify-form">
        <label className="check"><input type="checkbox" name="email" defaultChecked={mine.email} /> Nhận email từ thư viện</label>
        <label className="check"><input type="checkbox" name="yen-lang" defaultChecked={mine.quiet !== null} /> Không gửi trong giờ yên lặng</label>
        <div className="pair">
          <label>Từ <input type="time" name="tu" defaultValue={mine.quiet?.from ?? '21:00'} /></label>
          <label>Đến <input type="time" name="den" defaultValue={mine.quiet?.to ?? '07:00'} /></label>
          <label>Ngôn ngữ của thư
            <select name="ngon-ngu" defaultValue={mine.lang}><option value="vi">Tiếng Việt</option><option value="en">English</option></select>
          </label>
        </div>
        <button type="submit" className="button">Lưu cách nhận thông báo</button>
      </form>
    </section>
  );
}
