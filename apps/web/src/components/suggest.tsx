'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { dict } from '../i18n';

interface Suggestion { readonly id: string; readonly title: string; readonly authors: string[]; readonly year: number | null }

const slug = (title: string) =>
  title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd').replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');

/**
 * Gắn gợi ý vào ô tìm có sẵn, theo mẫu combobox của WAI-ARIA (docs/17, mục 17.1). Không có JavaScript thì ô tìm
 * chạy như cũ; có thì gõ hai ký tự trở lên sẽ hiện tối đa 6 tài liệu.
 */
export function Suggest({ input, lang = 'vi' }: { input: string; lang?: 'vi' | 'en' }) {
  const t = dict(lang).searchBox;
  const list = useId();
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLInputElement | null>(null);
  const asked = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const field = document.getElementById(input) as HTMLInputElement | null;
    if (!field) return;
    box.current = field;
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-controls', list);
    field.setAttribute('aria-expanded', 'false');
    field.setAttribute('autocomplete', 'off');
    const onInput = () => {
      clearTimeout(timer.current);
      const q = field.value.trim();
      if (q.length < 2) {
        asked.current?.abort();
        setItems([]);
        setOpen(false);
        return;
      }
      timer.current = setTimeout(async () => {
        asked.current?.abort();
        const controller = new AbortController();
        asked.current = controller;
        try {
          const reply = await fetch(`/api/goi-y?q=${encodeURIComponent(q)}`, { signal: controller.signal });
          const { suggestions } = (await reply.json()) as { suggestions: Suggestion[] };
          if (controller.signal.aborted) return;
          setItems(suggestions);
          setActive(-1);
          setOpen(suggestions.length > 0 && document.activeElement === field);
        } catch {
          // Mất mạng hay bị huỷ vì đã gõ tiếp: ô tìm vẫn dùng được.
        }
      }, 150);
    };
    const onBlur = () => setTimeout(() => setOpen(false), 150);
    field.addEventListener('input', onInput);
    field.addEventListener('blur', onBlur);
    return () => {
      field.removeEventListener('input', onInput);
      field.removeEventListener('blur', onBlur);
      clearTimeout(timer.current);
      asked.current?.abort();
    };
  }, [input, list]);

  useEffect(() => {
    const field = box.current;
    if (!field) return;
    field.setAttribute('aria-expanded', String(open));
    if (open && active >= 0) field.setAttribute('aria-activedescendant', `${list}-${active}`);
    else field.removeAttribute('aria-activedescendant');
    const onKey = (event: KeyboardEvent) => {
      if (!open || items.length === 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        // -1 là ô tìm: đi hết danh sách thì quay về ô tìm.
        setActive((current) => {
          const next = current + step;
          return next < -1 ? items.length - 1 : next >= items.length ? -1 : next;
        });
      } else if (event.key === 'Escape') {
        setOpen(false);
      } else if (event.key === 'Enter' && active >= 0 && items[active]) {
        event.preventDefault();
        go(items[active]!);
      }
    };
    field.addEventListener('keydown', onKey);
    return () => field.removeEventListener('keydown', onKey);
  }, [open, active, items, list]);

  const go = ({ id, title }: Suggestion) => {
    window.location.assign(`/${lang}/tai-lieu/${id}${slug(title) && `/${slug(title)}`}`);
  };
  return (
    <>
      <ul id={list} role="listbox" aria-label={t.suggestions} className="suggest" hidden={!open}>
        {items.map((item, i) => (
          <li key={item.id} id={`${list}-${i}`} role="option" aria-selected={i === active}
            onMouseDown={(event) => { event.preventDefault(); go(item); }} onMouseEnter={() => setActive(i)}>
            <strong>{item.title}</strong>
            <span>{[item.authors[0], item.year].filter(Boolean).join(', ')}</span>
          </li>
        ))}
      </ul>
      <p className="visually-hidden" aria-live="polite">{open ? t.suggestionCount(items.length) : ''}</p>
    </>
  );
}
