import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { projectPath } from '../project-paths.mjs';

const defaultModels = new Map([
  ['openai','gpt-4.1-mini'],
  ['gemini','gemini-3.1-flash-lite'],
]);
const validModel = /^(?!sk-)[a-z0-9][a-z0-9_.:-]{0,119}$/i;
const validKey = /^[a-zA-Z0-9._-]{12,512}$/;
const invalid = message => Object.assign(new Error(message), {status:400});

function providerForKey(key) {
  if (/^(?:AIza|AQ\.)/.test(key)) return 'gemini';
  if (key.startsWith('sk-')) return 'openai';
}

export function createAssistantProvider(file = projectPath('.local/assistant-runtime/openai-provider.json')) {
  let current = readFile(file,'utf8').then(raw => {
    const {apiKey,model,provider} = JSON.parse(raw);
    if (typeof apiKey !== 'string' || !validKey.test(apiKey) || typeof model !== 'string' || model === apiKey || !validModel.test(model)) return null;
    const keyProvider = providerForKey(apiKey);
    const selected = provider ?? keyProvider ?? (model.startsWith('gemini-') ? 'gemini' : 'openai');
    return defaultModels.has(selected) && (!keyProvider || keyProvider === selected)
      ? {apiKey,model,provider:selected} : null;
  }).catch(() => null);
  let pending = Promise.resolve();

  async function status() {
    const configured = await current;
    const provider = configured?.provider ?? 'openai';
    return {configured:Boolean(configured),provider,model:configured?.model ?? defaultModels.get(provider)};
  }

  function change(work) {
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }

  return {
    config:() => current,
    status,
    save({apiKey,model,provider}) {
      return change(async () => {
        const previous = await current;
        if (apiKey !== undefined && typeof apiKey !== 'string') throw invalid('Ingresa una clave API válida.');
        const newKey = apiKey?.trim();
        const keyProvider = newKey && providerForKey(newKey);
        const selected = provider === undefined ? keyProvider || previous?.provider || 'openai' : provider;
        if (!defaultModels.has(selected)) throw invalid('Selecciona un proveedor válido.');
        const sameProvider = previous?.provider === selected;
        const secret = newKey || (sameProvider ? previous.apiKey : undefined);
        if (!secret || !validKey.test(secret) || keyProvider && keyProvider !== selected) {
          throw invalid('Ingresa una clave API válida para el proveedor seleccionado.');
        }
        if (model !== undefined && typeof model !== 'string') throw invalid('Ingresa un identificador de modelo válido.');
        const nextModel = model?.trim() || (sameProvider ? previous.model : defaultModels.get(selected));
        if (nextModel === secret || !validModel.test(nextModel)) throw invalid('Ingresa un identificador de modelo válido.');
        const next = {apiKey:secret,model:nextModel,provider:selected};
        const temporary = `${file}.${randomUUID()}.tmp`;
        await mkdir(dirname(file),{recursive:true,mode:0o700});
        try {
          await writeFile(temporary,JSON.stringify(next),{flag:'wx',mode:0o600});
          await rename(temporary,file);
        } finally {
          await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
        }
        current = Promise.resolve(next);
        return status();
      });
    },
    remove() {
      return change(async () => {
        await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
        current = Promise.resolve(null);
        return status();
      });
    },
  };
}
