// Stand-ins for chatgpt.com and gemini.google.com, driven by a scenario the test sets. Served on localhost.
import http from 'node:http';
import { smallFrame } from './small-frame.mjs';
import sharp from 'sharp';

const big = await sharp(smallFrame).resize(600, 600, { kernel: 'nearest' }).png().toBuffer();
const preview = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#888' } }).png().toBuffer();

export async function startFakeSites() {
  const state = { loggedIn: true, scenario: 'image', stalls: 0, thinking: true, prompts: [], account: 'Conta do Google: Test Person (test@example.com)' };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (type, body) => res.writeHead(200, { 'Content-Type': type }).end(body);
    if (pathname === '/api/auth/session') return send('application/json', state.loggedIn ? '{"user":{}}' : '{}');
    if (pathname === '/preview.png') return send('image/png', preview);
    if (pathname === '/final.png') return send('image/png', big);
    if (pathname === '/sent') { let b = ''; req.on('data', (c) => { b += c; }).on('end', () => { state.prompts.push(JSON.parse(b)); send('text/plain', ''); }); return; }
    if ((pathname === '/' || pathname.startsWith('/u/')) && state.stalls-- > 0) return send('text/html', '<!doctype html><body>still loading');
    if (pathname === '/') return send('text/html', page(state, '', { tools: `<button type="button" id="late" hidden data-pressed="${state.thinking}" onclick="this.setAttribute('aria-pressed', this.getAttribute('aria-pressed') !== 'true')">Pensar</button>`, busy: '<i data-talvt-turn-state="in_progress"></i>', reply: 'data-response-body="x"' }));
    if (pathname.startsWith('/u/')) return send('text/html', page(state, gemini(state), { tools: state.loggedIn ? geminiTools : '', busy: '<input-area-v2><mat-icon fonticon="stop"></mat-icon></input-area-v2>', reply: 'class="model-response-text"' }));
    return res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, final: big, origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

const gemini = (state) => (state.loggedIn ? `<a href="https://accounts.google.com/SignOutOptions" aria-label="${state.account}">A</a>` : '<a href="https://accounts.google.com/ServiceLogin">Sign in</a>');

const menu = (id, button, options) => `<button type="button" ${button.attributes ?? ''} onclick="${id}.hidden=!${id}.hidden">${button.html}</button>
  <div id="${id}" role="menu" hidden>${options.map(([about, name, extra = '']) => `<gem-menu-item role="menuitemradio" style="display:block" onclick="this.parentElement.previousElementSibling.querySelector('b').innerText='${name}';this.parentElement.hidden=true"><i>${about}</i> <b>${name}</b>${extra}</gem-menu-item>`).join('')}</div>`;
// As on the real page: the options only show once there is text, and the description comes before the name.
const geminiTools = `<div id="options" hidden>
  ${menu('modes', { attributes: 'data-test-id="bard-mode-menu-button"', html: '<b>Hélio</b>' }, [['Ajuda no dia a dia', 'Hélio'], ['Análise mais profunda', 'Neon'], ['Tarefas complexas', 'Carbon', '<mat-icon fonticon="lock"></mat-icon>']])}
  ${menu('shapes', { html: '<mat-icon fonticon="aspect_ratio"></mat-icon><b></b>' }, ['1:1', '9:16', '3:4', '4:3', '16:9'].map((r) => ['', r]))}
  ${menu('sizes', { html: '<mat-icon fonticon="high_quality"></mat-icon><b></b>' }, [['', '1K'], ['', '2K']])}
</div>`;

const page = (state, extra, { tools, busy, reply }) => `<!doctype html><meta charset="utf-8"><body>${extra}
<main id="log"></main><img id="sample"><form><input-area-v2><div id="box" contenteditable="true" style="width:500px;height:80px"></div><div id="attachments"></div>${tools}</input-area-v2></form><div id="busy"></div>
<script>
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
box.addEventListener('input', () => { const o = document.getElementById('options'); if (o) o.hidden = !box.innerText.trim(); });
// As on the real page: "Pensar" only shows a moment after typing.
box.addEventListener('input', () => { const b = document.getElementById('late'); if (b?.hidden) setTimeout(() => { b.hidden = false; b.setAttribute('aria-pressed', b.dataset.pressed); }, 400); });
// As on the real page: choosing an option takes the focus away, and the row folds until the text box is used again.
document.addEventListener('click', (e) => { if (e.target.closest('gem-menu-item')) { document.activeElement.blur(); options.hidden = true; } });
box.addEventListener('focus', () => { const o = document.getElementById('options'); if (o && box.innerText.trim()) setTimeout(() => { o.hidden = false; }, 150); });
// As on the real pages: the preview shows late (Gemini) or as a temporary address until the upload is done (ChatGPT).
const pasted = [];
box.addEventListener('paste', async (e) => {
  e.preventDefault();
  if (${JSON.stringify(state.scenario)} === 'no-attachments') return;
  const file = e.clipboardData.files[0];
  if (location.pathname !== '/') await wait(500);
  attachments.innerHTML = location.pathname === '/' ? '<span class="composer-attachment-surface"><img></span>' : '<uploader-file-preview><img></uploader-file-preview>';
  const img = attachments.querySelector('img');
  img.src = URL.createObjectURL(file);
  await wait(500);
  const url = await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(file); });
  if (location.pathname === '/') img.src = url;
  pasted.push(url.split(',')[1]);
});
box.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const text = box.innerText; box.innerText = '';
  const chosen = [...document.querySelectorAll('form button')].map((b) => b.getAttribute('aria-pressed') ?? b.innerText.trim()).join(' ');
  await fetch('/sent', { method: 'POST', body: JSON.stringify({ text: text.trim(), chosen, ...(pasted.length && { pictures: pasted }) }) });
  attachments.innerHTML = '';
  busy.innerHTML = ${JSON.stringify(busy)};
  sample.src = '/preview.png?sample'; // a sample picture that loads late must not be taken for the result
  const answer = document.createElement('div');
  answer.setAttribute(...${JSON.stringify(reply.replaceAll('"', '').split('='))});
  log.append(answer);
  const scenario = ${JSON.stringify(state.scenario)};
  await wait(150);
  if (scenario === 'text') answer.innerText = 'You have reached your image limit. Try again tomorrow.';
  if (scenario === 'hang') return;
  if (scenario !== 'text') {
    const img = new Image(); img.src = '/preview.png'; answer.append(img);
    await wait(700);
    if (scenario === 'blob') { // the address stops working after loading, as on Gemini
      const url = URL.createObjectURL(await (await fetch('/final.png')).blob());
      img.src = url; await img.decode(); URL.revokeObjectURL(url);
    } else img.src = '/final.png';
  }
  busy.innerHTML = '';
});
</script>`;
