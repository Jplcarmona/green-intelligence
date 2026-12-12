import { projectPath } from '../project-paths.mjs';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';

const run = promisify(execFile);
const root = projectPath('.local/postgresql');
const data = join(root,'data');
const log = join(root,'postgres.log');
const address = '127.0.0.1';
const owner = 'green_cluster_owner';
const appUser = 'green_app';
const database = 'green_intelligence';

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function tools() {
  if (process.env.GREEN_PG_BIN) {
    const folder = resolve(process.env.GREEN_PG_BIN);
    const suffix = process.platform === 'win32' ? '.exe' : '';
    return { pg_ctl:join(folder,`pg_ctl${suffix}`), initdb:join(folder,`initdb${suffix}`) };
  }
  if (process.platform === 'win32' && process.arch === 'x64') {
    try { return await import('@embedded-postgres/windows-x64'); }
    catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
  }
  throw new Error('Instala las dependencias con npm o configura GREEN_PG_BIN con los binarios de PostgreSQL.');
}

async function readSecrets() {
  const path = join(root,'credentials.json');
  const valid = /^[A-Za-z0-9_-]{43}$/;
  if (!await exists(path)) {
    if (await exists(join(data,'PG_VERSION'))) {
      throw new Error('Falta el archivo de credenciales del clúster local. Restaura su respaldo.');
    }
    const secrets = {
      owner: randomBytes(32).toString('base64url'),
      application: randomBytes(32).toString('base64url'),
    };
    await writeFile(path,JSON.stringify(secrets),{encoding:'utf8',mode:0o600,flag:'wx'}).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  const secrets = JSON.parse(await readFile(path,'utf8'));
  if (!valid.test(secrets.owner) || !valid.test(secrets.application)) {
    throw new Error('El archivo de credenciales de PostgreSQL local es inválido.');
  }
  return secrets;
}

async function runTool(command, args, timeout = 30000) {
  return run(command,args,{windowsHide:true,timeout,encoding:'utf8'});
}

async function initialize(initdb, password) {
  if (await exists(join(data,'PG_VERSION'))) return;
  const passwordFile = join(root,`init-${process.pid}.txt`);
  await writeFile(passwordFile,`${password}\n`,{mode:0o600,flag:'wx'});
  try {
    await runTool(initdb,[
      '-D',data,'--username',owner,'--pwfile',passwordFile,
      '--auth=scram-sha-256','--encoding=UTF8','--locale=C','--no-instructions',
    ],90000);
  } catch (error) {
    throw new Error('No se pudo inicializar el clúster de PostgreSQL de Green Intelligence.',{cause:error});
  } finally {
    await unlink(passwordFile);
  }
}

async function start(pgCtl, port) {
  try {
    await runTool(pgCtl,['status','-D',data]);
    return;
  } catch (error) {
    if (error.code !== 3) throw new Error('No se pudo consultar el estado de PostgreSQL local.',{cause:error});
  }
  try {
    await runTool(pgCtl,[
      'start','-D',data,'-l',log,'-w','-t','20',
      '-o',`-h ${address} -p ${port}`,
    ],25000);
  } catch (error) {
    throw new Error('PostgreSQL local no pudo iniciar. Consulta .local/postgresql/postgres.log.',{cause:error});
  }
}

async function prepareDatabase(port,secrets) {
  const client = new pg.Client({
    host:address,port,user:owner,password:secrets.owner,database:'postgres',connectionTimeoutMillis:5000,
  });
  try {
    await client.connect();
    const { rows:[config] } = await client.query('SHOW data_directory');
    const actual = resolve(config.data_directory);
    if (process.platform === 'win32' ? actual.toLowerCase() !== data.toLowerCase() : actual !== data) {
      throw new Error('La conexión no corresponde al clúster dedicado de Green Intelligence.');
    }
    await client.query('SELECT pg_advisory_lock(91321520)');
    const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1',[appUser]);
    if (!role.rowCount) {
      // The password is generated locally and checked against a base64url alphabet.
      await client.query(`CREATE ROLE ${appUser} LOGIN PASSWORD '${secrets.application}'`);
    }
    const db = await client.query('SELECT 1 FROM pg_database WHERE datname = $1',[database]);
    if (!db.rowCount) await client.query(`CREATE DATABASE ${database} OWNER ${appUser}`);
  } finally {
    await client.end();
  }
}

export async function prepareLocalPostgres() {
  const port = Number(process.env.GREEN_PG_PORT ?? 55432);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('GREEN_PG_PORT debe ser un puerto TCP válido.');
  const { initdb, pg_ctl } = await tools();
  await mkdir(root,{recursive:true,mode:0o700});
  const secrets = await readSecrets();
  await initialize(initdb,secrets.owner);
  try {
    await prepareDatabase(port,secrets);
  } catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error;
    await start(pg_ctl,port);
    await prepareDatabase(port,secrets);
  }
  return `postgresql://${appUser}:${secrets.application}@${address}:${port}/${database}`;
}
