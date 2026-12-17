import { decrypt, decryptLatency, derive, hiddifyProfile, parseEnvelope } from './model.mjs';
import { bridgeIntent, bridgeKey } from './bridge.mjs';
import { clearBridge, forget, read, write } from './storage.mjs';

const $ = id => document.getElementById(id);
let key;
let salt;
let current;
let readings;
let latencyRequest;
let receiver;
let bridgeLinks = new Map();
let bridgeWork;
let busy = false;
let installPrompt;
let installClicked = false;
const scopeMode = matchMedia('(display-mode: standalone)');
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('vless-vault') : null;
const formatter = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });

function status(message, error = false) {
  $('status').hidden = !message;
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function setBusy(next) {
  busy = next;
  $('submit').disabled = $('refresh').disabled = $('lock').disabled = next;
}

async function retrieve() {
  try {
    const response = await fetch('./vault.json', {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) throw new Error('Первый список ещё не опубликован.');
    if (!response.ok) throw new Error('Список временно недоступен.');
    return { envelope: parseEnvelope(await response.json()), fallback: false };
  } catch (error) {
    const cached = await read('ciphertext').catch(() => null);
    if (cached) return { envelope: parseEnvelope(cached), fallback: true };
    if (error instanceof SyntaxError) throw new Error('Файл хранилища повреждён.');
    if (error instanceof TypeError || error.name === 'TimeoutError') throw new Error('Не удалось загрузить список. Проверьте подключение.');
    throw error;
  }
}

async function accept(envelope, activeKey) {
  const result = await decrypt(envelope, activeKey);
  if (current && Date.parse(result.updatedAt) < Date.parse(current.updatedAt)) return false;
  await write('ciphertext', envelope).catch(() => {});
  salt = envelope.salt;
  key = activeKey;
  const changed = current?.snapshot !== result.snapshot;
  current = result;
  if (changed) {
    latencyRequest?.abort();
    readings = undefined;
  }
  $('unlock').hidden = true;
  $('actions').hidden = $('catalog').hidden = false;
  $('updated').hidden = false;
  $('updated').dateTime = current.updatedAt;
  $('updated').textContent = formatter.format(new Date(current.updatedAt));
  render();
  if (changed) prepareBridge();
  void refreshLatency();
  return true;
}

function prepareBridge() {
  bridgeLinks = new Map();
  const marker = {};
  bridgeWork = marker;
  for (const add of $('servers').querySelectorAll('[data-add]')) add.href = '#';
  if (!receiver || !current) return;
  const fallback = new URL('./?bridge=missing', location.href).href;
  current.servers.forEach(async ({ link }, index) => {
    try {
      const intent = await bridgeIntent(link, receiver, fallback);
      if (bridgeWork !== marker) return;
      bridgeLinks.set(index, intent);
      $('servers').querySelector(`[data-add="${index}"]`)?.setAttribute('href', intent);
    } catch {
      // The local file remains available on browsers without the companion workflow.
    }
  });
}

async function refreshLatency() {
  if (!current || !key || (latencyRequest && !latencyRequest.signal.aborted)) return;
  const request = new AbortController();
  latencyRequest = request;
  const { snapshot, servers } = current;
  const activeKey = key;
  try {
    const response = await fetch('./latency.json', {
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) return;
    const envelope = parseEnvelope(await response.json());
    const result = await decryptLatency(envelope, activeKey, snapshot, servers.length);
    if (request.signal.aborted || current?.snapshot !== snapshot || key !== activeKey) return;
    if (!readings || Date.parse(result.measuredAt) >= Date.parse(readings.measuredAt)) readings = result;
  } catch {
    // Keep the previous measurement until it becomes stale.
  } finally {
    if (latencyRequest === request) {
      latencyRequest = undefined;
      paintLatency();
    }
  }
}

function paintLatency() {
  const recent = readings && Date.now() - Date.parse(readings.measuredAt) <= 90 * 60_000;
  for (const element of $('servers').querySelectorAll('.latency')) {
    const ms = recent ? readings.ms[Number(element.dataset.index)] : undefined;
    element.textContent = typeof ms === 'number' ? `${ms} мс` : '—';
    element.classList.toggle('missing', typeof ms !== 'number');
    const date = recent ? formatter.format(new Date(readings.measuredAt)) : '';
    const label = typeof ms === 'number' ? `TCP с GitHub Actions · ${ms} мс · ${date}`
      : ms === null ? `TCP с GitHub Actions · нет ответа · ${date}` : 'Свежих замеров TCP с GitHub Actions пока нет';
    element.title = label;
    element.setAttribute('aria-label', label);
  }
}

function downloadProfile(server, index) {
  const file = `vless-vault-${index + 1}.txt`;
  const url = URL.createObjectURL(hiddifyProfile(server.link));
  const download = document.createElement('a');
  download.href = url;
  download.download = file;
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  $('profile-file').textContent = file;
  $('import-dialog').showModal();
}

function render() {
  const search = $('search').value.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
  const fragment = document.createDocumentFragment();
  const entries = current?.servers.entries() ?? [];
  for (const [index, server] of entries) {
    if (!search.split(/\s+/).every(word => server.keywords.includes(word))) continue;
    const row = $('row').content.cloneNode(true);
    row.querySelector('.flag').textContent = server.flag;
    const label = row.querySelector('.name');
    label.textContent = server.displayName;
    label.title = server.name;
    row.querySelector('.transport').textContent = server.transport;
    row.querySelector('.latency').dataset.index = index;
    const add = row.querySelector('.add');
    add.dataset.add = index;
    if (bridgeLinks.has(index)) add.href = bridgeLinks.get(index);
    add.setAttribute('aria-label', `Добавить в Hiddify — ${server.name}`);
    add.addEventListener('click', event => {
      if (add.getAttribute('href')?.startsWith('intent:')) return;
      event.preventDefault();
      downloadProfile(server, index);
    });
    row.querySelector('.copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(server.link);
        status('VLESS-ключ скопирован.');
      } catch {
        status('Браузер не разрешил копирование.', true);
      }
    });
    fragment.append(row);
  }
  $('empty').hidden = fragment.childElementCount > 0;
  $('servers').replaceChildren(fragment);
  paintLatency();
}

async function refresh(quiet = false) {
  if (busy || !key) return;
  setBusy(true);
  if (!quiet) status('');
  try {
    const { envelope, fallback } = await retrieve();
    if (envelope.salt !== salt) throw new Error('Пароль хранилища изменился. Заблокируйте и откройте его заново.');
    await accept(envelope, key);
    status(fallback ? 'Нет свежих данных. Показан сохранённый список.' : quiet ? '' : 'Список обновлён.');
  } catch (error) {
    status(error.message, true);
  } finally {
    setBusy(false);
  }
}

function reset() {
  latencyRequest?.abort();
  readings = undefined;
  $('import-dialog').close();
  bridgeLinks.clear();
  bridgeWork = undefined;
  key = salt = current = undefined;
  $('unlock').hidden = false;
  $('actions').hidden = $('catalog').hidden = $('updated').hidden = true;
  $('password').value = $('search').value = $('updated').textContent = '';
  $('updated').removeAttribute('datetime');
  $('servers').replaceChildren();
}

function showInstall() {
  $('install').hidden = scopeMode.matches || navigator.standalone === true || installClicked;
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => { installClicked = true; showInstall(); });
scopeMode.addEventListener('change', showInstall);
$('install-link').addEventListener('click', async () => {
  if (!installPrompt) {
    $('install-help').hidden = !$('install-help').hidden;
    return;
  }
  const prompt = installPrompt;
  installPrompt = null;
  try {
    const { outcome } = await prompt.prompt();
    if (outcome === 'accepted') { installClicked = true; showInstall(); }
  } catch {
    $('install-help').hidden = false;
  }
});

$('unlock').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  status('');
  try {
    const { envelope, fallback } = await retrieve();
    const activeKey = await derive($('password').value, envelope.salt);
    await accept(envelope, activeKey);
    try {
      if ($('remember').checked) await write('key', { key: activeKey, salt: envelope.salt });
      else await forget();
      if (fallback) status('Показан сохранённый список.');
    } catch {
      status('Браузер не сохранил доступ на этом устройстве.', true);
    }
  } catch (error) {
    status(error.message, true);
  } finally {
    $('password').value = '';
    setBusy(false);
  }
});

