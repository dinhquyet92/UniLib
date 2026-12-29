import './circulation.css';
import { area, type Lang } from '../i18n';
import { docText } from '../i18n/areas/doc';
import { getLang } from '../i18n/server';
import { me } from '../lib/auth';
import { holdOptions, myCirculation, OUTCOMES } from '../lib/circulation';

const nameOf = (name: Record<string, string>, lang: Lang) => name[lang] ?? name.vi ?? Object.values(name)[0] ?? '';

/**
 * Nút "Đặt trước" ở trang tài liệu: chỉ hiện khi có cơ sở mọi bản đều đang được mượn hay giữ.
 * Biểu mẫu thường, chạy cả khi trình duyệt tắt JavaScript.
 */
export async function HoldButton({ instanceId, back, outcome }: { instanceId: string; back: string; outcome?: string }) {
  const lang = await getLang();
  const t = area(lang, docText);
  const options = (await holdOptions(instanceId)).filter(({ canHold }) => canHold);
  const message = outcome ? (lang === 'vi' ? OUTCOMES[outcome] : (Object.hasOwn(OUTCOMES, outcome) ? t.holdOutcomes[outcome] : undefined)) : undefined;
  if (!options.length && !message) return null;
  const user = options.length ? await me() : null;
  const mine = user?.kind === 'member' ? await myCirculation() : null;
  const held = mine?.holds.find((hold) => hold.instanceId === instanceId);
  const borrowed = mine?.loans.some((loan) => loan.instanceId === instanceId);
  return (
    <div className="hold">
      {message && <p className="notice" role="status">{message}</p>}
      {options.length > 0 && (held || borrowed ? (
        !message && <p className="muted">{borrowed ? t.hold.borrowing : t.hold.held}</p>
      ) : user?.kind === 'member' ? (
        <form action="/api/muon/dat-truoc" method="post" className="hold-form">
          <input type="hidden" name="id" value={instanceId} />
          <input type="hidden" name="ve" value={back} />
          {options.length === 1 ? (
            <input type="hidden" name="coSo" value={options[0]!.id} />
          ) : (
            <label>
              {t.hold.pickup}{' '}
              <select name="coSo">{options.map(({ id, name }) => <option key={id} value={id}>{nameOf(name, lang)}</option>)}</select>
            </label>
          )}
          {options.some(({ transfer }) => transfer) && <p className="muted">{t.hold.transfer}</p>}
          <button type="submit" className="button primary">
            {t.hold.hold}{options.length === 1 && t.hold.holdAt(nameOf(options[0]!.name, lang))}
          </button>
        </form>
      ) : user ? (
        <p className="muted">{t.hold.guest}</p>
      ) : (
        <a className="button" href={`/api/auth/login?ve=${encodeURIComponent(back)}`}>{t.hold.signIn}</a>
      ))}
    </div>
  );
}
