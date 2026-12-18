import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fetchAll, shortlist, readLinks } from './lib.js';
import { buildProfile, scoreJobs } from './ai.js';

const PORT = process.env.PORT || 3000;
const DATA = new URL('./data/', import.meta.url);
await mkdir(DATA, { recursive: true });

const load = (name) => readFile(new URL(name, DATA), 'utf8').then(JSON.parse, () => null);
const save = (name, obj) => writeFile(new URL(name, DATA), JSON.stringify(obj, null, 2));

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 20e6) throw new Error('Upload too large (20 MB max)');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

const routes = {
  'GET /': async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(await readFile(new URL('./index.html', import.meta.url)));
  },
  // Settings + Claude's profile, without the stored resume bytes.
  'GET /api/state': async () => {
    const s = await load('settings.json');
    return { settings: s && { ...s, resumeBase64: undefined, hasResume: !!s.resumeBase64 }, profile: await load('profile.json'), results: await load('results.json') };
  },
  'POST /api/profile': async (req) => {
    const input = await body(req);
    const old = (await load('settings.json')) || {};
    const settings = { ...old, ...input, resumeBase64: input.resumeBase64 || old.resumeBase64 };
    if (!settings.resumeBase64) throw new Error('Upload your resume (PDF) first');
    await save('settings.json', settings);
    const linksText = await readLinks(settings.github, settings.portfolio);
    const profile = await buildProfile({ ...settings, linksText });
    await save('profile.json', profile);
    return { profile };
  },
  'POST /api/search': async () => {
    const settings = await load('settings.json');
    const profile = await load('profile.json');
    if (!profile) throw new Error('Build your profile first');
    const { jobs, errors } = await fetchAll(profile.search_keywords.slice(0, 4), settings.country);
    const picked = shortlist(jobs, profile, { country: settings.country });
    const scored = picked.length ? await scoreJobs(profile, picked, settings) : [];
    const results = { at: new Date().toISOString(), found: jobs.length, shortlisted: picked.length, errors, jobs: scored };
    await save('results.json', results);
    return results;
  },
};

http.createServer(async (req, res) => {
  const route = routes[`${req.method} ${req.url.split('?')[0]}`];
  if (!route) return res.writeHead(404).end('Not found');
  try {
    const out = await route(req, res);
    if (out !== undefined) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Job finder on http://localhost:${PORT}`)); // localhost only: you are the only user
