import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.CODEX_PHONE_PORT || 8787);
const setupPort = Number(process.env.CODEX_PHONE_SETUP_PORT || 8788);
const codexPort = Number(process.env.CODEX_APP_SERVER_PORT || 4501);
const pairingPath = path.join(root, '.local', 'pairing-code');
const storedPairingCode = (await readFile(pairingPath, 'utf8').catch(() => '')).trim();
const pairingCode = process.env.CODEX_PHONE_PAIRING_CODE || (/^[a-f0-9]{30}$/.test(storedPairingCode) ? storedPairingCode : randomBytes(15).toString('hex'));
if (!process.env.CODEX_PHONE_PAIRING_CODE && pairingCode !== storedPairingCode) { await mkdir(path.dirname(pairingPath), { recursive: true }); await writeFile(pairingPath, pairingCode, { mode: 0o600 }); }
let tunnelUrl = '';
let tunnelProcess;
let tunnelRetry;
let stopping = false;
const token = randomBytes(32).toString('base64url');
const secretDir = await mkdtemp(path.join(tmpdir(), 'codex-pocket-'));
const tokenPath = path.join(secretDir, 'codex-token');
await writeFile(tokenPath, token, { mode: 0o600 });
const cwd = process.env.CODEX_WORKSPACE || path.resolve(root, '..');
const lanIp = Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
  /happ|xray|virtual|vEthernet|loopback|wireguard|wsl/i.test(name) ? [] : entries || []
).find(address => address.family === 'IPv4' && !address.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address))?.address;
const codexArgs = ['app-server', '--listen', `ws://127.0.0.1:${codexPort}`, '--ws-auth', 'capability-token', '--ws-token-file', tokenPath];
let codexBin = process.env.CODEX_BIN || 'codex';
if (!process.env.CODEX_BIN && process.platform === 'win32') {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const whereExe = path.join(systemRoot, 'System32', 'where.exe');
  const powershellExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const found = spawnSync(whereExe, ['codex.exe'], { encoding: 'utf8', windowsHide: true });
  let resolved = found.status === 0 ? found.stdout.split(/\r?\n/).find(Boolean)?.trim() : '';
  if (!resolved) {
    const powershell = spawnSync(powershellExe, ['-NoProfile', '-NonInteractive', '-Command', '(Get-Command codex.exe -ErrorAction Stop).Source'], { encoding: 'utf8', windowsHide: true });
    resolved = powershell.status === 0 ? powershell.stdout.trim() : '';
  }
  if (!resolved) {
    const appx = spawnSync(powershellExe, ['-NoProfile', '-NonInteractive', '-Command', "$package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop; Join-Path $package.InstallLocation 'app\\resources\\codex.exe'"], { encoding: 'utf8', windowsHide: true });
    resolved = appx.status === 0 ? appx.stdout.trim() : '';
  }
  if (resolved) codexBin = resolved;
}
console.log(`Исполняемый файл Codex: ${codexBin}`);
const codex = spawn(codexBin, codexArgs, { cwd, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
codex.on('error', error => { console.error(`Не удалось запустить Codex app-server (${codexBin}): ${error.message}`); shutdown(); });
codex.on('exit', (code, signal) => { if (code !== null && code !== 0) console.error(`Codex app-server завершился с кодом ${code}${signal ? ` (${signal})` : ''}.`); });

const server = createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  if (req.url === '/upload' && (req.method === 'POST' || req.method === 'OPTIONS')) {
    const origin = req.headers.origin;
    if (!allowedOrigin(origin)) { res.writeHead(403); res.end('Forbidden'); return; }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'x-pairing-code, x-file-name, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    (async () => {
      const supplied = Buffer.from(String(req.headers['x-pairing-code'] || ''));
      const expected = Buffer.from(pairingCode);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('Неверный код подключения.');
      const original = decodeURIComponent(String(req.headers['x-file-name'] || 'file'));
      const safeName = path.basename(original).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 100) || 'file';
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 20 * 1024 * 1024) throw new Error('Файл больше 20 МБ.'); chunks.push(chunk); }
      if (!size) throw new Error('Файл пустой.');
      const filePath = path.join(secretDir, `${randomBytes(8).toString('hex')}-${safeName}`);
      await writeFile(filePath, Buffer.concat(chunks), { mode: 0o600 });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ path: filePath, name: original, image: /^image\/(png|jpeg|webp|gif)$/i.test(String(req.headers['content-type'] || '')) }));
    })().catch(error => { res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: error.message })); });
    return;
  }
  const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/assets/icon.svg': ['assets/icon.svg', 'image/svg+xml'] };
  const asset = files[req.url];
  if (req.method === 'GET' && asset) { readFile(path.join(root, asset[0])).then(data => { res.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-store' }); res.end(data); }).catch(() => { res.writeHead(500); res.end(); }); return; }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
});
const setupServer = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/pairing/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ tunnelUrl })); return;
  }
  if (req.method === 'GET' && req.url === '/pair') {
    const html = (await readFile(path.join(root, 'bridge', 'pair.html'), 'utf8')).replaceAll('__LAN_URL__', lanIp ? `http://${lanIp}:${port}/` : 'Адрес сети не найден');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); return;
  }
  if (req.method === 'POST' && req.url === '/pairing/qr') {
    const origin = req.headers.origin;
    if (origin !== `http://127.0.0.1:${setupPort}` && origin !== `http://localhost:${setupPort}`) { res.writeHead(403); res.end('Forbidden'); return; }
    try {
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new Error('Request too large'); }
      const body = JSON.parse(raw);
      let endpoint, destination;
      if (body.mode === 'lan') {
        if (!lanIp) throw new Error('Не удалось определить адрес компьютера в Wi-Fi сети.');
        destination = new URL(`http://${lanIp}:${port}/`);
        endpoint = `ws://${lanIp}:${port}/codex`;
      } else {
        const tunnel = new URL(body.tunnel);
        const appUrl = new URL(body.appUrl);
        if (tunnel.protocol !== 'https:' || tunnel.username || tunnel.password || tunnel.search || tunnel.hash) throw new Error('Укажите HTTPS-адрес туннеля без логина и параметров.');
        if (appUrl.protocol !== 'https:' || !appUrl.hostname.endsWith('.github.io')) throw new Error('Укажите HTTPS-ссылку на GitHub Pages.');
        endpoint = `wss://${tunnel.host}${tunnel.pathname.replace(/\/$/, '')}/codex`;
        destination = new URL(appUrl);
      }
      destination.search = '';
      destination.hash = new URLSearchParams({ endpoint, code: pairingCode }).toString();
      const dataUrl = await QRCode.toDataURL(destination.toString(), { errorCorrectionLevel: 'M', margin: 2, width: 320, color: { dark: '#171819', light: '#ffffff' } });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ qr: dataUrl, link: destination.toString() })); return;
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ error: error.message || 'Не удалось создать QR-код.' })); return;
    }
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 10 * 1024 * 1024, perMessageDeflate: false });
const allowedOrigin = origin => {
  if (!origin) return false;
  try { const host = new URL(origin).hostname; return host === 'localhost' || host === '127.0.0.1' || host === lanIp || host.endsWith('.github.io'); }
  catch { return false; }
};
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/codex' || !allowedOrigin(req.headers.origin)) { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, client => wss.emit('connection', client, req));
});

