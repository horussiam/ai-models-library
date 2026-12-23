#!/usr/bin/env node
// Regenerates data/models.json from live, key-free public sources.
//   node scripts/build-data.mjs
// Sources:
//   - OpenRouter public models API (no key): model ids, names, pricing, context, modalities
//   - Hugging Face public models API (no key): open-weight models per pipeline tag
//   - data/curated.json: hand-maintained entries for tools with no public API
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'data/models.json');

const OPENROUTER = 'https://openrouter.ai/api/v1/models';
const HF = 'https://huggingface.co/api/models';

// Hugging Face pipeline tags -> our use categories.
const HF_QUERIES = [
  { tag: 'text-generation', cat: 'chat', limit: 20 },
  { tag: 'image-text-to-text', cat: 'chat', limit: 8 },
  { tag: 'text-to-image', cat: 'image', limit: 15 },
  { tag: 'text-to-video', cat: 'video', limit: 12 },
  { tag: 'text-to-speech', cat: 'audio', limit: 10 },
  { tag: 'automatic-speech-recognition', cat: 'audio', limit: 10 },
  { tag: 'text-to-audio', cat: 'audio', limit: 8 },
  { tag: 'feature-extraction', cat: 'embeddings', limit: 12 },
  { tag: 'sentence-similarity', cat: 'embeddings', limit: 8 },
];

const CODE_RE = /\b(coder|coding|code|devstral|codestral|swe-?bench|software engineering)\b/i;
// Skip adult / gore-oriented community finetunes: a general directory does not need them.
const BLOCK_RE = /(uncensored|nsfw|hentai|porn|erotic|abiterat|abliterat|deepfake|gore)/i;

function catFromName(...parts) {
  const s = parts.filter(Boolean).join(' ');
  return CODE_RE.test(s) ? 'code' : null;
}

function pricePerMillion(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null; // negative = variable / BYOK, not a real price
  return Math.round(n * 1e6 * 10000) / 10000;
}

function trim(text, n = 240) {
  if (!text) return '';
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > n ? clean.slice(0, n - 1).trimEnd() + '…' : clean;
}

function providerFromName(name, fallbackId) {
  const m = /^([^:]{1,60}):\s/.exec(name || '');
  if (m) return m[1].trim();
  const slash = (fallbackId || '').split('/')[0];
  return slash || 'غير معروف';
}

async function getJSON(url, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': 'ai-models-directory/1.0 (+github.com/mahrous-siam)' },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.warn(`  ${label}: attempt ${attempt} failed (${err.message})`);
      if (attempt === 3) return null;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  return null;
}

function normalizeOpenRouter(raw) {
  const models = [];
  const diag = { zero: 0, negative: 0, missingPrice: 0, embed: 0 };
  for (const m of raw) {
    if (!m?.id) continue;
    const p = m.pricing || {};
    const inRaw = Number(p.prompt);
    const outRaw = Number(p.completion);
    const variable = inRaw < 0 || outRaw < 0;
    if (variable) diag.negative++;
    const priceIn = pricePerMillion(p.prompt);
    const priceOut = pricePerMillion(p.completion);
    if (priceIn === null && priceOut === null) diag.missingPrice++;
    const requestPrice = Number(p.request) > 0 ? Number(p.request) : null;
    const perItemPrice = Number(p.image_output) > 0 || Number(p.audio_output) > 0;
    // Zero token price is only "free" when there is no per-request or per-item charge:
    // e.g. google/lyria-4 shows 0 for tokens but bills $0.10 per song.
    const free = !variable && priceIn === 0 && priceOut === 0 && !requestPrice && !perItemPrice;

    const arch = m.architecture || {};
    const outMods = arch.output_modalities || [];
    const inMods = arch.input_modalities || [];
    const cats = new Set();
    if (outMods.includes('image')) cats.add('image');
    if (outMods.includes('video')) cats.add('video');
    if (outMods.includes('audio')) cats.add('audio');
    if (outMods.includes('text') || outMods.length === 0) cats.add('chat');
    const codeCat = catFromName(m.id, m.name, trim(m.description, 400));
    if (codeCat) cats.add(codeCat);
    if (/embed/i.test(m.id) || (m.endpoints || []).some((e) => /embeddings/.test(e))) {
      cats.add('embeddings');
      diag.embed++;
    }
    if (free) diag.zero++;

    models.push({
      id: `openrouter:${m.id}`,
      slug: m.id,
      name: m.name || m.id,
      provider: providerFromName(m.name, m.id),
      source: 'openrouter',
      status: variable ? 'variable' : free ? 'free' : 'paid',
      open_weights: Boolean(m.is_open_weight),
      price_in: priceIn,
      price_out: priceOut,
      price_request: requestPrice,
      context: m.context_length || (m.top_provider && m.top_provider.context_length) || null,
      categories: [...cats],
      input: inMods,
      output: outMods,
      created: m.created ? new Date(m.created * 1000).toISOString() : null,
      description: trim(m.description),
      hf_id: m.hugging_face_id || null,
      url: `https://openrouter.ai/${m.canonical_slug || m.id}`,
      downloads: null,
      likes: null,
      updated: null,
    });
  }
  return { models, diag };
}

