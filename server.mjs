import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer } from './src/server.mjs';

export { createServer } from './src/server.mjs';

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await startServer();
}
