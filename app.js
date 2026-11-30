const $ = (selector) => document.querySelector(selector);
const ui = {
  sidebar: $('#sidebar'), scrim: $('#scrim'), list: $('#chatList'), welcome: $('#welcome'), conversation: $('#conversation'), messages: $('#messages'),
  input: $('#promptInput'), send: $('#sendButton'), modal: $('#modalBackdrop'), endpoint: $('#endpointInput'), pairing: $('#pairingInput'), cwd: $('#cwdInput'),
  connect: $('#connectButton'), error: $('#modalError'), approval: $('#approvalToast'), toast: $('#toast')
};
const state = { ws: null, seq: 1, pending: new Map(), threads: [], current: null, models: [], busy: false, assistantNode: null, approvalId: null, turnText: '' };

ui.endpoint.value = localStorage.getItem('codex-pocket-endpoint') || '';
ui.cwd.value = localStorage.getItem('codex-pocket-cwd') || '';
$('#modelButton').addEventListener('click', chooseModel);
$('#topConnect').addEventListener('click', openConnect);
$('#connectionMenu').addEventListener('click', openConnect);
$('#closeModal').addEventListener('click', closeConnect);
ui.modal.addEventListener('click', e => { if (e.target === ui.modal) closeConnect(); });
$('#connectButton').addEventListener('click', connectNow);
$('#newChat').addEventListener('click', newChat);
$('#brandHome').addEventListener('click', newChat);
$('#openSidebar').addEventListener('click', () => toggleSidebar(true));
$('#closeSidebar').addEventListener('click', () => toggleSidebar(false));
ui.scrim.addEventListener('click', () => toggleSidebar(false));
$('#shareButton').addEventListener('click', async () => { try { await navigator.share({ title: 'Codex Pocket', url: location.href }); } catch {} });
$('#searchChats').addEventListener('click', () => { const q = prompt('Найти диалог'); if (q) { const found = state.threads.find(t => (t.name || t.preview || '').toLowerCase().includes(q.toLowerCase())); found ? openThread(found.id) : flash('Диалог не найден'); } });
$('#toolButton').addEventListener('click', () => flash('Инструменты Codex доступны в подключённом диалоге.'));
$('#attachButton').addEventListener('click', () => flash('Загрузка файлов появится в следующем обновлении.'));
$('#voiceButton').addEventListener('click', voiceInput);
$('#composer').addEventListener('submit', e => { e.preventDefault(); sendPrompt(); });
ui.input.addEventListener('input', resizeInput);
ui.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendPrompt(); } });
document.querySelectorAll('.suggestion').forEach(button => button.addEventListener('click', () => { ui.input.value = button.dataset.prompt; resizeInput(); if (connected()) sendPrompt(); else openConnect(); }));

function openConnect() { ui.modal.classList.remove('hidden'); ui.error.classList.add('hidden'); setTimeout(() => ui.endpoint.focus(), 40); }
function closeConnect() { ui.modal.classList.add('hidden'); }
function toggleSidebar(open) { ui.sidebar.classList.toggle('open', open); ui.scrim.classList.toggle('open', open); }
function connected() { return state.ws?.readyState === WebSocket.OPEN; }
function resizeInput() { ui.input.style.height = 'auto'; ui.input.style.height = `${Math.min(ui.input.scrollHeight, 140)}px`; ui.send.disabled = !ui.input.value.trim() || !connected(); }

