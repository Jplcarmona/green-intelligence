import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openRelationalStore } from './postgres-storage.mjs';
import { initializeSupplierCatalog } from '../core/suppliers.mjs';

export async function openStorage({ file, databaseUrl, databasePool, seed }) {
  async function read() {
    const stored = JSON.parse(await readFile(file, 'utf8'));
    initializeSupplierCatalog(stored.state);
    return stored;
  }
  if (databaseUrl || databasePool) {
    const pool = databasePool ?? await connectPostgres(databaseUrl);
    try {
      return await openRelationalStore(pool, async () => {
        try { return await read(); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          return { revision: 1, state: await seed() };
        }
      });
    } catch (error) {
      await pool.end().catch(() => {});
      throw error;
    }
  }
  await mkdir(dirname(file), { recursive: true });
  async function write(state, initial = false) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const next = { revision: state.revision + 1, state: state.state };
    await writeFile(temporary, JSON.stringify(next), { encoding: 'utf8', flag: 'wx' });
    try {
      if (initial) {
        // A second local instance may already have initialized this store.
        try { await link(temporary, file); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      } else {
        await rename(temporary, file);
      }
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  try {
    await read();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await write({ revision: 0, state: await seed() }, true);
  }
  return { kind: 'local', read, replace: state => write(state) };
}

async function connectPostgres(connectionString) {
  let pg;
  try {
    pg = await import('pg');
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error('El modo PostgreSQL requiere instalar el controlador pg.');
  }
  return new pg.default.Pool({ connectionString, connectionTimeoutMillis: 4000, allowExitOnIdle: true });
}
