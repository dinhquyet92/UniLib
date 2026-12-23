import { createApp } from './app.js';
import { loadConfig } from './config.js';

const { port } = loadConfig();
const app = await createApp();
await app.listen(port, '0.0.0.0');
console.log(`UniLib API: cổng ${port}`);
