// Юнит tg-embed-image: картинка поста t.me берётся ТОЛЬКО из CDN файлов.
// Кейсы: обложка background-image, приоритет обложки над og:image, протокол-относительный
// URL, og:image запас, иконка/аватар telegram.org отклоняется, пустой HTML → null.
// REAL=<файл.html> — живая страница поста (скачать заранее через прокси).
import { readFileSync, existsSync } from 'node:fs';
import { imageFromEmbed } from './tg-embed-image.mjs';

const cases = [
  {
    name: 'обложка background-image',
    html: `<div class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/file/abc123.jpg')"></div>`,
    want: 'https://cdn4.telesco.pe/file/abc123.jpg',
  },
  {
    name: 'приоритет обложки над og:image',
    html: `<meta property="og:image" content="https://cdn4.telesco.pe/file/og.jpg"><div style="background-image:url(https://cdn4.telesco.pe/file/cover.jpg)"></div>`,
    want: 'https://cdn4.telesco.pe/file/cover.jpg',
  },
  {
    name: 'протокол-относительный URL',
    html: `<div style="background-image:url(//cdn4.telesco.pe/file/rel.jpg)"></div>`,
    want: 'https://cdn4.telesco.pe/file/rel.jpg',
  },
  {
    name: 'og:image как запас',
    html: `<meta property="og:image" content="https://cdn5.telesco.pe/file/only-og.jpg">`,
    want: 'https://cdn5.telesco.pe/file/only-og.jpg',
  },
  {
    name: 'иконка telegram.org отклоняется',
    html: `<div style="background-image:url(https://telegram.org/img/t_logo.png)"></div>`,
    want: null,
  },
  {
    name: 'пустой HTML',
    html: '',
    want: null,
  },
];

let ok = 0;
for (const c of cases) {
  const got = imageFromEmbed(c.html);
  const pass = got === c.want;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${c.name}: ${got}`);
  if (pass) ok++;
}

// CONTROL: правило «только CDN» обязано отсекать чужой хост — иначе тест слепой.
if (process.env.CONTROL === '1') {
  const blind = imageFromEmbed(`<div style="background-image:url(https://example.com/x.jpg)"></div>`);
  console.log(blind === null ? 'CONTROL: PASS (чужой хост отклонён)' : 'CONTROL: FAIL');
  if (blind !== null) ok = -1;
}

if (process.env.REAL && existsSync(process.env.REAL)) {
  const html = readFileSync(process.env.REAL, 'utf8');
  const got = imageFromEmbed(html);
  const pass = !!got && /telesco\.pe|telegram-cdn/.test(got);
  console.log(`${pass ? 'OK  ' : 'FAIL'} живая страница поста: ${got}`);
  if (pass) ok++;
  else ok = -1;
}

console.log(`итог: ${ok}/${cases.length + (process.env.REAL ? 1 : 0)}${process.env.CONTROL === '1' ? ' + CONTROL' : ''}`);
process.exit(ok === cases.length + (process.env.REAL && existsSync(process.env.REAL) ? 1 : 0) ? 0 : 1);
