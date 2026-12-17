export const iterations = 600_000;
const encoder = new TextEncoder();
const maxEnvelope = 3 * 1024 * 1024;
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export function parseEnvelope(json) {
  const { version, salt, iv, data, iterations: count } = json;
  const base64 = /^(?:[\da-z+/]{4})*(?:[\da-z+/]{2}==|[\da-z+/]{3}=)?$/i;
  if (version !== 1 || count !== iterations ||
      typeof salt !== 'string' || salt.length !== 24 || !base64.test(salt) || decode(salt).length !== 16 ||
      typeof iv !== 'string' || iv.length !== 16 || !base64.test(iv) ||
      typeof data !== 'string' || data.length > maxEnvelope || data.length < 24 || !base64.test(data)) {
    throw new Error('Файл хранилища повреждён или формат изменился.');
  }
  return { version, salt, iv, data, iterations: count };
}

export async function derive(password, salt) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: decode(salt) },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
  );
}

async function openEnvelope(envelope, key, context) {
  let clear;
  try {
    clear = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(envelope.iv), additionalData: encoder.encode(context) },
      key, decode(envelope.data),
    );
  } catch {
    throw new Error('Пароль не подходит или файл хранилища повреждён.');
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clear));
  } finally {
    new Uint8Array(clear).fill(0);
  }
}

export async function decrypt(envelope, key) {
  const payload = await openEnvelope(envelope, key, 'VLESS Vault v1');
  try {
    const { updatedAt, links } = payload;
    if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)) ||
        !Array.isArray(links) || !links.length) throw new Error();
    return { updatedAt, servers: links.map(server), snapshot: envelope.iv };
  } catch {
    throw new Error('Файл содержит некорректный список серверов.');
  }
}

export async function decryptLatency(envelope, key, snapshot, count) {
  const { snapshot: forSnapshot, measuredAt, ms } = await openEnvelope(envelope, key, 'VLESS Vault latency v1');
  if (forSnapshot !== snapshot || !Array.isArray(ms) || ms.length !== count ||
      !Number.isFinite(Date.parse(measuredAt)) ||
      !ms.every(value => value === null || (Number.isInteger(value) && value >= 1 && value <= 10000))) {
    throw new Error('Замеры относятся к другому списку или повреждены.');
  }
  return { measuredAt, ms };
}

const countryNames = [
  new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' }),
  new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }),
];
const aliases = {
  DE: 'germany|германия|frankfurt|франкфурт',
  FI: 'finland|финляндия|helsinki|хельсинки',
  NL: 'netherlands|нидерланды|голландия|amsterdam|амстердам',
  SE: 'sweden|швеция|stockholm|стокгольм',
  GB: 'uk|great britain|united kingdom|великобритания|англия|london|лондон',
  FR: 'france|франция|paris|париж',
  US: 'usa|united states|сша|америка|new york|нью-йорк',
  RU: 'russia|россия|moscow|москва|санкт-петербург',
  PL: 'poland|польша|warsaw|варшава',
  CH: 'switzerland|швейцария|zurich|цюрих',
  AT: 'austria|австрия|vienna|вена',
  SG: 'singapore|сингапур',
  JP: 'japan|япония|tokyo|токио',
  TR: 'turkey|türkiye|турция|istanbul|стамбул',
  KZ: 'kazakhstan|казахстан|almaty|алматы',
  EE: 'estonia|эстония|tallinn|таллин',
  LV: 'latvia|латвия|riga|рига',
  LT: 'lithuania|литва|vilnius|вильнюс',
  ES: 'spain|испания|madrid|мадрид',
  IT: 'italy|италия|milan|милан',
  CZ: 'czechia|czech republic|чехия|prague|прага',
  CA: 'canada|канада|toronto|торонто',
  RO: 'romania|румыния|bucharest|бухарест',
  NO: 'norway|норвегия|oslo|осло',
  HK: 'hong kong|гонконг',
};
const countryPatterns = Object.entries(aliases).map(([code, pattern]) => [
  code, new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${pattern})(?=$|[^\\p{L}\\p{N}])`, 'iu'),
]);
const regionBase = 0x1f1e6;
const flagOf = code => String.fromCodePoint(...[...code].map(char => regionBase + char.charCodeAt(0) - 65));

function countryOf(name, host) {
  const flag = name.match(/[\u{1f1e6}-\u{1f1ff}]{2}/u)?.[0];
  if (flag) return [...flag].map(char => String.fromCharCode(char.codePointAt(0) - regionBase + 65)).join('');
  const alias = countryPatterns.find(([, pattern]) => pattern.test(name));
  if (alias) return alias[0];
  const prefix = name.match(/^([A-Z]{2})(?=[\s_\-•|])/u)?.[1];
  if (prefix && countryNames[0].of(prefix)) return prefix;
  const parts = host.split('.');
  const suffix = parts.at(-1)?.toUpperCase();
  return parts.length >= 2 && Object.hasOwn(aliases, suffix) ? suffix : null;
}

export function server(link) {
  if (typeof link !== 'string' || !link.startsWith('vless://')) throw new Error();
  const url = new URL(link);
  if (!url.username || !url.host || !url.port) throw new Error();
  const name = decodeURIComponent(url.hash.slice(1)) || url.hostname;
  const code = countryOf(name, url.hostname);
  const flag = code ? flagOf(code) : '🌐';
  const countries = code ? countryNames.map(locale => locale.of(code) ?? '') : [];
  const rawType = url.searchParams.get('type') || 'tcp';
  const type = ({ grpc: 'gRPC', tcp: 'TCP', ws: 'WS', xhttp: 'XHTTP', httpupgrade: 'HTTP Upgrade' })[rawType] ?? rawType;
  const security = url.searchParams.get('security');
  const transport = ['VLESS', type, security && security !== 'none' ? security.toUpperCase() : null].filter(Boolean).join(' · ');
  const displayName = name.replace(/^[\u{1f1e6}-\u{1f1ff}]{2}\s*/u, '') || name;
  const keywords = [name, code, ...countries].filter(Boolean).join(' ').toLocaleLowerCase('ru').replaceAll('ё', 'е');
  return { link, name, displayName, flag, countries, transport, keywords };
}

export function hiddifyProfile(link) {
  if (typeof link !== 'string' || !link.startsWith('vless://') || /[\r\n]/.test(link)) {
    throw new Error('В файле должен быть ровно один профиль VLESS.');
  }
  return new Blob([link, '\n'], { type: 'text/plain;charset=utf-8' });
}
