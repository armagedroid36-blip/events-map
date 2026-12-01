/**
 * Размеры картинки из первых байтов файла — без зависимостей и без полной
 * загрузки изображения.
 *
 * Зачем: у 134/134 тегов <img> на статических страницах событий нет
 * width/height (замер 1201/1202), поэтому браузер не резервирует место и
 * вёрстка сдвигается при загрузке (CLS). Размеры нельзя снять на прогоне
 * точки: хосты картинок (media.megatix.com.au и др.) с RU-IP не отвечают,
 * а сборка (GitHub Actions, US-IP) эти картинки всё равно пробует
 * (resolveEventImages → probeImage). Значит достаточно научить пробу читать
 * первые ~32 КБ и брать размеры оттуда.
 *
 * Поддержаны форматы, которые реально встречаются в источниках:
 * JPEG (SOF0/1/2), PNG (IHDR), GIF (логический экран), WebP (VP8 / VP8L / VP8X).
 * Неизвестный формат → null (атрибуты просто не печатаются, поведение как
 * раньше). Никаких догадок: только байты.
 */

/** Правдоподобные размеры: 1..20000 px (защита от мусорных байтов). */
function sane(w, h) {
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  if (w < 1 || h < 1 || w > 20000 || h > 20000) return null;
  return { width: Math.round(w), height: Math.round(h) };
}

function jpegSize(b) {
  let i = 2; // после SOI (FFD8)
  const n = b.length;
  while (i + 9 < n) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1];
    // Маркеры без длины полезной нагрузки.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // конец / начало сжатых данных без SOF
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    // SOF0..SOF15, кроме DHT(C4), JPG(C8), DAC(CC)
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 >= n) return null;
      const h = b.readUInt16BE(i + 5);
      const w = b.readUInt16BE(i + 7);
      return sane(w, h);
    }
    i += 2 + len;
  }
  return null;
}

function webpSize(b) {
  if (b.length < 30) return null;
  const fmt = b.toString('ascii', 12, 16);
  if (fmt === 'VP8 ') {
    // Ключевой кадр: 0x9d 0x01 0x2a на смещении 23, размеры — по 14 бит с 26.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return sane(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  }
  if (fmt === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b.readUInt32LE(21);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >>> 14) & 0x3fff) + 1;
    return sane(w, h);
  }
  if (fmt === 'VP8X') {
    // 24-битные размеры минус единица, начиная с 24 и 27.
    const w = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
    const h = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
    return sane(w, h);
  }
  return null;
}

/**
 * Размеры картинки из первых байтов.
 * @param {Uint8Array|Buffer|ArrayBuffer} input
 * @returns {{width:number,height:number}|null}
 */
export function imageSizeFromBytes(input) {
  if (!input) return null;
  let b;
  if (input instanceof Uint8Array) b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  else if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) b = Buffer.from(input);
  else return null;
  if (b.length < 10) return null;

  // PNG: 89 50 4E 47 ... IHDR по смещению 16/20 (big-endian)
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    if (b.length < 24) return null;
    return sane(b.readUInt32BE(16), b.readUInt32BE(20));
  }
  // GIF: "GIF8"
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return sane(b.readUInt16LE(6), b.readUInt16LE(8));
  }
  // WebP: RIFF....WEBP
  if (b.length >= 16 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    return webpSize(b);
  }
  // JPEG: FF D8
  if (b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);
  return null;
}

/**
 * Атрибуты width/height для тега <img> или '' (размер не снят).
 * height:auto в разметку не пишем — его задаёт CSS страницы
 * (max-width:100%;height:auto), иначе картинка сплющится до атрибутной высоты.
 */
export function sizeAttrs(size) {
  if (!size) return '';
  const ok = sane(size.width, size.height);
  if (!ok) return '';
  return ` width="${ok.width}" height="${ok.height}"`;
}
