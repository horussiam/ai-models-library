/* دليل موديلات الذكاء الاصطناعي — منطق الواجهة */
(() => {
  'use strict';

  const PAGE = 60;
  const SEEN_KEY = 'amd.seen.v1';
  const LIVE_KEY = 'amd.live.v1';
  const POLL_MS = 60000;
  const ARRIVAL_DAYS = 30;
  const LIVE_URL = 'https://openrouter.ai/api/v1/models';
  const CODE_RE = /\b(coder|coding|code|devstral|codestral|swe-?bench|software engineering)\b/i;

  const CATS = [
    { key: 'chat', label: 'شات' },
    { key: 'code', label: 'كود' },
    { key: 'image', label: 'صور' },
    { key: 'video', label: 'فيديو' },
    { key: 'audio', label: 'صوت' },
    { key: 'embeddings', label: 'إمبدنجز' },
  ];
  const CAT_LABEL = Object.fromEntries(CATS.map((c) => [c.key, c.label]));

  const STATUS = [
    { key: 'all', label: 'الكل' },
    { key: 'free', label: 'مجاني' },
    { key: 'paid', label: 'مدفوع' },
    { key: 'open', label: 'مفتوح المصدر' },
    { key: 'freemium', label: 'فيه نسخة مجانية' },
    { key: 'variable', label: 'تسعير متغيّر' },
  ];
  const STATUS_LABEL = {
    free: 'مجاني',
    paid: 'مدفوع',
    open: 'مفتوح المصدر',
    freemium: 'فيه مجاني',
    variable: 'تسعير متغيّر',
  };
  const SOURCE_LABEL = {
    openrouter: 'OpenRouter',
    huggingface: 'Hugging Face',
    curated: 'قائمة منسّقة',
  };
  const HF_TASK_LABEL = {
    'text-generation': 'توليد نص',
    'image-text-to-text': 'فهم صورة + نص',
    'text-to-image': 'نص ← صورة',
    'text-to-video': 'نص ← فيديو',
    'text-to-speech': 'نص ← صوت',
    'automatic-speech-recognition': 'تفريغ صوت',
    'text-to-audio': 'نص ← صوت/موسيقى',
    'feature-extraction': 'استخراج تمثيلات',
    'sentence-similarity': 'تشابه جمل',
  };

  const state = { q: '', status: 'all', cat: 'all', ctx: 'all', provider: 'all', source: 'all', sort: 'new', shown: PAGE };
  let DATA = null;
  let MODELS = [];
  let filtered = [];

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };

  /* ---------- formatting ---------- */
  const nf = new Intl.NumberFormat('ar-EG-u-nu-latn');
  const nfEn = new Intl.NumberFormat('en-US');

  function fmtCtx(n) {
    if (!n) return null;
    if (n < 1000) return String(n);
    if (n < 1e6) return `${Math.round(n / 1000)}K`;
    const m = n / 1e6;
    return `${m >= 10 ? m.toFixed(0) : m.toFixed(m >= 2 ? 1 : 2)}M`;
  }
  function fmtMoney(v) {
    if (v === null || v === undefined) return null;
    if (v === 0) return '0';
    if (v >= 100) return `$${v.toFixed(0)}`;
    if (v >= 1) return `$${v.toFixed(2).replace(/\.?0+$/, '')}`;
    return `$${v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
  }
  function fmtCount(n) {
    if (n === null || n === undefined) return null;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}K`;
    return nfEn.format(n);
  }
  function fmtParams(n) {
    if (!n) return null;
    if (n >= 1e12) return `${(n / 1e12).toFixed(1).replace(/\.0$/, '')}T`;
    if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(0)}M`;
    return nfEn.format(n);
  }
  const dateFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Cairo' });
  const dateFmtShort = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Cairo' });
  function fmtDate(iso, short) {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return (short ? dateFmtShort : dateFmt).format(d);
  }

  const timeFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Africa/Cairo' });
  function fmtTime(iso) {
    const d = iso ? new Date(iso) : new Date();
    return timeFmt.format(d);
  }
  function pricePerMillion(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 1e6 * 10000) / 10000;
  }
  const providerOf = (name, id) => {
    const m = /^([^:]{1,60}):\s/.exec(name || '');
    return m ? m[1].trim() : (id || '').split('/')[0] || 'غير معروف';
  };

  /* ---------- live polling: normalize + first-seen ---------- */
  function normalizeLive(m) {
    const p = m.pricing || {};
    const variable = Number(p.prompt) < 0 || Number(p.completion) < 0;
    const priceIn = pricePerMillion(p.prompt);
    const priceOut = pricePerMillion(p.completion);
    const requestPrice = Number(p.request) > 0 ? Number(p.request) : null;
    const perItem = Number(p.image_output) > 0 || Number(p.audio_output) > 0;
    const free = !variable && priceIn === 0 && priceOut === 0 && !requestPrice && !perItem;
    const arch = m.architecture || {};
    const outMods = arch.output_modalities || [];
    const cats = new Set();
    if (outMods.includes('image')) cats.add('image');
    if (outMods.includes('video')) cats.add('video');
    if (outMods.includes('audio')) cats.add('audio');
    if (outMods.includes('text') || !outMods.length) cats.add('chat');
    if (CODE_RE.test(`${m.id} ${m.name || ''} ${(m.description || '').slice(0, 400)}`)) cats.add('code');
    const desc = String(m.description || '').replace(/\s+/g, ' ').trim();
    return {
      id: `openrouter:${m.id}`,
      slug: m.id,
      name: m.name || m.id,
      provider: providerOf(m.name, m.id),
      source: 'openrouter',
      status: variable ? 'variable' : free ? 'free' : 'paid',
      open_weights: Boolean(m.is_open_weight),
      price_in: priceIn,
      price_out: priceOut,
      price_request: requestPrice,
      context: m.context_length || (m.top_provider && m.top_provider.context_length) || null,
      categories: [...cats],
      input: arch.input_modalities || [],
      output: outMods,
      created: m.created ? new Date(m.created * 1000).toISOString() : null,
      description: desc.length > 240 ? desc.slice(0, 239).trimEnd() + '…' : desc,
      hf_id: m.hugging_face_id || null,
      url: `https://openrouter.ai/${m.canonical_slug || m.id}`,
      downloads: null, likes: null, updated: null,
    };
  }

  function seenMap() {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch { return {}; }
  }
  function saveSeen(map) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(map)); } catch {}
  }
  function seedSeen() {
    const map = seenMap();
    let dirty = false;
    for (const m of MODELS) {
      if (!map[m.slug]) { map[m.slug] = DATA.generated_at || new Date().toISOString(); dirty = true; }
      m.first_seen = map[m.slug];
    }
    if (dirty) saveSeen(map);
  }

  let pollTimer = null;
  let backoff = POLL_MS;
  let lastPollOk = null;
  let lastPollNew = 0;

  /* ---------- chips ---------- */
  function buildChips() {
    const statusWrap = $('statusChips');
    statusWrap.append(el('span', 'lbl', 'التسعير:'));
    for (const s of STATUS) {
      const b = el('button', 'chip', s.label);
      b.type = 'button';
      b.dataset.status = s.key;
      b.setAttribute('aria-pressed', String(state.status === s.key));
      b.addEventListener('click', () => { state.status = s.key; state.shown = PAGE; syncChips(); apply(); });
      statusWrap.append(b);
    }

    const catWrap = $('catChips');
    catWrap.append(el('span', 'lbl', 'الاستخدام:'));
    const all = el('button', 'chip', 'الكل');
    all.type = 'button';
    all.dataset.cat = 'all';
    all.setAttribute('aria-pressed', 'true');
    all.addEventListener('click', () => { state.cat = 'all'; state.shown = PAGE; syncChips(); apply(); });
    catWrap.append(all);
    for (const c of CATS) {
      const b = el('button', 'chip', c.label);
      b.type = 'button';
      b.dataset.cat = c.key;
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { state.cat = c.key; state.shown = PAGE; syncChips(); apply(); });
      catWrap.append(b);
    }
  }

  function syncChips() {
    document.querySelectorAll('#statusChips .chip').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.status === state.status));
    });
    document.querySelectorAll('#catChips .chip').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.cat === state.cat));
    });
  }

  function chipCounts() {
    const statusCount = {};
    for (const m of MODELS) statusCount[m.status] = (statusCount[m.status] || 0) + 1;
    document.querySelectorAll('#statusChips .chip').forEach((b) => {
      const k = b.dataset.status;
      const n = k === 'all' ? MODELS.length : statusCount[k] || 0;
      b.querySelector('.n')?.remove();
      b.append(el('span', 'n', nf.format(n)));
    });
    const catCount = {};
    for (const m of MODELS) for (const c of m.categories || []) catCount[c] = (catCount[c] || 0) + 1;
    document.querySelectorAll('#catChips .chip').forEach((b) => {
      const k = b.dataset.cat;
      const n = k === 'all' ? MODELS.length : catCount[k] || 0;
      b.querySelector('.n')?.remove();
      b.append(el('span', 'n', nf.format(n)));
    });
  }

  /* ---------- providers ---------- */
  function buildProviders() {
    const counts = new Map();
    for (const m of MODELS) counts.set(m.provider, (counts.get(m.provider) || 0) + 1);
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'));
    const sel = $('provider');
    sel.querySelectorAll('option:not([value="all"])').forEach((o) => o.remove());
    for (const [name, n] of sorted) {
      const o = el('option', null, `${name} (${n})`);
      o.value = name;
      sel.append(o);
    }
  }

  /* ---------- filtering ---------- */
  function ctxMatch(m, bucket) {
    if (bucket === 'all') return true;
    if (!m.context) return false;
    const c = m.context;
    if (bucket === 'lt8') return c < 8000;
    if (bucket === '8to32') return c >= 8000 && c < 32000;
    if (bucket === '32to128') return c >= 32000 && c < 128000;
    if (bucket === '128to1m') return c >= 128000 && c <= 1000000;
    if (bucket === 'gt1m') return c > 1000000;
    return true;
  }

  function matches(m) {
    const q = state.q.trim().toLowerCase();
    if (state.status !== 'all' && m.status !== state.status) return false;
    if (state.cat !== 'all' && !(m.categories || []).includes(state.cat)) return false;
    if (state.provider !== 'all' && m.provider !== state.provider) return false;
    if (state.source !== 'all' && m.source !== state.source) return false;
    if (!ctxMatch(m, state.ctx)) return false;
    if (q) {
      const hay = `${m.name} ${m.slug} ${m.provider} ${m.description || ''} ${(m.categories || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  const filterActive = () => Boolean(state.q.trim()) || ['status', 'cat', 'provider', 'source', 'ctx'].some((k) => state[k] !== 'all');

  function apply() {
    filtered = MODELS.filter(matches);

    const sorters = {
      new: (a, b) => (Date.parse(b.created || 0) || 0) - (Date.parse(a.created || 0) || 0) || a.name.localeCompare(b.name, 'en'),
      ctx: (a, b) => (b.context || -1) - (a.context || -1) || a.name.localeCompare(b.name, 'en'),
      downloads: (a, b) => (b.downloads || -1) - (a.downloads || -1) || (b.likes || -1) - (a.likes || -1) || a.name.localeCompare(b.name, 'en'),
      name: (a, b) => a.name.localeCompare(b.name, 'en'),
    };
    filtered.sort(sorters[state.sort] || sorters.new);

    renderGrid();
    renderMeta();
    renderArrivals();
    writeHash();
  }

  function renderMeta() {
    const meta = $('meta');
    const total = filtered.length;
    const shownN = Math.min(state.shown, total);
    const bits = [];
    bits.push(total === MODELS.length ? `بيظهر كل الـ${nf.format(total)} موديل` : `بيظهر ${nf.format(shownN)} من ${nf.format(total)} موديل`);
    if (state.ctx !== 'all') bits.push('فلتر الكونتكست بيشمل موديلات OpenRouter بس (اللي ليها قيمة معروفة)');
    if (state.status === 'open') bits.push('موديلات مفتوحة: التحميل مجاني، والتشغيل على حسابك');
    if (state.status === 'free') bits.push('سعرها صفر على OpenRouter وقت آخر تحديث');
    meta.textContent = bits.join(' · ');
    $('empty').hidden = total !== 0;
    $('more').hidden = shownN >= total;
  }

  /* ---------- cards ---------- */
  function cardFor(m, opts = {}) {
    const card = el('article', 'card');

    const top = el('div', 'card-top');
    const h = el('h3', 'mname', m.name);
    h.title = m.name;
    top.append(h);
    const badge = el('span', `badge ${m.status}`, STATUS_LABEL[m.status] || m.status);
    top.append(badge);
    card.append(top);

    const sub = el('div', 'sub');
    sub.append(el('span', null, m.provider));
    sub.append(el('span', 'dot', '·'));
    sub.append(el('span', null, SOURCE_LABEL[m.source] || m.source));
    if (m.pipeline_tag && HF_TASK_LABEL[m.pipeline_tag]) {
      sub.append(el('span', 'dot', '·'));
      sub.append(el('span', null, HF_TASK_LABEL[m.pipeline_tag]));
    }
    card.append(sub);

    const tags = el('div', 'tags');
    for (const c of m.categories || []) tags.append(el('span', 'tag', CAT_LABEL[c] || c));
    if (m.open_weights && m.source !== 'huggingface') tags.append(el('span', 'tag openw', 'أوزان مفتوحة'));
    if (opts.isNew) tags.append(el('span', 'tag new', 'جديد'));
    if (m.license && !/^(other|unknown|none)$/i.test(m.license)) {
      const lic = el('span', 'tag openw', m.license);
      lic.dir = 'ltr';
      tags.append(lic);
    }
    if (tags.childElementCount) card.append(tags);

    card.append(el('p', 'desc', m.description || (m.source === 'huggingface'
      ? 'موديل أوزان مفتوحة على Hugging Face. الوصف والترخيص وحجم الملفات على صفحة الموديل.'
      : 'الوصف مش متاح من المصدر.')));

    const facts = el('dl', 'facts');
    const fact = (label, value) => {
      if (value === null || value === undefined || value === '') return;
      const d = el('div');
      d.append(el('dt', null, label));
      d.append(el('dd', null, value));
      facts.append(d);
    };

    if (m.source === 'huggingface') {
      fact('التحميلات الشهرية', fmtCount(m.downloads));
      fact('إعجابات', fmtCount(m.likes));
      fact('حجم الموديل', fmtParams(m.params) ? `${fmtParams(m.params)} بارامتر` : null);
      fact('آخر تحديث', fmtDate(m.updated, true));
    } else {
      fact('الكونتكست', fmtCtx(m.context) ? `${fmtCtx(m.context)} توكن` : 'غير معروف');
      if (m.status === 'free') {
        fact('السعر', 'صفر');
      } else if (m.price_request) {
        fact('السعر', `${fmtMoney(m.price_request)} / طلب`);
      } else if (m.status === 'variable') {
        fact('السعر', 'متغيّر');
      } else {
        const i = fmtMoney(m.price_in);
        const o = fmtMoney(m.price_out);
        fact('سعر الدخل/1M', i || '—');
        fact('سعر الخرج/1M', o || '—');
      }
      if (m.created) fact('أضيف', fmtDate(m.created, true));
    }
    if (opts.firstSeen && m.first_seen) fact('أول رصد عندنا', fmtDate(m.first_seen, true));
    if (facts.childElementCount) card.append(facts);

    const foot = el('div', 'card-foot');
    const a = el('a', 'open-link', 'التفاصيل ↗');
    a.href = m.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    foot.append(a);
    foot.append(el('span', 'src-tag', m.source === 'curated' ? 'مراجعة ٢٣ ديسمبر ٢٠٢٦' : m.source === 'huggingface' ? 'أوزان مفتوحة' : 'عبر OpenRouter'));
    card.append(foot);

    return card;
  }

  function renderGrid() {
    const grid = $('grid');
    grid.textContent = '';
    const slice = filtered.slice(0, state.shown);
    const frag = document.createDocumentFragment();
    for (const m of slice) frag.append(cardFor(m));
    grid.append(frag);
  }

  /* ---------- arrivals ---------- */
  function arrivalsList() {
    const cutoff = Date.now() - ARRIVAL_DAYS * 864e5;
    const out = [];
    const seen = new Set();
    const push = (m) => { if (m && !seen.has(m.id)) { seen.add(m.id); out.push(m); } };
    MODELS.filter((m) => m.live_seen && matches(m)).sort((a, b) => (Date.parse(b.live_seen) || 0) - (Date.parse(a.live_seen) || 0)).forEach(push);
    MODELS.filter((m) => m.created && Date.parse(m.created) >= cutoff && matches(m))
      .sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0)).forEach(push);
    return out;
  }

  function renderArrivals() {
    const list = arrivalsList();
    const grid = $('arrivals');
    grid.textContent = '';
    const frag = document.createDocumentFragment();
    for (const m of list.slice(0, 6)) frag.append(cardFor(m, { firstSeen: true, isNew: Boolean(m.live_seen) }));
    grid.append(frag);
    $('arrivalsSection').hidden = list.length === 0 && filterActive();
    $('arrivalsEmpty').hidden = list.length > 0 || filterActive();
    const count = $('arrivalsCount');
    count.hidden = list.length === 0;
    count.textContent = `${nf.format(list.length)} موديل`;
  }

  /* ---------- live refresh ---------- */
  function setLiveText(msg) {
    const t = $('liveText');
    if (!state.live) { t.textContent = 'التحديث التلقائي متوقف — اضغط للتشغيل'; return; }
    if (msg) { t.textContent = msg; return; }
    if (!lastPollOk) { t.textContent = 'بيتفحص كل دقيقة…'; return; }
    t.textContent = lastPollNew > 0
      ? `${nf.format(lastPollNew)} جديد · آخر فحص ${fmtTime(lastPollOk.toISOString())}`
      : `آخر فحص ${fmtTime(lastPollOk.toISOString())} · كل دقيقة`;
  }

  function applyLive(rows) {
    const bySlug = new Map();
    for (const m of MODELS) if (m.source === 'openrouter') bySlug.set(m.slug, m);
    const map = seenMap();
    let added = 0;
    let changed = false;
    let newProvider = false;
    for (const r of rows) {
      if (!r || !r.id) continue;
      const live = normalizeLive(r);
      const existing = bySlug.get(r.id);
      if (existing) {
        if (existing.price_in !== live.price_in || existing.price_out !== live.price_out || existing.context !== live.context || existing.status !== live.status) {
          Object.assign(existing, { price_in: live.price_in, price_out: live.price_out, price_request: live.price_request, context: live.context, status: live.status });
          changed = true;
        }
      } else {
        const iso = new Date().toISOString();
        live.live_seen = iso;
        live.first_seen = iso;
        map[live.slug] = iso;
        MODELS.push(live);
        bySlug.set(live.slug, live);
        if (!document.querySelector(`#provider option[value="${CSS.escape(live.provider)}"]`)) newProvider = true;
        added++;
      }
    }
    if (added) {
      saveSeen(map);
      if (newProvider) buildProviders();
      chipCounts();
      renderStats();
      renderArrivals();
      apply();
    } else if (changed) {
      renderGrid();
    }
    return added;
  }

  async function pollLive() {
    if (!state.live || !navigator.onLine) { scheduleNext(POLL_MS); return; }
    try {
      const res = await fetch(LIVE_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const rows = Array.isArray(json.data) ? json.data : [];
      if (!rows.length) throw new Error('empty payload');
      lastPollNew = applyLive(rows);
      lastPollOk = new Date();
      backoff = POLL_MS;
      setLiveText();
    } catch (err) {
      backoff = Math.min(backoff * 2, 300000);
      setLiveText('التحديث مش شغال دلوقتي — بحاول تاني');
      console.warn('live refresh failed', err);
    }
    scheduleNext(backoff);
  }

  function scheduleNext(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      if (document.hidden) { scheduleNext(15000); return; }
      pollLive();
    }, ms);
  }

  function startLive() {
    const stored = localStorage.getItem(LIVE_KEY);
    state.live = stored === null ? true : stored === '1';
    $('live').setAttribute('aria-pressed', String(state.live));
    setLiveText();
    if (state.live) { pollLive(); } else { scheduleNext(POLL_MS); }
  }

  function toggleLive() {
    state.live = !state.live;
    try { localStorage.setItem(LIVE_KEY, state.live ? '1' : '0'); } catch {}
    $('live').setAttribute('aria-pressed', String(state.live));
    setLiveText();
    if (state.live) pollLive(); else clearTimeout(pollTimer);
  }

  /* ---------- header ---------- */
  function renderStats() {
    const c = {};
    for (const m of MODELS) c[m.status] = (c[m.status] || 0) + 1;
    c.total = MODELS.length;
    const stats = $('stats');
    stats.textContent = '';
    const add = (n, label) => {
      const s = el('span', 'stat');
      s.append(el('b', null, nf.format(n)));
      s.append(el('span', null, label));
      stats.append(s);
    };
    add(c.total || MODELS.length, 'موديل وأداة');
    add(c.free || 0, 'مجاني');
    add(c.open || 0, 'مفتوح المصدر');
    add((c.paid || 0) + (c.freemium || 0), 'مدفوع');
    add(c.variable || 0, 'تسعير متغيّر');
    add(CATS.length, 'تصنيف استخدام');
  }

  function renderNotes() {
    const list = $('notesList');
    list.textContent = '';
    const c = DATA.counts || {};
    const src = DATA.sources || {};
    const when = fmtDate(DATA.generated_at);
    const per = DATA.per_category || {};

    const item = (strong, rest) => {
      const li = el('li');
      li.append(el('b', null, strong));
      li.append(document.createTextNode(' ' + rest));
      list.append(li);
    };

    if (src.openrouter === 'live') {
      item(`OpenRouter (لايف): ${nf.format(c.openrouter)} موديل`, `بأسمائهم وأسعارهم وحجم الكونتكست بتاعهم، مسحوبين من API عام من غير مفتاح وقت آخر تحديث${when ? ' — ' + when : ''}.`);
    } else {
      item('OpenRouter: مش متاح وقت آخر تحديث', 'البيانات المعروضة هي آخر نسخة ناجحة من الملف، مش محدثة.');
    }
    if (src.huggingface === 'live') {
      item(`Hugging Face (لايف): ${nf.format(c.huggingface)} موديل مفتوح`, 'أعلى الموديلات تحميلًا في كل مهمة (توليد نص، صور، فيديو، صوت، إمبدنجز). دي أوزان مفتوحة للتحميل — مفيش لها سعر API على الموقع ده، والتشغيل بفلوس حسابك أو جهازك.');
    } else {
      item('Hugging Face: مش متاح وقت آخر تحديث', 'موديلات الأوزان المفتوحة ناقصة في النسخة دي.');
    }
    item(`قائمة منسّقة: ${nf.format(c.curated)} أداة`, 'أدوات معروفة ملهاش API عام (توليد صور/فيديو/صوت وشات). التسعير هنا تقديري (مجاني/فيه مجاني/مدفوع) بتاريخ ٢٣ ديسمبر ٢٠٢٦ — راجع الموقع الرسمي قبل ما تعتمد عليه.');
    item('تفصيل «مدفوع»:', `${nf.format(c.paid || 0)} موديل API مدفوع على OpenRouter + ${nf.format(c.freemium || 0)} أداة بخطة مجانية محدودة. و${nf.format(c.variable || 0)} موديل تسعيره متغيّر (راوترات بتحوّل لموديل تاني، سعرها بيتحدد وقت الطلب).`);
    const catBits = CATS.map((x) => `${x.label}: ${nf.format(per[x.key] || 0)}`).join(' · ');
    item('التوزيع على الاستخدام:', catBits + '.');
    item('التحديث اللحظي:', 'الصفحة بتسأل OpenRouter كل دقيقة (طول ما التاب مفتوح قدامك) عن أي موديل جديد، وبتقارن بالأسماء اللي شافتها قبل كده، فالجديد بيظهر في «وصل حديثاً» بوقت أول رصد. ده بيعمل تحميل بيانات في حدود ١ ميجا في الدقيقة — تقدر توقفه بزر التحديث جنب العنوان. الأسعار والكونتكست بيتحدثوا من نفس الفحص.');
    item('التحديث:', 'ملف البيانات بيتولّد بأمر واحد (node scripts/build-data.mjs) — مفيش أي رقم أو اسم مكتوب بإيد. موديلات Hugging Face بتتحدث مع الملف نفسه (كل ٦ ساعات عن طريق GitHub Actions)، مش كل دقيقة، لأن Hugging Face بينزل عليه آلاف الموديلات يوميًا ومفيش معنى لكلمة «جديد» هناك.');
  }

  /* ---------- wiring ---------- */
  function wire() {
    let t = null;
    $('q').addEventListener('input', (e) => {
      const v = e.target.value;
      $('qClear').hidden = !v;
      clearTimeout(t);
      t = setTimeout(() => { state.q = v; state.shown = PAGE; apply(); }, 140);
    });
    $('searchForm').addEventListener('submit', (e) => e.preventDefault());
    $('qClear').addEventListener('click', () => {
      $('q').value = ''; $('qClear').hidden = true; state.q = ''; state.shown = PAGE; apply(); $('q').focus();
    });
    $('live').addEventListener('click', toggleLive);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.live && (!lastPollOk || Date.now() - lastPollOk.getTime() > POLL_MS)) pollLive();
    });
    $('sort').addEventListener('change', (e) => { state.sort = e.target.value; state.shown = PAGE; apply(); });
    $('ctx').addEventListener('change', (e) => { state.ctx = e.target.value; state.shown = PAGE; apply(); });
    $('provider').addEventListener('change', (e) => { state.provider = e.target.value; state.shown = PAGE; apply(); });
    $('source').addEventListener('change', (e) => { state.source = e.target.value; state.shown = PAGE; apply(); });
    $('more').addEventListener('click', () => { state.shown += PAGE; renderGrid(); renderMeta(); });
    $('reset').addEventListener('click', () => {
      Object.assign(state, { q: '', status: 'all', cat: 'all', ctx: 'all', provider: 'all', source: 'all', sort: 'new', shown: PAGE });
      $('q').value = ''; $('qClear').hidden = true; $('sort').value = 'new'; $('ctx').value = 'all'; $('provider').value = 'all'; $('source').value = 'all';
      syncChips(); apply();
    });
  }

  function readHash() {
    const h = location.hash.replace(/^#/, '');
    if (!h) return;
    const p = new URLSearchParams(h);
    const pick = (k, allowed) => { const v = p.get(k); if (v && allowed.includes(v)) state[k] = v; };
    state.q = (p.get('q') || '').slice(0, 80);
    pick('status', STATUS.map((x) => x.key));
    pick('cat', ['all', ...CATS.map((x) => x.key)]);
    pick('ctx', ['all', 'lt8', '8to32', '32to128', '128to1m', 'gt1m']);
    pick('source', ['all', 'openrouter', 'huggingface', 'curated']);
    pick('sort', ['new', 'ctx', 'downloads', 'name']);
    const prov = p.get('provider');
    if (prov && MODELS.some((m) => m.provider === prov)) state.provider = prov;
  }

  function writeHash() {
    const p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    for (const k of ['status', 'cat', 'ctx', 'provider', 'source', 'sort']) {
      if (state[k] && state[k] !== 'all' && !(k === 'sort' && state[k] === 'new')) p.set(k, state[k]);
    }
    const h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }

  function syncInputs() {
    $('q').value = state.q;
    $('qClear').hidden = !state.q;
    $('sort').value = state.sort;
    $('ctx').value = state.ctx;
    $('provider').value = state.provider;
    $('source').value = state.source;
  }

  async function init() {
    try {
      const res = await fetch('data/models.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      DATA = await res.json();
      MODELS = DATA.models || [];
      buildChips();
      chipCounts();
      buildProviders();
      wire();
      readHash();
      syncInputs();
      syncChips();
      renderStats();
      renderNotes();
      seedSeen();
      apply();
      renderArrivals();
      startLive();
    } catch (err) {
      $('meta').textContent = 'مش قادر أحمّل بيانات الموديلات. حدّث الصفحة، ولو المشكلة فضلت يبقى ملف البيانات نفسه مش موجود.';
      $('notesList').textContent = '';
      console.error(err);
    }
  }

  init();
})();
