import { writeFile } from 'node:fs/promises';

const url = JSON.stringify(process.env.SUPABASE_URL ?? '');
const anonKey = JSON.stringify(process.env.SUPABASE_ANON_KEY ?? '');
const output = new URL('../VelocityX_Web/supabase-config.js', import.meta.url);

await writeFile(output, `window.VX_SUPABASE = { url: ${url}, anonKey: ${anonKey} };\n`);
