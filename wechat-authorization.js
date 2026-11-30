const start = document.querySelector('#start');
const wait = document.querySelector('#wait');
const box = document.querySelector('#qrbox');
const status = document.querySelector('#status');
const receive = document.querySelector('#receive');
const stop = document.querySelector('#stop');
const inbox = document.querySelector('#inbox');
const receiveStatus = document.querySelector('#receiveStatus');
const messages = document.querySelector('#messages');
let qrUrl = '';
let timer = null;

const setStatus = (message) => { status.textContent = message; };

function showMessages(items) {
  messages.replaceChildren();
  for (const item of items) {
    const card = document.createElement('article');
    card.style.cssText = 'padding:12px 14px;margin:10px 0;border:1px solid #e6ebe6;border-radius:12px;background:#fbfcfb';
    const time = document.createElement('div');
    time.className = 'small';
    time.textContent = new Date(item.receivedAt).toLocaleString();
    const content = document.createElement('p');
    content.style.whiteSpace = 'pre-wrap';
    content.textContent = item.text;
    card.append(time, content);
    messages.append(card);
  }
}

async function refreshStatus() {
  const current = await fetch('/api/status', {cache: 'no-store'}).then((r) => r.json());
  if (current.connected) {
    start.disabled = true;
    receive.classList.remove('hidden');
    inbox.classList.remove('hidden');
    wait.classList.add('hidden');
    if (qrUrl) URL.revokeObjectURL(qrUrl);
    box.replaceChildren();
  }
  if (current.receiving) {
    receive.classList.add('hidden');
    stop.classList.remove('hidden');
  } else {
    stop.classList.add('hidden');
    if (current.connected) receive.classList.remove('hidden');
  }
  receiveStatus.textContent = current.receiveMessage || '不发送回复；消息只保留在当前本机服务运行期间，重启后清除。';
  showMessages(current.messages || []);
  if (current.status === 'connected' || current.status === 'failed') setStatus(current.message);
}

function startPolling() {
  if (timer) return;
  timer = setInterval(() => refreshStatus().catch(() => setStatus('本机连接暂时中断。')), 1500);
}

start.addEventListener('click', async () => {
  start.disabled = true;
  setStatus('正在向腾讯 iLink 请求一次性二维码…');
  try {
    const response = await fetch('/api/login/start', {method: 'POST'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '获取失败');
    if (qrUrl) URL.revokeObjectURL(qrUrl);
    qrUrl = URL.createObjectURL(new Blob([result.svg], {type: 'image/svg+xml'}));
    const image = new Image();
    image.alt = '腾讯 iLink 微信授权二维码';
    image.src = qrUrl;
    box.replaceChildren(image);
    wait.classList.remove('hidden');
    setStatus(result.message);
    start.textContent = '刷新二维码';
  } catch (error) {
    setStatus(error.message);
    start.disabled = false;
  }
});

wait.addEventListener('click', async () => {
  wait.disabled = true;
  try {
    const response = await fetch('/api/login/wait', {method: 'POST'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法开始等待');
    setStatus(result.message);
    startPolling();
  } catch (error) {
    setStatus(error.message);
    wait.disabled = false;
  }
});

receive.addEventListener('click', async () => {
  receive.disabled = true;
  try {
    const response = await fetch('/api/messages/start', {method: 'POST'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法开始接收');
    setStatus(result.message);
    startPolling();
  } catch (error) {
    setStatus(error.message);
  } finally {
    receive.disabled = false;
  }
});

stop.addEventListener('click', async () => {
  stop.disabled = true;
  try {
    const result = await fetch('/api/messages/stop', {method: 'POST'}).then((r) => r.json());
    setStatus(result.message);
    await refreshStatus();
  } finally {
    stop.disabled = false;
  }
});

refreshStatus().catch(() => {});
