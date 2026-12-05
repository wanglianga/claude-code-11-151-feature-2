import type { BatchRun, ChannelRecord, CodeDef } from './types';

/**
 * IndexedDB 持久化：保存码定义、逐位信道操作记录与批量实验结果。
 * 草稿不入库（仅当前会话），正式发布的 CodeDef 才持久化。
 */
const DB_NAME = 'binary-linear-code-lab';
const DB_VERSION = 1;
const STORE_CODES = 'codes';
const STORE_CHANNELS = 'channels';
const STORE_BATCHES = 'batches';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CODES)) {
        db.createObjectStore(STORE_CODES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CHANNELS)) {
        const s = db.createObjectStore(STORE_CHANNELS, { keyPath: 'id' });
        s.createIndex('codeId', 'codeId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BATCHES)) {
        const s = db.createObjectStore(STORE_BATCHES, { keyPath: 'id' });
        s.createIndex('codeId', 'codeId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export const storage = {
  async putCode(code: CodeDef): Promise<void> {
    await tx(STORE_CODES, 'readwrite', (s) => s.put(code));
  },
  async listCodes(): Promise<CodeDef[]> {
    return tx(STORE_CODES, 'readonly', (s) => s.getAll() as IDBRequest<CodeDef[]>);
  },
  async getCode(id: string): Promise<CodeDef | undefined> {
    return tx(STORE_CODES, 'readonly', (s) => s.get(id) as IDBRequest<CodeDef | undefined>);
  },
  async deleteCode(id: string): Promise<void> {
    await tx(STORE_CODES, 'readwrite', (s) => s.delete(id));
  },

  async putChannel(record: ChannelRecord): Promise<void> {
    await tx(STORE_CHANNELS, 'readwrite', (s) => s.put(record));
  },
  async listChannels(codeId?: string): Promise<ChannelRecord[]> {
    const all = await tx(STORE_CHANNELS, 'readonly', (s) => s.getAll() as IDBRequest<ChannelRecord[]>);
    return codeId ? all.filter((r) => r.codeId === codeId) : all;
  },
  async deleteChannel(id: string): Promise<void> {
    await tx(STORE_CHANNELS, 'readwrite', (s) => s.delete(id));
  },

  async putBatch(run: BatchRun): Promise<void> {
    await tx(STORE_BATCHES, 'readwrite', (s) => s.put(run));
  },
  async listBatches(codeId?: string): Promise<BatchRun[]> {
    const all = await tx(STORE_BATCHES, 'readonly', (s) => s.getAll() as IDBRequest<BatchRun[]>);
    return codeId ? all.filter((r) => r.codeId === codeId) : all;
  }
};