$('search').addEventListener('input', render);
$('close-import').addEventListener('click', () => $('import-dialog').close());
$('open-hiddify').addEventListener('click', () => $('import-dialog').close());
$('add-with-file').addEventListener('click', () => $('bridge-dialog').close());
$('disconnect-bridge').addEventListener('click', async () => {
  try {
    await clearBridge();
    receiver = undefined;
    prepareBridge();
    $('bridge-state').hidden = true;
    status('Привязка помощника удалена.');
  } catch {
    status('Не удалось удалить привязку.', true);
  }
});
setInterval(() => { if (!document.hidden) void refreshLatency(); }, 120_000);
$('catalog').setAttribute('aria-description', 'Задержка измеряется до TCP-порта сервера с GitHub Actions.');
$('refresh').addEventListener('click', () => refresh());
$('lock').addEventListener('click', async () => {
  if (busy) return;
  reset();
  setBusy(true);
  try {
    await forget();
    channel?.postMessage('lock');
    status('');
  } catch {
    status('Сохранённый доступ не удалён. Очистите данные сайта в браузере.', true);
  } finally {
    setBusy(false);
    $('password').focus();
  }
});
channel?.addEventListener('message', event => {
  if (event.data === 'lock') location.reload();
});
window.addEventListener('online', () => refresh(true));
let lastVisible = Date.now();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshLatency();
  if (!document.hidden && Date.now() - lastVisible > 60_000) {
    lastVisible = Date.now();
    refresh(true);
  }
});

