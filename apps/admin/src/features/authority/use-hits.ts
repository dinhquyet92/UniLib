'use client';
import { useEffect, useState } from 'react';
import { sendTo } from '../../lib/send';
import { BRIDGE, type Hit, type Kind } from './types';

/** Tên chuẩn khớp với chữ đang gõ, chờ ngừng gõ rồi mới hỏi. Rỗng khi chữ còn quá ngắn. */
export function useHits(text: string, kinds: readonly Kind[], enabled = true): readonly Hit[] {
  const [found, setFound] = useState<{ q: string; hits: readonly Hit[] }>({ q: '', hits: [] });
  const q = enabled ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  const kind = kinds.join(',');
  useEffect(() => {
    if (q.length < 2) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const sent = await sendTo<Hit[]>(BRIDGE, 'GET', `search?${new URLSearchParams({ kind, q })}`);
      if (!stale && sent.ok) setFound({ q, hits: sent.data });
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [q, kind]);
  return q.length >= 2 && found.q === q ? found.hits : [];
}

export const others = (variants: readonly string[]) => (variants.length ? `Tên khác: ${variants.slice(0, 3).join('; ')}${variants.length > 3 ? '…' : ''}` : '');
