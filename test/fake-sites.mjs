// Stand-ins for chatgpt.com and gemini.google.com, driven by a scenario the test sets. Served on localhost.
import http from 'node:http';
import { smallFrame } from './small-frame.mjs';
import sharp from 'sharp';

const big = await sharp(smallFrame).resize(600, 600, { kernel: 'nearest' }).png().toBuffer();
const preview = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#888' } }).png().toBuffer();

export async function startFakeSites() {
  const state = { loggedIn: true, scenario: 'image', prompts: [], account: 'Conta do Google: Test Person (test@example.com)' };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (type, body) => res.writeHead(200, { 'Content-Type': type }).end(body);
    if (pathname === '/api/auth/session') return send('application/json', state.loggedIn ? '{"user":{}}' : '{}');
    if (pathname === '/preview.png') return send('image/png', preview);
    if (pathname === '/final.png') return send('image/png', big);
    if (pathname === '/sent') { let b = ''; req.on('data', (c) => { b += c; }).on('end', () => { state.prompts.push(b); send('text/plain', ''); }); return; }
    if (pathname === '/') return send('text/html', page(state, '<button>+</button>', { busy: '<button data-testid="stop-button">s</button>', reply: 'data-message-author-role="assistant"' }));
    if (pathname.startsWith('/u/')) return send('text/html', page(state, gemini(state), { busy: '<button class="stop">s</button>', reply: 'class="model-response-text"' }));
    return res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, final: big, origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

const gemini = (state) => (state.loggedIn ? `
  <a href="https://accounts.google.com/SignOutOptions" aria-label="${state.account}">A</a>
  <button data-test-id="bard-mode-menu-button" onclick="menu.hidden=!menu.hidden">Hélio</button>
  <div id="menu" role="menu" hidden>${['Auto', 'Hélio', 'Neon'].map((m) => `<button role="menuitemradio" onclick="document.querySelector('[data-test-id]').innerText='${m}';menu.hidden=true">${m} <small>about ${m}</small></button>`).join('')}</div>` :
  '<a href="https://accounts.google.com/ServiceLogin">Sign in</a>');

const page = (state, extra, { busy, reply }) => `<!doctype html><meta charset="utf-8"><body>${extra}
<main id="log"></main><div id="box" contenteditable="true" style="width:500px;height:80px"></div><div id="busy"></div>
<script>
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
box.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const text = box.innerText; box.innerText = '';
  await fetch('/sent', { method: 'POST', body: text });
  busy.innerHTML = ${JSON.stringify(busy)};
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
