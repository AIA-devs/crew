import { memo, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type UIEvent } from "react";
import { sizeLabel } from "../attachments.ts";
import { parentFolder, rawFileUrl } from "../filePaths.ts";
import { backServerFile, closeServerFile, copyText, fileNameOf, retryServerFile, textLines, useServerFiles, type FileEntry, type ServerFile, type ServerFileKind } from "../fileView.ts";
import { Markdown } from "../markdown.tsx";
import { toast } from "../toast.ts";
import { cls } from "../util.ts";
import { AlertIcon, ChevronLeftIcon, CloseIcon, CopyIcon, DownloadIcon, FileIcon, FileTextIcon, ImageIcon, MusicIcon, RefreshIcon } from "./icons.tsx";
import { openImage } from "./Lightbox.tsx";

function KindIcon({ kind, size }: { kind: ServerFileKind | null; size: number }) {
  if (kind === "markdown" || kind === "text") return <FileTextIcon size={size} />;
  if (kind === "image") return <ImageIcon size={size} />;
  if (kind === "audio") return <MusicIcon size={size} />;
  return <FileIcon size={size} />;
}

const TextLines = memo(function TextLines({ text, line }: { text: string; line: number | null }) {
  const lines = useMemo(() => textLines(text), [text]);
  const numbers = useMemo(() => lines.map((_, i) => i + 1).join("\n"), [lines]);
  const target = line !== null && lines.length > 0 ? Math.min(Math.max(line, 1), lines.length) : null;
  const mark = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = mark.current;
    const box = row?.closest<HTMLElement>(".fv-body");
    if (!row || !box) return;
    box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
  }, [lines, target]);
  return (
    <div className="fv-code" style={{ "--fv-digits": String(lines.length).length } as CSSProperties}>
      <div className="fv-gutter" aria-hidden="true">
        {target !== null && <span className="fv-gutter-mark" style={{ "--fv-at": target - 1 } as CSSProperties} />}
        {numbers}
      </div>
      <div className="fv-lines">
        {lines.map((l, i) => (
          <div key={i} ref={i + 1 === target ? mark : undefined} className={i + 1 === target ? "fv-line is-target" : "fv-line"}>
            {l}
          </div>
        ))}
      </div>
    </div>
  );
});

function openOnKey(e: ReactKeyboardEvent, open: () => void): void {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  open();
}