wss.on('connection', client => {
  let upstream;
  let authorized = false;
  const authTimer = setTimeout(() => { if (!authorized) client.close(4401, 'pairing required'); }, 8000);
  client.on('message', (message, isBinary) => {
    if (!authorized) {
      let packet;
      try { packet = JSON.parse(message.toString()); } catch { client.close(4401, 'invalid pairing'); return; }
      const supplied = Buffer.from(String(packet.code || ''));
      const expected = Buffer.from(pairingCode);
      const match = supplied.length === expected.length && timingSafeEqual(supplied, expected);
      if (packet.type !== 'auth' || !match) { client.send(JSON.stringify({ type: 'auth-error' })); client.close(4401, 'invalid pairing'); return; }
      authorized = true; clearTimeout(authTimer);
      upstream = new WebSocket(`ws://127.0.0.1:${codexPort}`, { headers: { Authorization: `Bearer ${token}` }, perMessageDeflate: false, maxPayload: 10 * 1024 * 1024 });
      upstream.on('open', () => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'ready' })); });
      upstream.on('message', (data, binary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary }); });
      upstream.on('error', error => { console.error(`Codex-соединение: ${error.message}`); if (client.readyState === WebSocket.OPEN) client.close(1011, 'Codex unavailable'); });
      upstream.on('close', () => { if (client.readyState === WebSocket.OPEN) client.close(1011, 'Codex disconnected'); });
      return;
    }
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(message, { binary: isBinary });
  });
  client.on('close', () => { clearTimeout(authTimer); upstream?.close(); });
  client.on('error', () => upstream?.close());
});

