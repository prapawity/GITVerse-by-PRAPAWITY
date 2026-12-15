import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  Bold,
  Code,
  Heading,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  Paperclip,
  Quote,
  Strikethrough,
  Table,
} from 'lucide-react';
import { Markdown } from '../lib/markdown';

interface Props {
  value: string;
  onChange: Dispatch<SetStateAction<string>>;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Upload a file and return the Markdown that embeds it; omit to disable attachments. */
  upload?(file: File): Promise<string>;
  /** Shown in place of the attach button when uploads are not available. */
  uploadHint?: string;
  onError?(message: string): void;
}

/** Markdown textarea with a formatting toolbar, Write/Preview tabs, and drop/paste file attachments. */
export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  disabled,
  className = '',
  upload,
  uploadHint,
  onError,
}: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [tablePicker, setTablePicker] = useState(false);
  const [hover, setHover] = useState<[number, number]>([0, 0]);
  // local previews of uploaded files, keyed by the link the host gave back
  const [previews, setPreviews] = useState<Record<string, { url: string; video: boolean }>>({});
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => Object.values(previewsRef.current).forEach((p) => URL.revokeObjectURL(p.url)), []);

  /** Replace the selection via a function of it, then select [start, end) relative to the insert. */
  const edit = (make: (selected: string) => { text: string; select?: [number, number] }) => {
    const el = area.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const { text, select } = make(value.slice(a, b));
    onChange(value.slice(0, a) + text + value.slice(b));
    requestAnimationFrame(() => {
      el.focus();
      const [s, e] = select ?? [text.length, text.length];
      el.setSelectionRange(a + s, a + e);
    });
  };

  const wrap = (before: string, after = before, fallback = 'text') =>
    edit((sel) => {
      const inner = sel || fallback;
      return { text: before + inner + after, select: [before.length, before.length + inner.length] };
    });

  /** Prefix every selected line (starting a new line when the cursor is mid-line). */
  const prefix = (mark: (n: number) => string) =>
    edit((sel) => {
      const el = area.current!;
      const atLineStart = el.selectionStart === 0 || value[el.selectionStart - 1] === '\n';
      const lines = (sel || '').split('\n');
      const text = (atLineStart ? '' : '\n') + lines.map((l, n) => mark(n) + l).join('\n');
      return { text };
    });

  const insertBlock = (block: string) =>
    edit(() => {
      const el = area.current!;
      const before = value.slice(0, el.selectionStart);
      const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      return { text: `${lead}${block}\n` };
    });

  const insertTable = (rows: number, cols: number) => {
    const row = (fill: (c: number) => string) => `| ${Array.from({ length: cols }, (_, c) => fill(c)).join(' | ')} |`;
    insertBlock(
      [row((c) => `Column ${c + 1}`), row(() => '---'), ...Array.from({ length: rows }, () => row(() => '   '))].join(
        '\n',
      ),
    );
    setTablePicker(false);
  };

  const attach = async (files: FileList | File[]) => {
    if (!upload) return;
    // read every file now: a dropped file can vanish soon after (a screenshot thumbnail, a temp file),
    // and a FileList is only good while the event lasts
    const settled = await Promise.allSettled(
      Array.from(files).map(async (f) => new File([await f.arrayBuffer()], f.name || 'pasted', { type: f.type })),
    );
    const list = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (list.length < settled.length)
      onError?.(
        `${settled.length - list.length} file(s) could not be read. Save the file to disk (not a temporary preview) and try again.`,
      );
    if (!list.length) return;
    // one marker per file, inserted together so later edits do not overwrite each other
    const markers = list.map((file, n) => `<!-- uploading ${file.name || 'file'} (${Date.now()}-${n})… -->`);
    insertBlock(markers.join('\n'));
    for (const [n, file] of list.entries()) {
      const marker = markers[n];
      setUploading((k) => k + 1);
      try {
        const md = await upload(file);
        const link = /\]\(([^)\s]+)\)/.exec(md)?.[1];
        if (link && /^(image|video)\//.test(file.type)) {
          const url = URL.createObjectURL(file);
          setPreviews((p) => ({ ...p, [link]: { url, video: file.type.startsWith('video/') } }));
        }
        onChange((current) => current.replace(marker, md));
      } catch (error) {
        onChange((current) => current.replace(`${marker}\n`, '').replace(marker, ''));
        onError?.(error instanceof Error ? error.message : String(error));
      } finally {
        setUploading((k) => k - 1);
      }
    }
  };

  const tools: { icon: ReactNode; label: string; run(): void }[] = [
    { icon: <Heading size={15} />, label: 'Heading', run: () => prefix(() => '### ') },
    { icon: <Bold size={15} />, label: 'Bold', run: () => wrap('**') },
    { icon: <Italic size={15} />, label: 'Italic', run: () => wrap('_') },
    { icon: <Strikethrough size={15} />, label: 'Strikethrough', run: () => wrap('~~') },
    { icon: <Quote size={15} />, label: 'Quote', run: () => prefix(() => '> ') },
    {
      icon: <Code size={15} />,
      label: 'Code',
      run: () =>
        area.current && value.slice(area.current.selectionStart, area.current.selectionEnd).includes('\n')
          ? wrap('```\n', '\n```', '')
          : wrap('`', '`', 'code'),
    },
    {
      icon: <Link size={15} />,
      label: 'Link',
      run: () => edit((sel) => ({ text: `[${sel || 'text'}](https://)`, select: [sel.length + 3, sel.length + 11] })),
    },
    { icon: <List size={15} />, label: 'Bulleted list', run: () => prefix(() => '- ') },
    { icon: <ListOrdered size={15} />, label: 'Numbered list', run: () => prefix((n) => `${n + 1}. `) },
    { icon: <ListChecks size={15} />, label: 'Checklist', run: () => prefix(() => '- [ ] ') },
  ];

  const tabClass = (on: boolean) =>
    `px-3 py-1.5 text-xs font-medium ${on ? 'border-b-2 border-accent text-text' : 'text-sub hover:text-text'}`;
  const toolClass = 'rounded p-1.5 text-sub hover:bg-white/10 hover:text-text disabled:opacity-40';

  return (
    <div className={`rounded-md border border-surface ${className}`}>
      <div className="flex flex-wrap items-center gap-0.5 border-b border-surface px-1">
        <button type="button" className={tabClass(tab === 'write')} onClick={() => setTab('write')}>
          Write
        </button>
        <button type="button" className={tabClass(tab === 'preview')} onClick={() => setTab('preview')}>
          Preview
        </button>
        <span className="flex-1" />
        {tab === 'write' &&
          tools.map((t) => (
            <button
              key={t.label}
              type="button"
              title={t.label}
              aria-label={t.label}
              className={toolClass}
              disabled={disabled}
              onClick={t.run}
            >
              {t.icon}
            </button>
          ))}
        {tab === 'write' && (
          <span className="relative">
            <button
              type="button"
              title="Table"
              aria-label="Table"
              aria-expanded={tablePicker}
              className={toolClass}
              disabled={disabled}
              onClick={() => setTablePicker((v) => !v)}
            >
              <Table size={15} />
            </button>
            {tablePicker && (
              <div
                className="absolute right-0 top-full z-20 mt-1 rounded-md border border-surface bg-panel p-2 shadow-lg"
                onMouseLeave={() => setHover([0, 0])}
              >
                <div className="grid grid-cols-6 gap-0.5">
                  {Array.from({ length: 36 }, (_, k) => {
                    const r = Math.floor(k / 6) + 1;
                    const c = (k % 6) + 1;
                    return (
                      <button
                        key={k}
                        type="button"
                        aria-label={`${r} rows by ${c} columns`}
                        onMouseEnter={() => setHover([r, c])}
                        onClick={() => insertTable(r, c)}
                        className={`h-4 w-4 rounded-sm border ${r <= hover[0] && c <= hover[1] ? 'border-accent bg-accent/40' : 'border-white/20'}`}
                      />
                    );
                  })}
                </div>
                <p className="mt-1 text-center text-xs text-sub">
                  {hover[0] ? `${hover[0]} × ${hover[1]}` : 'Rows × columns'}
                </p>
              </div>
            )}
          </span>
        )}
        {tab === 'write' && (
          <button
            type="button"
            title={upload ? 'Attach images or videos' : uploadHint}
            aria-label="Attach file"
            className={toolClass}
            disabled={disabled || !upload}
            onClick={() => fileInput.current?.click()}
          >
            {uploading ? <Loader2 size={15} className="animate-spin" /> : <Paperclip size={15} />}
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void attach(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {tab === 'write' ? (
        <textarea
          ref={area}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={12}
          disabled={disabled}
          className={`block w-full resize-y bg-transparent px-3 py-2 font-mono text-sm outline-none ${dragging ? 'ring-2 ring-inset ring-accent' : ''}`}
          onPaste={(e) => {
            if (upload && e.clipboardData.files.length) {
              e.preventDefault();
              void attach(e.clipboardData.files);
            }
          }}
          onDragOver={(e) => {
            if (upload && e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.stopPropagation();
            setDragging(false);
            if (upload && e.dataTransfer.files.length) {
              e.preventDefault();
              void attach(e.dataTransfer.files);
            }
          }}
        />
      ) : (
        <div className="min-h-[16rem] overflow-auto">
          {value.trim() ? (
            <Markdown text={value} className="px-3 py-2 text-sm" resolve={(src) => previews[src]} />
          ) : (
            <p className="px-3 py-2 text-sm text-sub">Nothing to preview.</p>
          )}
        </div>
      )}
      <p className="border-t border-surface px-3 py-1 text-xs text-sub">
        Markdown supported{upload ? ' · drop, paste or attach images and videos' : uploadHint ? ` · ${uploadHint}` : ''}
      </p>
    </div>
  );
}
