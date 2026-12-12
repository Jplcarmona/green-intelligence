import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

export const projectUrl = relative => new URL(relative, root);
export const projectPath = relative => fileURLToPath(projectUrl(relative));
