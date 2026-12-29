import { buildApp } from './app.ts';

if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
const app = await buildApp();
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
