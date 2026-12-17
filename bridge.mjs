const encoder = new TextEncoder();
const binary = bytes => Uint8Array.from(atob(bytes.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
function base64url(bytes) {
  let encoded = '';
  for (const byte of new Uint8Array(bytes)) encoded += String.fromCharCode(byte);
  return btoa(encoded).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function bridgeKey(spki) {
  if (!/^[\w-]{380,430}$/.test(spki)) throw new Error('Некорректный ключ помощника.');
  const key = await crypto.subtle.importKey('spki', binary(spki), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  if (key.algorithm.modulusLength !== 2048) throw new Error('Некорректный размер ключа помощника.');
  return key;
}

export async function bridgeIntent(link, receiver, fallback) {
  const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const [wrapped, sealed] = await Promise.all([
    crypto.subtle.exportKey('raw', aes).then(raw => crypto.subtle.encrypt({ name: 'RSA-OAEP' }, receiver, raw)),
    crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode('VLESS Vault Android v1') }, aes, encoder.encode(link),
    ),
  ]);
  const packet = [base64url(iv), base64url(wrapped), base64url(sealed)].join('.');
  return `intent://import?packet=${packet}#Intent;scheme=vlessvault;package=io.quartzlab.vlessvault.bridge;S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}
