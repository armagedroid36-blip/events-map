// Юнит 1755: описание Мегатикса берётся со страницы (div.event-description), плейсхолдер отсекается.
// Запуск: node --env-file=.env scripts/dot-megatix-desc-check.mjs   (нужны env — модуль создаёт supabase-клиент)
import { pageDescription } from './collect-megatix.mjs';

const real = `<div class="event-description" v-pre>
    <h1><strong>THE SHADY PIG PRESENTS PRETTY PRIVILEGE</strong></h1>

<p>A Thursday night celebration of Afro House, Amapiano, R&amp;B, Hip Hop and Reggaeton.</p>
    </div>
</div>`;
const ph = '<div class="event-description" v-pre><p>Silakan masukkan deskripsi di sini untuk acara Anda yang menarik</p></div></div>';
const empty = '<div class="event-description" v-pre></div></div>';
const shell = '<html><body><div class="card">loading…</div></body></html>';

let ok = 0, all = 0;
function check(name, cond) { all++; if (cond) ok++; else console.log('FAIL', name); }

const d = pageDescription(real);
check('real: текст есть', !!d && d.includes('Afro House'));
check('real: сущности декодированы', !!d && d.includes('R&B') && !d.includes('&amp;'));
check('real: без тегов', !!d && !d.includes('<'));
check('placeholder -> null', pageDescription(ph) === null);
check('пустой блок -> null', pageDescription(empty) === null);
check('оболочка без блока -> null', pageDescription(shell) === null);
check('null-вход -> null', pageDescription(null) === null);

console.log(`Итог: ${ok}/${all}`);
if (ok !== all) process.exit(1);
