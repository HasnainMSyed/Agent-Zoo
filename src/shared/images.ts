// Pictures sent with a message. They travel as data URLs and are never written to disk by the app.

export const MAX_IMAGES = 10;
/** Claude refuses pictures over 5 MB of base64, so every agent gets at most this. */
export const MAX_IMAGE_CHARS = 5_000_000;
/** Longer sides are scaled down: agents shrink bigger ones themselves, or refuse them. */
export const MAX_SIDE = 2000;

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

export function readImage(url: unknown): { mime: string; data: string } | undefined {
  if (typeof url !== "string" || url.length > MAX_IMAGE_CHARS + 40) return undefined;
  const m = DATA_URL.exec(url);
  return m ? { mime: m[1]!, data: m[2]! } : undefined;
}
export const imageUrl = (mime: unknown, data: unknown) => { const url = `data:${mime};base64,${data}`; return readImage(url) ? url : undefined; };

/** What the page sent, checked. Nothing at all becomes undefined. */
export function checkImages(images: unknown): string[] | undefined {
  if (images === undefined || (Array.isArray(images) && !images.length)) return undefined;
  if (!Array.isArray(images) || !images.every((i) => readImage(i))) throw new Error("That picture can't be sent. Use a PNG, JPEG, WebP or GIF.");
  if (images.length > MAX_IMAGES) throw new Error(`Send at most ${MAX_IMAGES} pictures at once.`);
  return images;
}

/** For places that can only show words. */
export const picturesNote = (n: number) => (n === 1 ? "1 picture" : `${n} pictures`);

/** Adds `images` only when there are some. */
export const withImages = (images: (string | undefined)[] | undefined): { images?: string[] } => {
  const list = images?.filter((i) => i !== undefined);
  return list?.length ? { images: list } : {};
};
