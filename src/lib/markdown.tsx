import type { ReactNode } from 'react';

/** Small, dependency-free Markdown renderer (headings, lists, task lists, code, bold, links). */
/** Maps a link target to a viewable URL (a local preview of an uploaded file), if there is one. */
type Resolve = (src: string) => { url: string; video: boolean } | undefined;

function inline(t: string, key = '', resolve?: Resolve): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /`([^`]+)`|\*\*([^*]+)\*\*|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\((https?:[^)\s]+)\)|(?<![\w*])[*_]([^*_\s][^*_]*)[*_](?![\w*])|~~([^~]+)~~/g;
  let last = 0,
    i = 0;
  for (let m; (m = re.exec(t)); i++) {
    if (m.index > last) out.push(t.slice(last, m.index));
    if (m[1] != null)
      out.push(
        <code key={key + i} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[0.9em]">
          {m[1]}
        </code>,
      );
    else if (m[2] != null) out.push(<strong key={key + i}>{m[2]}</strong>);
    else if (m[4] != null && resolve?.(m[4])) {
      const local = resolve(m[4])!;
      out.push(
        local.video ? (
          <video key={key + i} src={local.url} controls className="my-1 block max-h-72 max-w-full rounded" />
        ) : (
          <img key={key + i} src={local.url} alt={m[3]} className="my-1 inline-block max-h-72 max-w-full rounded" />
        ),
      );
    } else if (m[4] != null)
      out.push(
        /^https:/.test(m[4]) && !/\.(mp4|mov|webm)$/i.test(m[4]) ? (
          <img key={key + i} src={m[4]} alt={m[3]} className="my-1 inline-block max-h-64 max-w-full rounded" />
        ) : (
          // uploads are relative to the host (and may be private): show what is attached
          <span key={key + i} className="rounded bg-white/10 px-1.5 py-0.5 text-[0.9em] text-sub">
            📎 {m[3] || m[4].split('/').pop()}
          </span>
        ),
      );
    else if (m[6] != null)
      out.push(
        <a key={key + i} href={m[6]} target="_blank" rel="noreferrer noopener" className="text-accent underline">
          {m[5]}
        </a>,
      );
    else if (m[7] != null) out.push(<em key={key + i}>{m[7]}</em>);
    else out.push(<s key={key + i}>{m[8]}</s>);
    last = m.index + m[0].length;
  }
  if (last < t.length) out.push(t.slice(last));
  return out;
}

export function Markdown({
  text,
  className = 'px-8 py-4 font-sans text-base',
  resolve,
}: {
  text: string;
  className?: string;
  resolve?: Resolve;
}) {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('```')) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      out.push(
        <pre key={i} className="my-3 overflow-auto rounded-md bg-black/30 p-3 font-mono text-sm">
          {code.join('\n')}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,6})\s+(.*)/.exec(l);
    if (h) {
      const sz = ['text-2xl', 'text-lg', 'text-lg', 'text-base', 'text-base', 'text-sm'][h[1].length - 1];
      out.push(
        <div
          key={i}
          role="heading"
          aria-level={h[1].length}
          className={`${sz} mb-2 mt-5 border-b border-white/10 pb-1 font-semibold`}
        >
          {inline(h[2], `h${i}`, resolve)}
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const items: ReactNode[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) {
        const m = /^\s*(?:[-*]|\d+\.)\s+(?:\[( |x|X)\]\s+)?(.*)/.exec(lines[i])!;
        items.push(
          <li key={i} className="flex items-start gap-2 py-0.5">
            {m[1] != null ? (
              <input type="checkbox" checked={m[1] !== ' '} readOnly aria-label={m[2]} className="mt-1" />
            ) : (
              <span aria-hidden className="text-sub">
                •
              </span>
            )}
            <span>{inline(m[2], `l${i}`, resolve)}</span>
          </li>,
        );
      }
      i--;
      out.push(
        <ul key={`u${i}`} className="my-2">
          {items}
        </ul>,
      );
      continue;
    }
    const cells = (row: string) =>
      row
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
    if (l.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(l);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push(
        <table key={`t${i}`} className="my-3 border-collapse text-sm">
          <thead>
            <tr>
              {head.map((c, j) => (
                <th key={j} className="border border-white/15 px-3 py-1 text-left font-semibold">
                  {inline(c, `th${i}-${j}`, resolve)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) => (
              <tr key={k}>
                {head.map((_, j) => (
                  <td key={j} className="border border-white/15 px-3 py-1">
                    {inline(r[j] ?? '', `td${i}-${k}-${j}`, resolve)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    const quote = /^>\s?(.*)/.exec(l);
    if (quote) {
      out.push(
        <blockquote key={i} className="my-2 border-l-2 border-white/20 pl-3 text-sub">
          {inline(quote[1], `q${i}`, resolve)}
        </blockquote>,
      );
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(l)) {
      out.push(<hr key={i} className="my-4 border-white/10" />);
      continue;
    }
    if (!l.trim()) continue;
    const para: string[] = [l];
    while (
      i + 1 < lines.length &&
      lines[i + 1].trim() &&
      !/^(#{1,6}\s|```|>|\s*([-*]|\d+\.)\s)/.test(lines[i + 1]) &&
      !(lines[i + 1].includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i + 2] ?? ''))
    )
      para.push(lines[++i]);
    out.push(
      <p key={i} className="my-2 leading-relaxed">
        {inline(para.join(' '), `p${i}`, resolve)}
      </p>,
    );
  }
  return <div className={className}>{out}</div>;
}
