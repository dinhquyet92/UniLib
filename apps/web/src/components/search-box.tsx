import { Suggest } from './suggest';

export function SearchBox({ defaultValue, id }: { defaultValue?: string; id?: string }) {
  return (
    <form role="search" action="/vi/tim-kiem" className="search" id={id}>
      <label htmlFor="q" className="visually-hidden">
        Từ khoá
      </label>
      <input id="q" name="q" type="search" maxLength={200} defaultValue={defaultValue} placeholder="Nhan đề, tác giả, ISBN" />
      <button type="submit">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M16.5 16.5 L21 21" />
        </svg>
        Tìm
      </button>
      <Suggest input="q" />
    </form>
  );
}
