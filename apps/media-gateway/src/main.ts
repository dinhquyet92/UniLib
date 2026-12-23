import { createGateway } from './app.js';

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Thiếu biến môi trường ${name}`);
  return value;
}

const port = Number(process.env.PORT || 3002);
const app = createGateway({
  apiUrl: need('API_URL'),
  apiKey: need('MEDIA_GATEWAY_KEY'),
  s3Endpoint: need('S3_ENDPOINT'),
  secretsDir: process.env.SECRETS_DIR || '/run/secrets/unilib',
  allowHttp: process.env.ALLOW_HTTP === '1',
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void app.close());
await app.listen({ port, host: '0.0.0.0' });
console.log(`UniLib media-gateway: cổng ${port}`);
