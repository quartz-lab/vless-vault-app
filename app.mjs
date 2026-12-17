import { decrypt, derive, hiddifyLink, parseEnvelope } from './model.mjs';
import { forget, read, write } from './storage.mjs';

const $ = id => document.getElementById(id);
let key;
let salt;
let current;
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
  current = result;
  $('unlock').hidden = true;
  $('actions').hidden = $('catalog').hidden = false;
  $('updated').hidden = false;
  $('updated').dateTime = current.updatedAt;
  $('updated').textContent = formatter.format(new Date(current.updatedAt));
  render();
  return true;
}

function render() {
  const search = $('search').value.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
  const fragment = document.createDocumentFragment();
  const selected = current?.servers.filter(server => search.split(/\s+/).every(word => server.keywords.includes(word))) ?? [];
  for (const server of selected) {
    const row = $('row').content.cloneNode(true);
    row.querySelector('.flag').textContent = server.flag;
    const label = row.querySelector('.name');
    label.textContent = server.displayName;
    label.title = server.name;
    row.querySelector('.transport').textContent = server.transport;
    const add = row.querySelector('.add');
    add.setAttribute('href', hiddifyLink(server.link, server.name));
    add.setAttribute('aria-label', `Добавить в Hiddify — ${server.name}`);
    add.addEventListener('click', () => {
      status('Если Hiddify отклонит ссылку, скопируйте ключ и выберите в Hiddify «+ → Буфер обмена».');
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
  $('servers').replaceChildren(fragment);
  $('empty').hidden = selected.length !== 0;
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
  if (!document.hidden && Date.now() - lastVisible > 60_000) {
    lastVisible = Date.now();
    refresh(true);
  }
});

showInstall();
navigator.serviceWorker?.register('./sw.js').catch(() => {});
setBusy(true);
try {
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