async function connectNow() {
  const endpoint = ui.endpoint.value.trim().replace(/\/$/, '');
  const pairing = ui.pairing.value.trim();
  const localEndpoint = location.protocol === 'http:' && endpoint === `ws://${location.host}/codex`;
  if (!/^wss:\/\//i.test(endpoint) && !localEndpoint) return modalError('Укажите WSS-адрес туннеля или локальный адрес с QR-кода.');
  if (pairing.length < 12) return modalError('Проверьте код подключения из окна на компьютере.');
  localStorage.setItem('codex-pocket-endpoint', endpoint);
  localStorage.setItem('codex-pocket-cwd', ui.cwd.value.trim());
  ui.connect.disabled = true; ui.connect.textContent = 'Подключаемся…'; ui.error.classList.add('hidden');
  try { await connect(endpoint, pairing); closeConnect(); }
  catch (error) { modalError(error.message || 'Не удалось подключиться. Проверьте адрес и запущенный мост.'); }
  finally { ui.connect.disabled = false; ui.connect.textContent = 'Подключить Codex'; }
}
function modalError(message) { ui.error.textContent = message; ui.error.classList.remove('hidden'); }

function connect(endpoint, pairing) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint);
    state.ws = ws;
    let settled = false, bridgeReady = false;
    const timeout = setTimeout(() => { if (!settled) { settled = true; ws.close(); reject(new Error('Нет ответа от моста. Проверьте, что он запущен и адрес скопирован целиком.')); } }, 12000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', code: pairing }));
    ws.onmessage = async event => {
      let packet; try { packet = JSON.parse(event.data); } catch { return; }
      if (packet.type === 'auth-error') { clearTimeout(timeout); settled = true; ws.close(); reject(new Error('Код подключения не подошёл. Возьмите актуальный код из окна на компьютере.')); return; }
      if (packet.type === 'ready') {
        bridgeReady = true;
        try {
          await rpc('initialize', { clientInfo: { name: 'codex-pocket', title: 'Codex Pocket', version: '1.0.0' }, capabilities: { experimentalApi: true, requiredHumanApproval: true } });
          notify('initialized');
          await refreshThreads();
          try { const response = await rpc('model/list', {}); state.models = response.data || response.models || []; } catch {}
          setConnected(true);
          settled = true; clearTimeout(timeout); resolve();
        } catch (error) { if (!settled) { settled = true; clearTimeout(timeout); ws.close(); reject(new Error(`Мост доступен, но Codex не ответил: ${error.message}`)); } }
        return;
      }
      handlePacket(packet);
    };
    ws.onerror = () => { if (!settled) { clearTimeout(timeout); settled = true; reject(new Error('Не получилось открыть защищённое соединение.')); } };
    ws.onclose = () => { if (state.ws === ws) { state.ws = null; setConnected(false); } if (!settled) { clearTimeout(timeout); settled = true; reject(new Error(bridgeReady ? 'Соединение закрыто.' : 'Туннель закрыл соединение.')); } };
  });
}
function rpc(method, params = {}) {
  if (!connected() && method !== 'initialize') return Promise.reject(new Error('Codex не подключён'));
  const id = state.seq++;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { state.pending.delete(id); reject(new Error(`Таймаут: ${method}`)); }, 30000);
    state.pending.set(id, { resolve, reject, timeout });
    state.ws.send(JSON.stringify({ id, method, params }));
  });
}
function notify(method, params = {}) { if (connected()) state.ws.send(JSON.stringify({ method, params })); }
function handlePacket(packet) {
  if (packet.id !== undefined && state.pending.has(packet.id)) {
    const p = state.pending.get(packet.id); state.pending.delete(packet.id); clearTimeout(p.timeout);
    packet.error ? p.reject(new Error(packet.error.message || 'Ошибка Codex')) : p.resolve(packet.result || {}); return;
  }
  if (packet.id !== undefined && packet.method) { handleApproval(packet); return; }
  const p = packet.params || {};
  if (packet.method === 'item/agentMessage/delta' && p.threadId === state.current && state.assistantNode) {
    state.turnText += p.delta || ''; state.assistantNode.textContent = state.turnText; scrollBottom();
  } else if (packet.method === 'item/plan/delta' && p.threadId === state.current) {
    state.turnText += p.delta || ''; if (state.assistantNode) state.assistantNode.textContent = state.turnText; scrollBottom();
  } else if (packet.method === 'turn/completed' && p.threadId === state.current) {
    state.busy = false; state.assistantNode = null; ui.send.classList.remove('stop'); refreshThreads();
  } else if (packet.method === 'turn/started' && p.threadId === state.current) { state.busy = true; }
  else if (packet.method === 'item/started' && p.threadId === state.current) renderActivity(p.item);
  else if (packet.method === 'thread/name/updated' || packet.method === 'thread/started') refreshThreads();
  else if (packet.method === 'error') flash(p.message || 'Ошибка Codex');
}
async function refreshThreads() {
  try {
    const result = await rpc('thread/list', { limit: 40, sortKey: 'recency_at', sortDirection: 'desc' });
    state.threads = result.data || []; renderThreadList();
  } catch (e) { console.warn(e); }
}
function renderThreadList() {
  ui.list.replaceChildren();
  for (const thread of state.threads) {
    const row = document.createElement('div'); row.className = `chat-item${thread.id === state.current ? ' active' : ''}`; row.tabIndex = 0;
    const title = document.createElement('span'); title.className = 'chat-title'; title.textContent = thread.name || thread.preview || 'Новый чат';
    const del = document.createElement('button'); del.className = 'chat-delete'; del.textContent = '×'; del.setAttribute('aria-label', 'Архивировать диалог');
    del.addEventListener('click', e => { e.stopPropagation(); archiveThread(thread.id); });
    row.append(title, del); row.addEventListener('click', () => openThread(thread.id)); row.addEventListener('keydown', e => { if (e.key === 'Enter') openThread(thread.id); }); ui.list.append(row);
  }
}
async function openThread(id) {
  if (!connected()) return openConnect();
  try {
    await rpc('thread/resume', { threadId: id });
    const result = await rpc('thread/read', { threadId: id, includeTurns: true });
    state.current = id; state.busy = false; ui.messages.replaceChildren();
    const turns = result.thread?.turns || [];
    for (const turn of turns) for (const item of turn.items || []) renderItem(item);
    showConversation(true); renderThreadList(); toggleSidebar(false); scrollBottom();
  } catch (e) { flash(`Не удалось открыть диалог: ${e.message}`); }
}
function newChat() {
  state.current = null; state.busy = false; state.assistantNode = null; state.turnText = '';
  ui.messages.replaceChildren(); showConversation(false); renderThreadList(); toggleSidebar(false); ui.input.value = ''; resizeInput(); ui.input.focus();
}
function showConversation(show) { ui.welcome.classList.toggle('hidden', show); ui.conversation.classList.toggle('hidden', !show); }
function renderItem(item) {
  if (item.type === 'userMessage') {
    const text = (item.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    if (text) addMessage('user', text);
  } else if (item.type === 'agentMessage') { addMessage('assistant', item.text || ''); }
  else if (item.type === 'commandExecution') { addActivity(item.command || 'Выполняется команда'); }
  else if (item.type === 'fileChange') { addActivity('Изменения в файлах'); }
}
function addMessage(role, text) {
  const row = document.createElement('div'); row.className = `message ${role}`;
  if (role === 'assistant') { const icon = document.createElement('span'); icon.className = 'assistant-mark'; icon.innerHTML = '<span class="mark"><i></i></span>'; row.append(icon); }
  const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = text; row.append(bubble); ui.messages.append(row); return bubble;
}
function renderActivity(item) {
  if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'plan'].includes(item?.type)) addActivity(item.command || (item.type === 'webSearch' ? 'Поиск в интернете' : 'Codex работает…'));
  if (item?.type === 'agentMessage') { state.assistantNode = addMessage('assistant', ''); state.turnText = ''; }
}
function addActivity(text) { const node = document.createElement('div'); node.className = 'activity'; node.textContent = text; ui.messages.append(node); scrollBottom(); }
async function sendPrompt() {
  const text = ui.input.value.trim(); if (!text || !connected() || state.busy) return;
  ui.input.value = ''; resizeInput(); showConversation(true); addMessage('user', text);
  state.assistantNode = addMessage('assistant', ''); state.turnText = ''; state.busy = true; ui.send.classList.add('stop');
  try {
    if (!state.current) {
      const cwd = ui.cwd.value.trim();
      const selectedModel = localStorage.getItem('codex-pocket-model');
      const started = await rpc('thread/start', { ...(cwd ? { cwd } : {}), ...(selectedModel ? { model: selectedModel } : {}) });
      state.current = started.thread.id; renderThreadList();
    }
    await rpc('turn/start', { threadId: state.current, input: [{ type: 'text', text, text_elements: [] }] });
  } catch (e) { state.busy = false; state.assistantNode.textContent = `Не удалось отправить сообщение. ${e.message}`; state.assistantNode = null; }
  scrollBottom();
}
async function archiveThread(id) {
  if (!confirm('Убрать диалог в архив?')) return;
  try { await rpc('thread/archive', { threadId: id }); if (state.current === id) newChat(); await refreshThreads(); }
  catch (e) { flash(`Не удалось архивировать: ${e.message}`); }
}
async function chooseModel() {
  if (!connected()) return openConnect();
  if (!state.models.length) { flash('Список моделей недоступен.'); return; }
  const options = state.models.map((m, i) => `${i + 1}. ${m.displayName || m.name || m.id}`).join('\n');
  const choice = prompt(`Модель для следующего чата:\n${options}\n\nВведите номер (пока модель применяется к новым чатам).`);
  const index = Number(choice) - 1;
  if (Number.isInteger(index) && state.models[index]) { localStorage.setItem('codex-pocket-model', state.models[index].id); $('#modelLabel').textContent = state.models[index].displayName || state.models[index].name || 'Codex'; }
}
function handleApproval(packet) {
  const method = packet.method;
  if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval' && method !== 'execCommandApproval' && method !== 'applyPatchApproval') {
    state.ws.send(JSON.stringify({ id: packet.id, error: { code: -32601, message: 'Unsupported request' } })); return;
  }
  const p = packet.params || {}; state.approvalId = packet.id;
  ui.approval.replaceChildren(); ui.approval.classList.remove('hidden');
  const title = document.createElement('strong'); title.textContent = method.includes('fileChange') || method === 'applyPatchApproval' ? 'Разрешить изменение файлов?' : 'Разрешить запуск команды?'; ui.approval.append(title);
  if (p.command) { const code = document.createElement('code'); code.textContent = p.command; ui.approval.append(code); }
  const buttons = document.createElement('div'); buttons.className = 'approval-actions';
  for (const [label, value, cls] of [['Разрешить', 'accept', 'approve'], ['Отклонить', 'decline', '']]) { const button = document.createElement('button'); button.textContent = label; button.className = cls; button.onclick = () => answerApproval(packet, method, value); buttons.append(button); }
  ui.approval.append(buttons);
}
function answerApproval(packet, method, decision) {
  const decisionValue = decision;
  const isCommand = method.includes('commandExecution') || method === 'execCommandApproval';
  const result = isCommand ? { decision: decisionValue } : { decision: decisionValue };
  state.ws.send(JSON.stringify({ id: packet.id, result })); ui.approval.classList.add('hidden'); state.approvalId = null;
}
function setConnected(on) {
  $('#connectionDot').classList.toggle('online', on); $('.top-dot').classList.toggle('online', on);
  $('#connectionTitle').textContent = on ? 'Codex подключён' : 'Codex не подключён';
  $('#connectionSubtitle').textContent = on ? 'Можно продолжить работу' : 'Настройте доступ с компьютера';
  $('#topConnectLabel').textContent = on ? 'На связи' : 'Подключить';
  ui.input.disabled = !on; ui.input.placeholder = on ? 'Спроси Codex' : 'Сначала подключитесь к Codex'; resizeInput();
  $('#welcomeSub').textContent = on ? 'Подключено к Codex на вашем компьютере.' : 'Подключитесь к Codex на компьютере, чтобы начать.';
}
function flash(text) { ui.toast.textContent = text; ui.toast.classList.remove('hidden'); clearTimeout(flash.timer); flash.timer = setTimeout(() => ui.toast.classList.add('hidden'), 3000); }
function scrollBottom() { ui.conversation.scrollTop = ui.conversation.scrollHeight; }
function voiceInput() {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) return flash('Голосовой ввод недоступен в этом браузере.');
  const recognition = new Speech(); recognition.lang = 'ru-RU'; recognition.onresult = e => { ui.input.value += e.results[0][0].transcript; resizeInput(); ui.input.focus(); }; recognition.onerror = () => flash('Не удалось распознать речь.'); recognition.start();
}

// The pairing code is intentionally kept in sessionStorage only for this tab.
const savedEndpoint = localStorage.getItem('codex-pocket-endpoint');
const savedPairing = sessionStorage.getItem('codex-pocket-code');
const qrParams = new URLSearchParams(location.hash.slice(1));
const qrEndpoint = qrParams.get('endpoint');
const qrPairing = qrParams.get('code');
if (qrEndpoint && qrPairing) {
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  localStorage.setItem('codex-pocket-endpoint', qrEndpoint);
  ui.endpoint.value = qrEndpoint; ui.pairing.value = qrPairing;
  sessionStorage.setItem('codex-pocket-code', qrPairing);
  connect(qrEndpoint, qrPairing).catch(error => { sessionStorage.removeItem('codex-pocket-code'); openConnect(); modalError(error.message); });
} else if (savedEndpoint && savedPairing) connect(savedEndpoint, savedPairing).catch(() => { sessionStorage.removeItem('codex-pocket-code'); });
const originalConnect = connectNow;
ui.pairing.addEventListener('input', () => { if (ui.pairing.value) sessionStorage.setItem('codex-pocket-code', ui.pairing.value); });
window.addEventListener('beforeunload', () => state.ws?.close());
