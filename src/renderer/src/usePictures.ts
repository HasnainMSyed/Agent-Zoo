// Pasting and dropping pictures into a message box.
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { MAX_IMAGES, MAX_IMAGE_CHARS, MAX_SIDE, readImage } from "@shared/images";

const asUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** The size to draw a picture at so neither side is over the limit. */
export function fit(width: number, height: number, max = MAX_SIDE) {
  const by = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)) };
}

/** A picture every agent takes: small enough, and in a format they all read. */
export async function prepare(file: Blob): Promise<string> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error("That picture can't be opened. Use a PNG, JPEG, WebP or GIF."); }
  try {
    if (Math.max(bitmap.width, bitmap.height) <= MAX_SIDE && file.size * 1.4 < MAX_IMAGE_CHARS) { const url = await asUrl(file); if (readImage(url)) return url; }
    // Too big even as a JPEG at full size: each round is smaller.
    for (let max = MAX_SIDE; max >= 500; max /= 2) {
      const { width, height } = fit(bitmap.width, bitmap.height, max);
      const canvas = new OffscreenCanvas(width, height), draw = canvas.getContext("2d")!;
      draw.drawImage(bitmap, 0, 0, width, height);
      const png = await asUrl(await canvas.convertToBlob({ type: "image/png" }));
      if (readImage(png)) return png;
      // JPEG has no see-through parts; they'd turn black.
      draw.globalCompositeOperation = "destination-over"; draw.fillStyle = "#fff"; draw.fillRect(0, 0, width, height);
      const jpeg = await asUrl(await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 }));
      if (readImage(jpeg)) return jpeg;
    }
    throw new Error("That picture is too big to send.");
  } finally { bitmap.close(); }
}

const pictures = (data: DataTransfer) => [...data.files].filter((f) => f.type.startsWith("image/"));

export function usePictures(start: string[], onChange: (images: string[]) => void, onError: (message: string) => void) {
  const [images, setImages] = useState(start), [over, setOver] = useState(false);
  const now = useRef(start); // several pictures can be on their way at once
  const set = (next: string[]) => { now.current = next; setImages(next); onChange(next); };
  const add = async (files: File[]) => {
    onError("");
    for (const file of files) {
      try {
        const url = await prepare(file);
        if (now.current.length >= MAX_IMAGES) { onError(`Send at most ${MAX_IMAGES} pictures at once.`); return; }
        set([...now.current, url]);
      } catch (err) { onError((err as Error).message); }
    }
  };
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return {
    images, over,
    remove: (i: number) => set(now.current.filter((_, n) => n !== i)),
    clear: () => set([]),
    /** Text wins when the clipboard has both (a copied table or web page also carries a picture of itself). */
    onPasteCapture: (e: ClipboardEvent) => {
      const files = pictures(e.clipboardData);
      if (!files.length || e.clipboardData.getData("text/plain")) return;
      e.preventDefault(); e.stopPropagation(); void add(files);
    },
    /** Caught on the way down, before the document editor takes the file's bytes for text. */
    drop: {
      onDragOverCapture: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; if (!over) setOver(true); },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
      onDropCapture: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation(); setOver(false);
        const files = pictures(e.dataTransfer);
        if (files.length) void add(files); else onError("Only pictures can be dropped here. For other files, use the Files panel.");
      },
    },
  };
}