server.listen(port, '0.0.0.0', () => {
  console.log('\nCodex Pocket: локальный мост запущен.');
  console.log(`Папка Codex: ${cwd}`);
  console.log(`Локальный мост: http://127.0.0.1:${port}`);
  if (lanIp) console.log(`Сайт для iPhone в одной Wi-Fi сети: http://${lanIp}:${port}/`);
  console.log(`Страница QR-кода: http://127.0.0.1:${setupPort}/pair`);
  console.log(`Код подключения (секретный): ${pairingCode}`);
  console.log('\nОткройте страницу QR-кода и выберите подключение по одной Wi-Fi сети.');
  console.log('Не публикуйте код подключения и не пересылайте его посторонним.\n');
});
setupServer.listen(setupPort, '127.0.0.1');

function startTunnel() {
  if (process.env.CODEX_PHONE_NO_TUNNEL === '1' || stopping) return;
  let output = '';
  tunnelProcess = spawn('ssh', ['-T', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes', '-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const scan = chunk => {
    output = (output + chunk.toString()).slice(-20000);
    const matches = [...output.matchAll(/https:\/\/[a-z0-9-]+\.app\.lhr\.life/gi)];
    const latest = matches.at(-1)?.[0];
    if (latest && tunnelUrl !== latest) { tunnelUrl = latest; console.log(`Бесплатный интернет-туннель: ${tunnelUrl}`); console.log(`Откройте http://127.0.0.1:${setupPort}/pair для QR-кода вне Wi-Fi.`); setTimeout(() => publishTunnel(latest), 0); }
  };
  tunnelProcess.stdout.on('data', scan);
  tunnelProcess.stderr.on('data', scan);
  tunnelProcess.on('error', error => console.error(`Интернет-туннель: ${error.message}`));
  tunnelProcess.on('exit', () => { tunnelUrl = ''; if (!stopping) tunnelRetry = setTimeout(startTunnel, 15000); });
}
startTunnel();

function publishTunnel(url) {
  if (process.env.CODEX_PHONE_NO_PUBLISH === '1' || stopping || tunnelUrl !== url) return;
  const resource = 'repos/kamilkamaletdinov/codex-pocket/contents/tunnel.json';
  const options = { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000 };
  const previous = spawnSync('gh', ['api', resource, '--jq', '.sha'], options);
  const sha = previous.status === 0 ? previous.stdout.trim() : undefined;
  const payload = { message: 'Update Codex Pocket tunnel address', content: Buffer.from(JSON.stringify({ endpoint: `wss://${new URL(url).host}/codex`, updatedAt: new Date().toISOString() })).toString('base64'), ...(sha ? { sha } : {}) };
  const result = spawnSync('gh', ['api', resource, '-X', 'PUT', '--input', '-'], { ...options, input: JSON.stringify(payload) });
  if (result.status === 0) console.log('Адрес туннеля обновлён на GitHub Pages.');
  else console.error(`Не удалось обновить адрес туннеля на GitHub Pages: ${(result.stderr || result.error?.message || '').trim()}`);
}

async function shutdown() {
  stopping = true; clearTimeout(tunnelRetry); tunnelProcess?.kill();
  server.close(); setupServer.close(); wss.clients.forEach(client => client.close());
  codex.kill();
  await rm(secretDir, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