async function fetchHF() {
  const byId = new Map();
  for (const q of HF_QUERIES) {
    const url = `${HF}?filter=${encodeURIComponent(q.tag)}&sort=downloads&direction=-1&limit=${q.limit}`;
    const rows = await getJSON(url, `HF ${q.tag}`);
    if (!Array.isArray(rows)) continue;
    for (const r of rows) {
      if (!r?.id || r.private) continue;
      if (BLOCK_RE.test(r.id)) continue;
      const existing = byId.get(r.id);
      if (existing) {
        if (!existing.categories.includes(q.cat)) existing.categories.push(q.cat);
        continue;
      }
      const cats = [q.cat];
      if (catFromName(r.id)) cats.push('code');
      byId.set(r.id, {
        id: `hf:${r.id}`,
        slug: r.id,
        name: r.id,
        provider: r.author || r.id.split('/')[0],
        source: 'huggingface',
        status: 'open',
        open_weights: true,
        price_in: null,
        price_out: null,
        context: null,
        categories: cats,
        input: [],
        output: [],
        created: r.createdAt || null,
        description: '',
        hf_id: r.id,
        url: `https://huggingface.co/${r.id}`,
        downloads: typeof r.downloads === 'number' ? r.downloads : null,
        likes: typeof r.likes === 'number' ? r.likes : null,
        updated: r.lastModified || null,
        pipeline_tag: r.pipeline_tag || null,
        gated: r.gated || false,
        params: null,
        license: null,
      });
    }
    console.log(`  HF ${q.tag}: ${rows.length}`);
  }
  // Detail pass: the list endpoint often omits lastModified, and carries no size/license.
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 8) {
    const batch = ids.slice(i, i + 8);
    const details = await Promise.all(
      batch.map((id) =>
        getJSON(`${HF}/${id.split('/').map(encodeURIComponent).join('/')}`, `HF detail ${id}`).catch(() => null)
      )
    );
    batch.forEach((id, k) => {
      const d = details[k];
      const m = byId.get(id);
      if (!d || !m) return;
      if (d.lastModified) m.updated = d.lastModified;
      const total = d.safetensors && typeof d.safetensors.total === 'number' ? d.safetensors.total : null;
      if (total) m.params = total;
      const lic = d.cardData && d.cardData.license;
      if (typeof lic === 'string') m.license = lic;
      if (typeof d.gated === 'string' || d.gated === true) m.gated = true;
    });
  }
  console.log(`  HF details: ${ids.length} fetched`);
  return [...byId.values()];
}

async function main() {
  console.log('Fetching OpenRouter models…');
  const orRaw = await getJSON(OPENROUTER, 'OpenRouter');
  let orModels = [];
  let orDiag = {};
  if (orRaw && Array.isArray(orRaw.data)) {
    const out = normalizeOpenRouter(orRaw.data);
    orModels = out.models;
    orDiag = out.diag;
    console.log(`  OpenRouter: ${orModels.length} models (zero-price ${orDiag.zero}, negative ${orDiag.negative})`);
  } else {
    console.warn('  OpenRouter unavailable — keeping previous OpenRouter rows if any.');
  }

  console.log('Fetching Hugging Face models…');
  const hfModels = await fetchHF();
  console.log(`  Hugging Face: ${hfModels.length} models`);

  let curated = [];
  try {
    curated = JSON.parse(await readFile(resolve(ROOT, 'data/curated.json'), 'utf8'));
  } catch (err) {
    console.warn('  curated.json missing or invalid:', err.message);
  }
  const curatedModels = curated.map((c) => ({
    id: `curated:${c.slug}`,
    slug: c.slug,
    name: c.name,
    provider: c.vendor,
    source: 'curated',
    status: c.pricing === 'paid' ? 'paid' : c.pricing === 'free' ? 'free' : 'freemium',
    open_weights: Boolean(c.open_weights),
    price_in: null,
    price_out: null,
    context: null,
    categories: c.categories || [],
    input: [],
    output: [],
    created: null,
    description: c.description_ar || '',
    hf_id: null,
    url: c.url,
    downloads: null,
    likes: null,
    updated: c.checked || null,
  }));

  // If OpenRouter was down, keep whatever the previous file had so the site is not emptied.
  let previous = null;
  if (!orModels.length) {
    try {
      const prev = JSON.parse(await readFile(OUT, 'utf8'));
      previous = (prev.models || []).filter((m) => m.source === 'openrouter');
      console.warn(`  Falling back to ${previous.length} OpenRouter rows from the previous build.`);
    } catch {}
  }

  const all = [...(orModels.length ? orModels : previous || []), ...hfModels, ...curatedModels];
  const counts = {
    total: all.length,
    openrouter: all.filter((m) => m.source === 'openrouter').length,
    huggingface: all.filter((m) => m.source === 'huggingface').length,
    curated: all.filter((m) => m.source === 'curated').length,
    free: all.filter((m) => m.status === 'free').length,
    paid: all.filter((m) => m.status === 'paid').length,
    variable: all.filter((m) => m.status === 'variable').length,
    open: all.filter((m) => m.status === 'open').length,
    freemium: all.filter((m) => m.status === 'freemium').length,
  };
  const perCategory = {};
  for (const m of all) for (const c of m.categories) perCategory[c] = (perCategory[c] || 0) + 1;

  const payload = {
    generated_at: new Date().toISOString(),
    sources: {
      openrouter: orModels.length ? 'live' : previous ? 'cached' : 'unavailable',
      huggingface: hfModels.length ? 'live' : 'unavailable',
      curated: curated.length ? 'static' : 'unavailable',
    },
    counts,
    per_category: perCategory,
    models: all,
  };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload));
  console.log('Wrote', OUT);
  console.log(JSON.stringify({ counts, perCategory }, null, 1));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