async function showPairing() {
  const pairing = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (pairing) {
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const candidate = await bridgeKey(pairing);
      $('pair-dialog').showModal();
      $('pair-now').onclick = async () => {
        try {
          await write('bridge', pairing);
          receiver = candidate;
          prepareBridge();
          $('bridge-state').hidden = false;
          $('pair-dialog').close();
          status('Помощник Android привязан.');
        } catch {
          $('pair-dialog').close();
          status('Не удалось сохранить привязку помощника.', true);
        }
      };
    } catch {
      status('Не удалось прочитать ключ помощника.', true);
    }
  }
}

$('pair-cancel').addEventListener('click', () => $('pair-dialog').close());
window.addEventListener('hashchange', showPairing);
showInstall();
navigator.serviceWorker?.register('./sw.js').catch(() => {});
setBusy(true);
try {
  await showPairing();
  const savedBridge = await read('bridge').catch(() => null);
  if (savedBridge) {
    receiver ??= await bridgeKey(savedBridge).catch(() => undefined);
    $('bridge-state').hidden = !receiver;
  }
  if (new URLSearchParams(location.search).get('bridge') === 'missing') {
    history.replaceState(null, '', location.pathname);
    await clearBridge().catch(() => {});
    receiver = undefined;
    $('bridge-state').hidden = true;
    $('bridge-dialog').showModal();
  }
  const saved = await read('key').catch(() => null);
  if (saved?.key) {
    const { envelope, fallback } = await retrieve();
    if (saved.salt !== envelope.salt) throw new Error('Введите новый пароль хранилища.');
    await accept(envelope, saved.key);
    if (fallback) status('Показан сохранённый список.');
  } else {
    reset();
  }
} catch (error) {
  reset();
  status(error.message, true);
} finally {
  setBusy(false);
}
