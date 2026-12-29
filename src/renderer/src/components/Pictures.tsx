import { useEffect, useRef, useState } from "react";

/** The pictures of a message. Click one to see it big; with `onRemove` they can still be taken out. */
export function Pictures({ images, onRemove }: { images: string[]; onRemove?: (index: number) => void }) {
  const [big, setBig] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (big) dialog.current?.showModal(); }, [big]);
  return (
    <div className={`pictures ${onRemove ? "waiting" : ""}`}>
      {images.map((src, i) => (
        <span key={i} className="picture">
          <button className="picture-open" onClick={() => setBig(src)} aria-label={`Show picture ${i + 1} bigger`}><img src={src} alt={`Picture ${i + 1}`} /></button>
          {onRemove && <button className="picture-remove" onClick={() => onRemove(i)} aria-label={`Remove picture ${i + 1}`} title="Remove">×</button>}
        </span>
      ))}
      {/* Esc belongs to the picture while it's open, not to Stop. */}
      {big && <dialog ref={dialog} className="picture-big" aria-label="Picture" onClose={() => setBig(null)} onKeyDown={(e) => e.stopPropagation()}><button autoFocus onClick={() => dialog.current?.close()} aria-label="Close the picture"><img src={big} alt="" /></button></dialog>}
    </div>
  );
}
