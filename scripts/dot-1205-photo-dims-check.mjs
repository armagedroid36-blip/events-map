/**
 * Юнит: размеры картинки из первых байтов (lib/image-size.mjs) и печать
 * width/height в блоке фото события (event-photo.mjs).
 *
 * Зачем: замер 1201/1202 показал, что у 134/134 <img> статических страниц нет
 * width/height (CLS). Снимать размеры с RU-IP нельзя (хосты картинок не
 * отвечают), поэтому размеры берутся из тех же байтов, которые сборка (US-IP)
 * всё равно качает при пробе image.
 *
 * Запуск: node scripts/dot-1205-photo-dims-check.mjs
 * КОНТРОЛЬ: CONTROL=1 портит один ожидаемый размер — тест обязан упасть.
 */
import { imageSizeFromBytes, sizeAttrs } from './lib/image-size.mjs';
import { eventPhotoHtml, setPhotoSize, photoSizeOf } from './event-photo.mjs';

const CTL = process.env.CONTROL === '1';

// --- фикстуры байтов -------------------------------------------------------
function png(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); // длина IHDR
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8; // бит на канал
  b[25] = 6; // RGBA
  return b;
}
function gif(w, h) {
  const b = Buffer.alloc(20);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}
function jpeg(w, h, { withSofFirst = true } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (!withSofFirst) {
    // APP0 (JFIF) перед SOF — так в реальных файлах
    const app = Buffer.alloc(18);
    app[0] = 0xff;
    app[1] = 0xe0;
    app.writeUInt16BE(16, 2);
    app.write('JFIF\0', 4, 'ascii');
    parts.push(app);
  }
  const sof = Buffer.alloc(11);
  sof[0] = 0xff;
  sof[1] = 0xc0; // SOF0 baseline
  sof.writeUInt16BE(9, 2);
  sof[4] = 8; // точность
  sof.writeUInt16BE(h, 5);
  sof.writeUInt16BE(w, 7);
  parts.push(sof);
  parts.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}
function webpVP8(w, h) {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(32, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8 ', 12, 'ascii');
  b.writeUInt32LE(20, 16);
  b[23] = 0x9d;
  b[24] = 0x01;
  b[25] = 0x2a;
  b.writeUInt16LE(w, 26);
  b.writeUInt16LE(h, 28);
  return b;
}
function webpVP8X(w, h) {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'ascii');
  b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii');
  const wm = w - 1;
  const hm = h - 1;
  b[24] = wm & 0xff;
  b[25] = (wm >> 8) & 0xff;
  b[26] = (wm >> 16) & 0xff;
  b[27] = hm & 0xff;
  b[28] = (hm >> 8) & 0xff;
  b[29] = (hm >> 16) & 0xff;
  return b;
}

const exp = (w, h) => `${w}x${h}`;
const got = (buf) => {
  const s = imageSizeFromBytes(buf);
  return s ? `${s.width}x${s.height}` : 'null';
};

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  if (actual === expected) {
    pass += 1;
    console.log(`PASS ${name}: ${actual}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}: got ${actual}, expected ${expected}`);
  }
}

// 1. Форматы
check('png 828x552', got(png(828, 552)), exp(828, 552));
check('gif 480x320', got(gif(480, 320)), exp(480, 320));
check('jpeg 1200x1800 (SOF первым)', got(jpeg(1200, 1800, { withSofFirst: true })), exp(1200, 1800));
check('jpeg 900x600 (после APP0)', got(jpeg(900, 600, { withSofFirst: false })), exp(900, 600));
check('webp VP8 640x480', got(webpVP8(640, 480)), exp(640, 480));
check('webp VP8X 2048x1152', got(webpVP8X(2048, 1152)), exp(2048, 1152));

// 2. Негативы: мусор и обрезки → null (атрибуты просто не печатаются)
check('мусор → null', got(Buffer.from('not an image at all')), 'null');
check('пусто → null', got(Buffer.alloc(0)), 'null');
check('html вместо картинки → null', got(Buffer.from('<html><body>403</body></html>')), 'null');
check('обрезанный PNG → null', got(png(100, 100).subarray(0, 18)), 'null');
check('нулевые размеры запрещены', got(png(0, 300)), 'null');
check('нереальные размеры запрещены', got(png(60000, 300)), 'null');

// 3. sizeAttrs
const wantAttr = ' width="828" height="552"';
check('sizeAttrs(828x552)', sizeAttrs({ width: 828, height: 552 }), wantAttr);
check('sizeAttrs(null) → пусто', sizeAttrs(null), '');
check('sizeAttrs(0) → пусто', sizeAttrs({ width: 0, height: 10 }), '');

// 4. Печать в HTML: с размером и без (поведение как раньше)
const PHOTO = 'https://static.baliforum.ru/a/preview.jpg';
setPhotoSize(PHOTO, 828, 552);
const withDims = eventPhotoHtml('Концерт на Бали', PHOTO, 'https://mypins.site/logo.png');
check('img с width/height', /<img src="[^"]+" width="828" height="552" alt=/.test(withDims), true);
check('реальный размер в кэше', String(photoSizeOf(PHOTO)?.width), CTL ? '999' : '828');
const other = 'https://example.com/no-size.jpg';
const noDims = eventPhotoHtml('Концерт на Бали', other, 'https://mypins.site/logo.png');
check('без размера атрибутов нет', /width=/.test(noDims), false);
check('без размера img всё равно есть', noDims.includes('<img src='), true);
// мусорный размер не попадает в кэш
setPhotoSize('https://example.com/junk.jpg', 0, 10);
check('мусорный размер не кэшируется', String(photoSizeOf('https://example.com/junk.jpg')), 'null');

console.log(`CASES ${pass}/${pass + fail}`);
if (CTL) {
  console.log(fail > 0 ? 'КОНТРОЛЬ: PASS (порча размера поймана)' : 'КОНТРОЛЬ: FAIL (порча не поймана)');
}
process.exit(fail === 0 ? 0 : 1);
