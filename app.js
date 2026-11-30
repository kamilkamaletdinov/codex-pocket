const $ = (selector) => document.querySelector(selector);
const ui = {
  sidebar: $('#sidebar'), scrim: $('#scrim'), list: $('#chatList'), welcome: $('#welcome'), conversation: $('#conversation'), messages: $('#messages'),
  input: $('#promptInput'), send: $('#sendButton'), modal: $('#modalBackdrop'), endpoint: $('#endpointInput'), pairing: $('#pairingInput'), cwd: $('#cwdInput'),
  connect: $('#connectButton'), error: $('#modalError'), approval: $('#approvalToast'), toast: $('#toast')
};
const state = { ws: null, seq: 1, pending: new Map(), threads: [], current: null, models: [], busy: false, assistantNode: null, approvalId: null, turnText: '', historyItems: [], historyCursor: null, selectedProject: localStorage.getItem('codex-pocket-project') || '', files: [], uploading: 0, pairing: '', threadGeneration: 0, reconnectTimer: null };

ui.endpoint.value = localStorage.getItem('codex-pocket-endpoint') || '';
ui.cwd.value = localStorage.getItem('codex-pocket-cwd') || '';
$('#modelButton').addEventListener('click', openSettings);
$('#topConnect').addEventListener('click', openConnect);
$('#connectionMenu').addEventListener('click', openConnect);
$('#closeModal').addEventListener('click', closeConnect);
ui.modal.addEventListener('click', e => { if (e.target === ui.modal) closeConnect(); });
$('#connectButton').addEventListener('click', connectNow);
$('#forgetConnection').addEventListener('click', () => { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; localStorage.removeItem('codex-pocket-code'); localStorage.removeItem('codex-pocket-endpoint'); sessionStorage.removeItem('codex-pocket-code'); state.ws?.close(); ui.endpoint.value = ''; ui.pairing.value = ''; flash('Подключение забыто на этом устройстве.'); });
$('#newChat').addEventListener('click', newChat);
$('#brandHome').addEventListener('click', newChat);
$('#openSidebar').addEventListener('click', () => toggleSidebar(true));
$('#closeSidebar').addEventListener('click', () => toggleSidebar(false));
ui.scrim.addEventListener('click', () => toggleSidebar(false));
$('#shareButton').addEventListener('click', async () => { try { await navigator.share({ title: 'Codex Pocket', url: location.href }); } catch {} });
$('#searchChats').addEventListener('click', () => { const q = prompt('Найти диалог'); if (q) { const found = state.threads.find(t => (t.name || t.preview || '').toLowerCase().includes(q.toLowerCase())); found ? openThread(found.id) : flash('Диалог не найден'); } });
$('#toolButton').addEventListener('click', openSettings);
$('#profileButton').addEventListener('click', openSettings);
$('#closeSettings').addEventListener('click', closeSettings);
$('#settingsBackdrop').addEventListener('click', e => { if (e.target.id === 'settingsBackdrop') closeSettings(); });
$('#projectSelect').addEventListener('change', e => selectProject(e.target.value));
$('#modelSelect').addEventListener('change', e => { localStorage.setItem('codex-pocket-model', e.target.value); updateModelLabel(); populateEfforts(); });
$('#effortSelect').addEventListener('change', e => localStorage.setItem('codex-pocket-effort', e.target.value));
$('#approvalSelect').addEventListener('change', e => localStorage.setItem('codex-pocket-approval', e.target.value));
$('#themeSelect').addEventListener('change', e => setTheme(e.target.value));
$('#attachButton').addEventListener('click', () => { if (!connected()) return openConnect(); $('#fileInput').click(); });
$('#fileInput').addEventListener('change', e => { for (const file of e.target.files) uploadFile(file); e.target.value = ''; });
$('#voiceButton').addEventListener('click', voiceInput);
$('#composer').addEventListener('submit', e => { e.preventDefault(); sendPrompt(); });
ui.input.addEventListener('input', resizeInput);
ui.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendPrompt(); } });
document.querySelectorAll('.suggestion').forEach(button => button.addEventListener('click', () => { ui.input.value = button.dataset.prompt; resizeInput(); if (connected()) sendPrompt(); else openConnect(); }));