function Body({ entry }: { entry: FileEntry }) {
  const load = entry.load;
  if (load.state === "loading") {
    return (
      <div className="fv-center" role="status">
        <span className="fv-spinner" aria-hidden="true" />
        <span className="fv-muted">Opening…</span>
      </div>
    );
  }
  if (load.state === "failed") {
    return (
      <div className="fv-center">
        <div className="fv-card" role="alert">
          <span className="fv-card-icon is-warn">
            <AlertIcon size={24} />
          </span>
          <p className="fv-card-title">Couldn’t open the file.</p>
          <p className="fv-muted">Check the connection and try again.</p>
          <button type="button" className="pill-btn" onClick={retryServerFile}>
            <RefreshIcon size={16} />
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (load.state === "refused") {
    return (
      <div className="fv-center">
        <div className="fv-card" role="alert">
          <span className="fv-card-icon is-warn">
            <AlertIcon size={24} />
          </span>
          <p className="fv-card-title">{load.error}</p>
          <code className="fv-card-path">{load.display ?? entry.path}</code>
        </div>
      </div>
    );
  }
  const file = load.file;
  if (file.kind === "markdown") return <Markdown className="fv-md" text={file.text ?? ""} base={parentFolder(file.path)} />;
  if (file.kind === "text") return <TextLines text={file.text ?? ""} line={entry.line} />;
  if (file.kind === "video") {
    return (
      <div className="fv-image">
        <video className="fv-video" controls playsInline preload="metadata" src={file.raw} />
      </div>
    );
  }
  if (file.kind === "image") {
    const open = () => openImage(file.raw, file.name);
    return (
      <div className="fv-image">
        <img className="fv-img" src={file.raw} alt={file.name} width={file.width} height={file.height} role="button" tabIndex={0} title="Open full screen" onClick={open} onKeyDown={(e) => openOnKey(e, open)} />
      </div>
    );
  }
  return (
    <div className="fv-center">
      <div className="fv-card">
        <span className="fv-card-icon">
          <KindIcon kind={file.kind} size={28} />
        </span>
        <p className="fv-card-title">{file.name}</p>
        <p className="fv-muted">{file.kind === "audio" ? sizeLabel(file.size) : `${sizeLabel(file.size)} · ${file.mime}`}</p>
        {file.kind === "audio" ? (
          <audio className="fv-audio" controls preload="metadata" src={file.raw} />
        ) : (
          <a className="fv-download" href={rawFileUrl(entry.path, true)} download>
            <DownloadIcon size={18} />
            Download
          </a>
        )}
      </div>
    </div>
  );
}

function heading(entry: FileEntry): { name: string; display: string; file: ServerFile | null } {
  const load = entry.load;
  if (load.state === "ready") return { name: load.file.name, display: load.file.display, file: load.file };
  if (load.state === "refused") return { name: fileNameOf(load.display ?? entry.path), display: load.display ?? entry.path, file: null };
  return { name: fileNameOf(entry.path), display: entry.path, file: null };
}

export function FileViewer() {
  const stack = useServerFiles();
  const top = stack[stack.length - 1];
  const open = !!top;
  const closeBtn = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<number, number>());
  const shownKey = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeServerFile();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      positions.current.clear();
      shownKey.current = null;
      before?.focus();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!top) return;
    const el = body.current;
    const saved = positions.current.get(top.key);
    if (el && saved !== undefined && top.load.state === "ready") el.scrollTop = saved;
    if (shownKey.current !== null && shownKey.current !== top.key) el?.focus({ preventScroll: true });
    shownKey.current = top.key;
  }, [top?.key, top?.load.state]);

  useEffect(() => {
    const live = new Set(stack.map((e) => e.key));
    for (const key of positions.current.keys()) if (!live.has(key)) positions.current.delete(key);
  }, [stack]);

  if (!top) return null;
  const { name, display, file } = heading(top);
  const kind = file?.kind ?? null;
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (top.load.state === "ready") positions.current.set(top.key, e.currentTarget.scrollTop);
  };
  const copy = () => {
    void copyText(display).then((ok) => toast(ok ? "Path copied" : "Couldn’t copy the path"));
  };

  return (
    <div className="fv" role="dialog" aria-modal="true" aria-labelledby="fv-name" onClick={closeServerFile}>
      <div className="fv-col">
        <section className="fv-panel" data-kind={kind ?? top.load.state} onClick={(e) => e.stopPropagation()}>
          <header className="fv-head">
            {stack.length > 1 && (
              <button type="button" className="icon-btn fv-back" onClick={backServerFile} aria-label="Back" title="Back">
                <ChevronLeftIcon size={22} />
              </button>
            )}
            <span className="fv-kind" aria-hidden="true">
              <KindIcon kind={kind} size={18} />
            </span>
            <div className="fv-title">
              <h2 className="fv-name" id="fv-name" title={name}>
                {name}
              </h2>
              <p className="fv-path" title={display}>
                {display}
              </p>
            </div>
            <div className="fv-actions">
              <button type="button" className="pill-btn fv-act" onClick={copy} aria-label="Copy path" title="Copy path">
                <CopyIcon size={16} />
                <span className="fv-act-label">Copy path</span>
              </button>
              {file && (
                <a className="pill-btn fv-act" href={rawFileUrl(top.path, true)} download aria-label="Download" title="Download">
                  <DownloadIcon size={16} />
                  <span className="fv-act-label">Download</span>
                </a>
              )}
              <button ref={closeBtn} type="button" className="icon-btn" onClick={closeServerFile} aria-label="Close" title="Close (Esc)">
                <CloseIcon size={20} />
              </button>
            </div>
          </header>
          {file?.truncated && <p className="fv-note">Showing the first 1 MB of {sizeLabel(file.size)}.</p>}
          <div key={top.key} ref={body} className={cls("fv-body", kind && `is-${kind}`)} tabIndex={0} onScroll={onScroll}>
            <Body entry={top} />
          </div>
        </section>
      </div>
    </div>
  );
}
