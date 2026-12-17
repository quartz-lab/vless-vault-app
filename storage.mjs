function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('vless-vault', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(mode, operation) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('vault', mode);
      const request = operation(tx.objectStore('vault'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const read = id => transaction('readonly', store => store.get(id));
export const write = (id, value) => transaction('readwrite', store => store.put(value, id));
export const forget = () => transaction('readwrite', store => store.delete('key'));
export const clearBridge = () => transaction('readwrite', store => store.delete('bridge'));
