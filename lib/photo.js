// Prepares a photo in the browser before anything is uploaded:
// re-encodes to JPEG (which drops EXIF such as GPS location), fixes the
// orientation, and scales the long side to at most 1600 px (Clothsy's
// recommendation, and well under its 4 MB limit).

export async function prepareImage(file, { maxSide = 1600, quality = 0.88 } = {}) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Please choose an image file (JPEG or PNG).");
  const bitmap = await loadBitmap(file);
  const { width, height } = bitmap;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // PNGs with transparency get a white background
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", quality));
  const tips = [];
  if (w > h * 1.05) tips.push("This photo is landscape. A tall, full-length photo usually gives a better fit.");
  if (Math.max(w, h) < 700) tips.push("This photo is small. A larger photo gives a sharper result.");
  const preview = await thumbnail(canvas, 720);
  return { blob, width: w, height: h, preview, tips };
}

async function loadBitmap(file) {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through for formats createImageBitmap can't read */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error("That file couldn't be read as an image. Try a JPEG or PNG.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function thumbnail(source, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const c = document.createElement("canvas");
  c.width = Math.round(source.width * scale);
  c.height = Math.round(source.height * scale);
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.8);
}