function openConnect() { ui.modal.classList.remove('hidden'); ui.error.classList.add('hidden'); setTimeout(() => ui.endpoint.focus(), 40); }
function closeConnect() { ui.modal.classList.add('hidden'); }
function openSettings() { if (!connected()) return openConnect(); populateSettings(); $('#settingsBackdrop').classList.remove('hidden'); }
function closeSettings() { $('#settingsBackdrop').classList.add('hidden'); }
function setTheme(value) { localStorage.setItem('codex-pocket-theme', value); const theme = value === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : value; document.documentElement.dataset.theme = theme; document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#212123' : '#ffffff'; }
setTheme(localStorage.getItem('codex-pocket-theme') || 'system');
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (localStorage.getItem('codex-pocket-theme') === 'system') setTheme('system'); });
function toggleSidebar(open) { ui.sidebar.classList.toggle('open', open); ui.scrim.classList.toggle('open', open); }
function connected() { return state.ws?.readyState === WebSocket.OPEN; }
async function currentEndpoint(fallback) {
  if (!location.hostname.endsWith('.github.io')) return fallback;
  try {
    const url = new URL('tunnel.json', location.href); url.searchParams.set('v', Date.now());
    const response = await fetch(url, { cache: 'no-store' });
    const data = await response.json();
    return response.ok && /^wss:\/\/[^/]+\/codex$/.test(data.endpoint) ? data.endpoint : fallback;
  } catch { return fallback; }
}
function scheduleReconnect() {
  if (state.reconnectTimer || connected() || !localStorage.getItem('codex-pocket-code')) return;
  state.reconnectTimer = setTimeout(async () => {
    state.reconnectTimer = null;
    if (connected()) return;
    const code = localStorage.getItem('codex-pocket-code');
    const endpoint = await currentEndpoint(localStorage.getItem('codex-pocket-endpoint'));
    if (!code || !endpoint) return;
    if (state.ws?.readyState === WebSocket.CONNECTING) return scheduleReconnect();
    ui.endpoint.value = endpoint; localStorage.setItem('codex-pocket-endpoint', endpoint);
    connect(endpoint, code).catch(scheduleReconnect);
  }, 5000);
}
function resizeInput() { ui.input.style.height = 'auto'; ui.input.style.height = `${Math.min(ui.input.scrollHeight, 140)}px`; ui.send.disabled = (!ui.input.value.trim() && !state.files.length) || !connected() || !!state.uploading || state.busy; }
function renderAttachments() {
  const host = $('#attachments'); host.replaceChildren();
  for (const file of state.files) {
    const chip = document.createElement('span'); chip.className = 'attachment-chip'; chip.textContent = file.name;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', `Убрать ${file.name}`);
    remove.onclick = () => { state.files = state.files.filter(item => item !== file); renderAttachments(); }; chip.append(remove); host.append(chip);
  }
  resizeInput();
}
async function uploadFile(file) {
  if (file.size > 20 * 1024 * 1024) return flash('Файл больше 20 МБ.');
  state.uploading++; resizeInput();
  try {
    const url = new URL(ui.endpoint.value.trim()); url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'; url.pathname = '/upload'; url.search = ''; url.hash = '';
    const response = await fetch(url, { method: 'POST', headers: { 'x-pairing-code': state.pairing, 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type || 'application/octet-stream' }, body: file });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Ошибка загрузки.');
    state.files.push(result); renderAttachments();
  } catch (error) { flash(`Не удалось загрузить файл: ${error.message}`); }
  finally { state.uploading--; resizeInput(); }
}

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
      if (packet.type === 'auth-error') { clearTimeout(timeout); settled = true; localStorage.removeItem('codex-pocket-code'); ws.close(); reject(new Error('Код подключения не подошёл. Возьмите актуальный код из окна на компьютере.')); return; }
      if (packet.type === 'ready') {
        bridgeReady = true;
        try {
          await rpc('initialize', { clientInfo: { name: 'codex-pocket', title: 'Codex Pocket', version: '1.0.0' }, capabilities: { experimentalApi: true, requiredHumanApproval: true } });
          notify('initialized');
          state.pairing = pairing;
          localStorage.setItem('codex-pocket-code', pairing);
          clearTimeout(state.reconnectTimer); state.reconnectTimer = null;
          setConnected(true);
          settled = true; clearTimeout(timeout); resolve();
          refreshThreads();
          rpc('model/list', {}).then(response => { state.models = (response.data || response.models || []).filter(m => !m.hidden); updateModelLabel(); }).catch(() => {});
        } catch (error) { if (!settled) { settled = true; clearTimeout(timeout); ws.close(); reject(new Error(`Мост доступен, но Codex не ответил: ${error.message}`)); } }
        return;
      }
      handlePacket(packet);
    };
    ws.onerror = () => { if (!settled) { clearTimeout(timeout); settled = true; reject(new Error('Не получилось открыть защищённое соединение.')); } };
    ws.onclose = () => { if (state.ws === ws) { state.ws = null; state.pairing = ''; setConnected(false); if (settled) scheduleReconnect(); } if (!settled) { clearTimeout(timeout); settled = true; reject(new Error(bridgeReady ? 'Соединение закрыто.' : 'Туннель закрыл соединение.')); } };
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
  const generation = ++state.threadGeneration;
  try {
    const result = await rpc('thread/list', { limit: 100, sortKey: 'recency_at', sortDirection: 'desc' });
    if (generation !== state.threadGeneration) return;
    state.threads = result.data || []; renderProjects(); renderThreadList();
    let cursor = result.nextCursor;
    while (cursor && generation === state.threadGeneration) {
      const next = await rpc('thread/list', { limit: 100, cursor, sortKey: 'recency_at', sortDirection: 'desc' });
      if (generation !== state.threadGeneration) return;
      state.threads.push(...(next.data || [])); cursor = next.nextCursor; renderProjects(); renderThreadList();
    }
  } catch (e) { console.warn(e); }
}
function projectPaths() { return [...new Set(state.threads.map(t => String(t.cwd || '')).filter(Boolean))].sort((a,b) => a.localeCompare(b)); }
function projectName(path) { return path.split(/[\\/]/).filter(Boolean).at(-1) || path; }
function renderProjects() {
  const host = $('#projectList'); host.replaceChildren();
  const projects = [['', 'Все проекты'], ...projectPaths().map(p => [p, projectName(p)])];
  for (const [path, name] of projects) { const row = document.createElement('button'); row.className = `side-action project-action${path === state.selectedProject ? ' chosen' : ''}`; row.textContent = name; row.title = path || 'Все проекты'; row.onclick = () => selectProject(path); host.append(row); }
}
function selectProject(path) { state.selectedProject = path; localStorage.setItem('codex-pocket-project', path); if (path) ui.cwd.value = path; localStorage.setItem('codex-pocket-cwd', ui.cwd.value); newChat(); renderProjects(); renderThreadList(); closeSettings(); }
function renderThreadList() {
  ui.list.replaceChildren();
  for (const thread of state.threads.filter(t => !state.selectedProject || String(t.cwd || '') === state.selectedProject)) {
    const row = document.createElement('div'); row.className = `chat-item${thread.id === state.current ? ' active' : ''}`; row.tabIndex = 0;
    const title = document.createElement('span'); title.className = 'chat-title'; title.textContent = thread.name || thread.preview || 'Новый чат';
    const del = document.createElement('button'); del.className = 'chat-delete'; del.textContent = '×'; del.setAttribute('aria-label', 'Архивировать диалог');
    del.addEventListener('click', e => { e.stopPropagation(); archiveThread(thread.id); });
    row.append(title, del); row.addEventListener('click', () => openThread(thread.id)); row.addEventListener('keydown', e => { if (e.key === 'Enter') openThread(thread.id); }); ui.list.append(row);
  }
}
async function openThread(id) {
  if (!connected()) return openConnect();
  state.current = id; state.resumed = false; state.busy = false; state.historyItems = []; state.historyCursor = null;
  ui.messages.replaceChildren(); addActivity('Загружаем диалог…'); showConversation(true); renderThreadList(); toggleSidebar(false);
  try {
    const result = await rpc('thread/items/list', { threadId: id, limit: 40, sortDirection: 'desc' });
    if (state.current !== id) return;
    state.historyItems = result.data || []; state.historyCursor = result.nextCursor; renderHistory(); scrollBottom(); fillHistory(id);
  } catch (e) { try {
    const result = await rpc('thread/read', { threadId: id, includeTurns: true });
    if (state.current !== id) return;
    state.historyItems = (result.thread?.turns || []).flatMap(turn => (turn.items || []).map(item => ({ item }))).reverse(); renderHistory(); scrollBottom();
  } catch (fallbackError) { ui.messages.replaceChildren(); addActivity(`Не удалось открыть диалог: ${fallbackError.message}`); } }
}
function renderHistory() {
  ui.messages.replaceChildren();
  if (state.historyCursor) { const more = document.createElement('button'); more.className = 'history-more'; more.textContent = 'Показать ранние сообщения'; more.onclick = loadMoreHistory; ui.messages.append(more); }
  for (const entry of [...state.historyItems].reverse()) renderItem(entry.item);
  if (!ui.messages.children.length) addActivity('В этом диалоге пока нет сообщений.');
}
function displayableItem(item) {
  if (item?.type === 'agentMessage') return !!item.text?.trim();
  if (item?.type !== 'userMessage') return false;
  const value = (item.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n');
  return !!value && !/<(?:realtime_delegation|transcript_delta|source|input)>/i.test(value);
}
async function fillHistory(id) {
  let pages = 0;
  while (state.current === id && !state.busy && state.historyCursor && pages < 5 && state.historyItems.filter(entry => displayableItem(entry.item)).length < 12) {
    const cursor = state.historyCursor;
    try {
      const result = await rpc('thread/items/list', { threadId: id, limit: 40, cursor, sortDirection: 'desc' });
      if (state.current !== id || state.busy) return;
      state.historyItems.push(...(result.data || [])); state.historyCursor = result.nextCursor; renderHistory(); scrollBottom(); pages++;
    } catch { return; }
  }
}
async function loadMoreHistory() {
  if (!state.historyCursor) return;
  const id = state.current;
  try { const result = await rpc('thread/items/list', { threadId: id, limit: 40, cursor: state.historyCursor, sortDirection: 'desc' }); if (state.current !== id) return; state.historyItems.push(...(result.data || [])); state.historyCursor = result.nextCursor; renderHistory(); }
  catch (e) { flash(`Не удалось открыть диалог: ${e.message}`); }
}
function newChat() {
  state.current = null; state.resumed = false; state.busy = false; state.assistantNode = null; state.turnText = '';
  state.files = []; renderAttachments();
  ui.messages.replaceChildren(); showConversation(false); renderThreadList(); toggleSidebar(false); ui.input.value = ''; resizeInput(); ui.input.focus();
}
function showConversation(show) { ui.welcome.classList.toggle('hidden', show); ui.conversation.classList.toggle('hidden', !show); }
function renderItem(item) {
  if (item.type === 'userMessage') {
    const text = (item.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    if (displayableItem(item)) addMessage('user', text);
  } else if (item.type === 'agentMessage' && item.text?.trim()) { addMessage('assistant', item.text.replace(/^\[COMPLETE\]\s*/i, '')); }
}
function addMessage(role, text) {
  const row = document.createElement('div'); row.className = `message ${role}`;
  if (role === 'assistant') { const icon = document.createElement('span'); icon.className = 'assistant-mark'; icon.innerHTML = '<span class="mark"><i></i></span>'; row.append(icon); }
  const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = text; row.append(bubble); ui.messages.append(row); return bubble;
}
function renderActivity(item) {
  if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'plan'].includes(item?.type)) addActivity(item.command || (item.type === 'webSearch' ? 'Поиск в интернете' : 'Codex работает…'));
  if (item?.type === 'agentMessage' && !state.assistantNode) { state.assistantNode = addMessage('assistant', ''); state.turnText = ''; }
}
function addActivity(text) { const node = document.createElement('div'); node.className = 'activity'; node.textContent = text; ui.messages.append(node); scrollBottom(); }
async function sendPrompt() {
  const text = ui.input.value.trim(); if ((!text && !state.files.length) || !connected() || state.busy || state.uploading) return;
  const files = [...state.files]; state.files = []; renderAttachments();
  ui.input.value = ''; resizeInput(); showConversation(true); addMessage('user', [text, ...files.map(file => `📎 ${file.name}`)].filter(Boolean).join('\n'));
  state.assistantNode = addMessage('assistant', ''); state.turnText = ''; state.busy = true; ui.send.classList.add('stop');
  try {
    if (!state.current) {
      const cwd = state.selectedProject || ui.cwd.value.trim();
      const selectedModel = localStorage.getItem('codex-pocket-model');
      const started = await rpc('thread/start', { ...(cwd ? { cwd } : {}), ...(selectedModel ? { model: selectedModel } : {}), approvalPolicy: localStorage.getItem('codex-pocket-approval') || 'on-request' });
      state.current = started.thread.id; state.resumed = true; renderThreadList();
    }
    if (!state.resumed) { await rpc('thread/resume', { threadId: state.current }); state.resumed = true; }
    const fileNotes = files.filter(file => !file.image).map(file => `${file.name}: ${file.path}`).join('\n');
    const promptText = [text || (files.some(file => file.image) ? 'Посмотри на приложенное изображение.' : 'Прочитай приложенный файл.'), fileNotes ? `Приложенные файлы на этом компьютере:\n${fileNotes}` : ''].filter(Boolean).join('\n\n');
    const input = [{ type: 'text', text: promptText, text_elements: [] }, ...files.filter(file => file.image).map(file => ({ type: 'localImage', path: file.path }))];
    await rpc('turn/start', { threadId: state.current, input, ...(localStorage.getItem('codex-pocket-model') ? { model: localStorage.getItem('codex-pocket-model') } : {}), ...(localStorage.getItem('codex-pocket-effort') ? { effort: localStorage.getItem('codex-pocket-effort') } : {}), approvalPolicy: localStorage.getItem('codex-pocket-approval') || 'on-request' });
  } catch (e) { state.busy = false; state.assistantNode.textContent = `Не удалось отправить сообщение. ${e.message}`; state.assistantNode = null; state.files = files; renderAttachments(); ui.input.value = text; resizeInput(); }
  scrollBottom();
}
async function archiveThread(id) {
  if (!confirm('Убрать диалог в архив?')) return;
  try { await rpc('thread/archive', { threadId: id }); if (state.current === id) newChat(); await refreshThreads(); }
  catch (e) { flash(`Не удалось архивировать: ${e.message}`); }
}
function updateModelLabel() {
  const id = localStorage.getItem('codex-pocket-model');
  const model = state.models.find(m => m.id === id) || state.models.find(m => m.isDefault) || state.models[0];
  $('#modelLabel').textContent = model?.displayName || model?.id || 'Codex';
}
function populateSettings() {
  const project = $('#projectSelect'); project.replaceChildren();
  const paths = ['', ...projectPaths()];
  if (state.selectedProject && !paths.includes(state.selectedProject)) paths.push(state.selectedProject);
  for (const path of paths) project.add(new Option(path ? `${projectName(path)} — ${path}` : 'Все проекты', path));
  project.value = state.selectedProject;
  const modelSelect = $('#modelSelect'); modelSelect.replaceChildren();
  if (!state.models.length) modelSelect.add(new Option('Модели недоступны', ''));
  for (const model of state.models) modelSelect.add(new Option(model.displayName || model.id, model.id));
  const saved = localStorage.getItem('codex-pocket-model');
  modelSelect.value = state.models.some(m => m.id === saved) ? saved : (state.models.find(m => m.isDefault) || state.models[0])?.id || '';
  populateEfforts();
  $('#approvalSelect').value = localStorage.getItem('codex-pocket-approval') || 'on-request';
  $('#themeSelect').value = localStorage.getItem('codex-pocket-theme') || 'system';
}
function populateEfforts() {
  const select = $('#effortSelect'); select.replaceChildren();
  const model = state.models.find(m => m.id === $('#modelSelect').value);
  const efforts = model?.supportedReasoningEfforts || [];
  if (!efforts.length) { select.add(new Option('По умолчанию', '')); select.disabled = true; localStorage.removeItem('codex-pocket-effort'); return; }
  select.disabled = false;
  const names = { none: 'Без размышлений', minimal: 'Минимальный', low: 'Низкий', medium: 'Средний', high: 'Высокий', xhigh: 'Очень высокий', max: 'Максимальный', ultra: 'Ультра' };
  for (const item of efforts) select.add(new Option(names[item.reasoningEffort] || item.reasoningEffort, item.reasoningEffort));
  const saved = localStorage.getItem('codex-pocket-effort');
  select.value = efforts.some(item => item.reasoningEffort === saved) ? saved : model.defaultReasoningEffort || efforts[0].reasoningEffort;
  localStorage.setItem('codex-pocket-effort', select.value);
}
function handleApproval(packet) {
  const method = packet.method;
  if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval' && method !== 'item/permissions/requestApproval' && method !== 'execCommandApproval' && method !== 'applyPatchApproval') {
    state.ws.send(JSON.stringify({ id: packet.id, error: { code: -32601, message: 'Unsupported request' } })); return;
  }
  const p = packet.params || {}; state.approvalId = packet.id;
  ui.approval.replaceChildren(); ui.approval.classList.remove('hidden');
  const title = document.createElement('strong'); title.textContent = method.includes('permissions') ? 'Разрешить дополнительные права?' : method.includes('fileChange') || method === 'applyPatchApproval' ? 'Разрешить изменение файлов?' : 'Разрешить запуск команды?'; ui.approval.append(title);
  if (p.command) { const code = document.createElement('code'); code.textContent = p.command; ui.approval.append(code); }
  if (p.reason) { const detail = document.createElement('p'); detail.textContent = p.reason; ui.approval.append(detail); }
  if (p.permissions) { const code = document.createElement('code'); code.textContent = JSON.stringify(p.permissions, null, 2); ui.approval.append(code); }
  const buttons = document.createElement('div'); buttons.className = 'approval-actions';
  for (const [label, value, cls] of [['Разрешить', 'accept', 'approve'], ['Отклонить', 'decline', '']]) { const button = document.createElement('button'); button.textContent = label; button.className = cls; button.onclick = () => answerApproval(packet, method, value); buttons.append(button); }
  ui.approval.append(buttons);
}
function answerApproval(packet, method, decision) {
  const result = method.includes('permissions') ? { permissions: decision === 'accept' ? Object.fromEntries(Object.entries(packet.params.permissions).filter(([, value]) => value != null)) : {}, scope: 'turn' } : { decision };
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

// Keep the paired device connected when Safari opens the app in a new tab.
const savedEndpoint = localStorage.getItem('codex-pocket-endpoint');
const savedPairing = localStorage.getItem('codex-pocket-code') || sessionStorage.getItem('codex-pocket-code');
const qrParams = new URLSearchParams(location.hash.slice(1));
const qrEndpoint = qrParams.get('endpoint');
const qrPairing = qrParams.get('code');
if (qrEndpoint && qrPairing) {
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  localStorage.setItem('codex-pocket-endpoint', qrEndpoint);
  ui.endpoint.value = qrEndpoint; ui.pairing.value = qrPairing;
  connect(qrEndpoint, qrPairing).catch(error => { openConnect(); modalError(error.message); });
} else if (savedEndpoint && savedPairing) currentEndpoint(savedEndpoint).then(endpoint => { ui.endpoint.value = endpoint; localStorage.setItem('codex-pocket-endpoint', endpoint); return connect(endpoint, savedPairing); }).catch(scheduleReconnect);
window.addEventListener('beforeunload', () => state.ws?.close());
