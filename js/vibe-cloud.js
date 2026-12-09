// ====================================================
// Quick Vibe Poll — text processing + the four live layouts (cloud, pills, ranking, stream).
// Respondent text is untrusted: it only ever reaches the DOM through textContent.
// ====================================================

export const LAYOUTS = [
  { id: 'cloud',   icon: 'cloud',            label: 'เมฆคำ' },
  { id: 'pills',   icon: 'label',            label: 'ป้ายคำ' },
  { id: 'ranking', icon: 'bar_chart',        label: 'อันดับ' },
  { id: 'stream',  icon: 'dynamic_feed',     label: 'คำตอบล่าสุด' },
];
export const SENTIMENT_TH = { positive: 'บวก', negative: 'ลบ', mixed: 'ผสม', neutral: 'กลาง' };

// ---------- text ----------
const ZERO_WIDTH = /[​-‍⁠﻿]/g;
// Same rule as the engine's clean_text: a Thai character typed 3+ times collapses to one ("ดีมากกก").
const THAI_STRETCH = /([ก-๙])\1{2,}/gu;
const EDGE_PUNCT = /^[\p{P}\s]+|[\p{P}\s]+$/gu;
const EMOJI = /\p{Extended_Pictographic}/u;
const LABEL_MAX = 32;

export function cleanText(s) {
  return String(s ?? '').normalize('NFC').replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim().replace(THAI_STRETCH, '$1');
}

// Key used to group answers and to match hidden words.
export function termKey(s) {
  const lower = cleanText(s).toLowerCase();
  return lower.replace(EDGE_PUNCT, '') || lower;
}

const STOPWORDS = new Set([
  // Thai particles and function words
  'และ', 'แต่', 'ที่', 'ของ', 'ใน', 'ก็', 'จะ', 'ได้', 'ให้', 'มี', 'เป็น', 'ว่า', 'กับ', 'แล้ว', 'ไป', 'มา', 'อยู่', 'คือ',
  'นี้', 'นั้น', 'นี่', 'นั่น', 'ครับ', 'ค่ะ', 'คะ', 'ค่า', 'นะ', 'จ้า', 'จ้ะ', 'จ๊ะ', 'หรือ', 'เพราะ', 'ซึ่ง', 'โดย', 'จาก', 'ถึง',
  'อย่าง', 'เลย', 'มาก', 'การ', 'ความ', 'อีก', 'ยัง', 'ด้วย', 'เรา', 'ผม', 'ฉัน', 'คุณ', 'เขา', 'บ้าง', 'แค่', 'กว่า', 'ไหม',
  'มั้ย', 'หน่อย', 'เอง', 'ซะ', 'อะ', 'อ่ะ', 'ละ', 'ล่ะ', 'น่ะ', 'เนอะ', 'กัน', 'ทุก', 'ต้อง', 'ควร', 'ๆ',
  // English
  'a', 'an', 'the', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on', 'for', 'with',
  'it', 'its', "it's", 'this', 'that', 'i', "i'm", 'im', 'me', 'my', 'you', 'your', 'we', 'our', 'they', 'he', 'she',
  'at', 'as', 'so', 'very', 'just', 'do', 'am',
]);

let segmenter = null;
try { segmenter = new Intl.Segmenter('th', { granularity: 'word' }); } catch (e) { /* fall back to whitespace */ }

export function splitWords(text) {
  const clean = cleanText(text).toLowerCase();
  const parts = segmenter
    ? [...segmenter.segment(clean)].filter(s => s.isWordLike || EMOJI.test(s.segment)).map(s => s.segment)
    : clean.split(/[\s\p{P}]+/u);
  const out = [];
  for (const part of parts) {
    const w = part.replace(EDGE_PUNCT, '');
    if (!w || STOPWORDS.has(w)) continue;
    if ([...w].length < 2 && !EMOJI.test(w) && !/\d/.test(w)) continue; // lone letters / marks
    out.push(w);
  }
  return out;
}

// Per-response processing is cached: the owner page re-renders on every new answer.
const processed = new Map();
function processResponse(r) {
  let p = processed.get(r.id);
  if (!p || p.text !== r.text) {
    p = { text: r.text, clean: cleanText(r.text), key: termKey(r.text), words: splitWords(r.text) };
    processed.set(r.id, p);
  }
  return p;
}

export function isResponseHidden(r, hiddenSet) {
  const p = processResponse(r);
  return hiddenSet.has(p.key) || p.words.some(w => hiddenSet.has(w));
}

function mostCommon(variants) {
  let best = '', n = -1;
  for (const [v, c] of variants) if (c > n) { best = v; n = c; }
  return best;
}

// labels: { responseId: 'positive'|'negative'|'mixed'|'neutral' } or null
function termSentiment(ids, labels) {
  if (!labels) return null;
  let pos = 0, neg = 0, analyzed = 0;
  for (const id of ids) {
    const l = labels[id];
    if (!l) continue;
    analyzed++;
    if (l === 'positive') pos++;
    else if (l === 'negative') neg++;
  }
  if (!analyzed) return null;
  const net = (pos - neg) / ids.length;
  return { cls: net >= 0.2 ? 'pos' : net <= -0.2 ? 'neg' : 'neu', pos, neg, analyzed };
}

// responses: newest first [{ id, text, createdAt }]
export function buildModel(responses, { wordMode = 'whole', hiddenWords = [], labels = null } = {}) {
  const hidden = new Set(hiddenWords);
  const visible = [];
  const hiddenIds = new Set();
  const terms = new Map();
  for (const r of responses) {
    const p = processResponse(r);
    if (!p.key) continue;
    if (hidden.has(p.key) || p.words.some(w => hidden.has(w))) { hiddenIds.add(r.id); continue; }
    visible.push(r);
    const units = wordMode === 'split' ? [...new Set(p.words)] : [p.key];
    for (const key of units) {
      let t = terms.get(key);
      if (!t) { t = { key, count: 0, ids: [], variants: new Map() }; terms.set(key, t); }
      t.count++;
      t.ids.push(r.id);
      const shown = wordMode === 'split' ? key : p.clean;
      t.variants.set(shown, (t.variants.get(shown) || 0) + 1);
    }
  }
  const list = [...terms.values()].map(t => ({
    key: t.key, count: t.count, ids: t.ids, label: mostCommon(t.variants), sentiment: termSentiment(t.ids, labels),
  }));
  list.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'th'));
  return { terms: list, visible, hiddenIds, totalVisible: visible.length, labels };
}

function shortLabel(s) {
  const chars = [...s];
  return chars.length > LABEL_MAX ? chars.slice(0, LABEL_MAX - 1).join('') + '…' : s;
}

// ---------- color ----------
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
// Color follows the word (hash), never its rank, so a word keeps its color as counts change.
function colorClass(term, layout) {
  switch (layout.palette) {
    case 'mono': return 'vz-col-mono';
    case 'theme': return 'vz-col-theme';
    case 'sentiment': return `vz-col-${term.sentiment?.cls || 'neu'}`;
    default: return `vz-col-${hash(term.key) % (layout.background === 'light' ? 4 : 8)}`;
  }
}

// ---------- cloud layout ----------
const measureCtx = document.createElement('canvas').getContext('2d');

// Placed boxes are bucketed into a coarse grid so each overlap test only looks at
// neighbours; this keeps 150-200 word clouds fast enough to redraw on every answer.
const CELL = 48;
function makeGrid() { return new Map(); }
function gridCells(x, y, w, h, fn) {
  const c0 = Math.floor(x / CELL), c1 = Math.floor((x + w) / CELL);
  const r0 = Math.floor(y / CELL), r1 = Math.floor((y + h) / CELL);
  for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) { if (fn(c * 4096 + r) === false) return false; }
  return true;
}
function gridAdd(grid, box) {
  gridCells(box.x, box.y, box.w, box.h, key => { let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(box); });
}
function gridHit(grid, x, y, w, h) {
  return !gridCells(x, y, w, h, key => {
    const a = grid.get(key);
    if (a) for (const p of a) if (x < p.x + p.w && x + w > p.x && y < p.y + p.h && y + h > p.y) return false;
  });
}

function findSpot(w, h, W, H, grid) {
  const cx = W / 2, cy = H / 2, k = Math.max(1, W / H);
  for (let t = 0; t < 600; t += 0.08) {
    const r = 2.6 * t;
    const x = cx + r * k * Math.cos(t) - w / 2;
    const y = cy + r * Math.sin(t) - h / 2;
    if (r * k > W / 2 + w && r > H / 2 + h) break; // spiral has left the stage on every side
    if (x < 2 || y < 2 || x + w > W - 2 || y + h > H - 2) continue;
    if (!gridHit(grid, x, y, w, h)) return { x, y };
  }
  return null;
}

function layoutCloud(terms, W, H, fontFamily) {
  if (!terms.length) return [];
  const maxC = terms[0].count, minC = terms[terms.length - 1].count;
  let fMax = Math.min(W / 6.5, H / 3.4, 132);
  let best = [];
  const floor = terms.length > 80 ? 11 : 13; // big clouds may use slightly smaller small words
  const fMaxFloor = floor * 4;
  for (let attempt = 0; attempt < 7; attempt++) {
    const fMin = Math.max(floor, fMax * 0.2);
    const grid = makeGrid(), out = [];
    let failed = 0;
    for (const term of terms) {
      const ratio = maxC === minC ? 0.55 : Math.sqrt((term.count - minC) / (maxC - minC));
      let size = fMin + (fMax - fMin) * ratio;
      const text = shortLabel(term.label);
      measureCtx.font = `600 ${size}px ${fontFamily}`;
      let w = measureCtx.measureText(text).width;
      if (w > W * 0.92) { size *= (W * 0.92) / w; w = W * 0.92; }
      size = Math.round(size * 10) / 10;
      const box = { w: Math.ceil(w) + 10, h: Math.ceil(size * 1.3) + 4 };
      const spot = findSpot(box.w, box.h, W, H, grid);
      if (!spot) { failed++; continue; }
      const item = { term, text, size, x: spot.x, y: spot.y, w: box.w, h: box.h };
      gridAdd(grid, item);
      out.push(item);
    }
    if (out.length > best.length) best = out;
    if (!failed) return out;
    // Shrink and retry, faster when far from fitting, but keep the biggest word at least
    // 4x the smallest: past that the cloud loses its hierarchy, so drop the tail instead.
    if (fMax <= fMaxFloor) break;
    fMax = Math.max(fMaxFloor, fMax * (failed > terms.length * 0.25 ? 0.72 : 0.86));
  }
  return best; // whatever fits after shrinking; the rest stay in the table view
}

// ---------- stage ----------
// host: an empty element styled .vz-stage. onPick(info) is called when a word/answer is
// clicked (owner page: hide it); omit for a read-only display.
export function createStage(host, { onPick } = {}) {
  host.classList.add('vz-stage');
  host.dataset.interactive = String(!!onPick);
  const tip = document.createElement('div');
  tip.className = 'vz-tip';
  tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  const nodes = new Map();      // cloud: term key -> element
  let pillKeys = new Set();     // pills: keys already on screen (only new ones animate in)
  const seenAnswers = new Set(); // stream: ids already shown (for the "new" highlight)
  let firstStream = true;
  let last = null;
  let frame = 0;

  function showTip(el, x, y) {
    const info = el._vzInfo;
    if (!info) return;
    tip.replaceChildren();
    const b = document.createElement('b');
    b.textContent = info.label;
    tip.append(b, document.createElement('br'), info.detail);
    tip.hidden = false;
    const hostRect = host.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x - hostRect.left + 14, top = y - hostRect.top + 14;
    if (left + tw > hostRect.width - 8) left = x - hostRect.left - tw - 14;
    if (top + th > hostRect.height - 8) top = y - hostRect.top - th - 14;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  }
  host.addEventListener('pointermove', e => {
    const el = e.target.closest?.('.vz-mark');
    if (el && host.contains(el)) showTip(el, e.clientX, e.clientY); else tip.hidden = true;
  });
  host.addEventListener('pointerleave', () => { tip.hidden = true; });
  host.addEventListener('focusin', e => {
    const el = e.target.closest?.('.vz-mark');
    if (!el) return;
    const r = el.getBoundingClientRect();
    showTip(el, r.left + r.width / 2, r.bottom);
  });
  host.addEventListener('focusout', () => { tip.hidden = true; });
  host.addEventListener('click', e => {
    const el = e.target.closest?.('.vz-mark');
    if (!el || !onPick || !el._vzInfo) return;
    tip.hidden = true;
    onPick({ ...el._vzInfo.pick, x: e.clientX, y: e.clientY });
  });

  function mark(tag, className, info) {
    const el = document.createElement(onPick ? 'button' : tag);
    if (onPick) el.type = 'button';
    el.className = `vz-mark ${className}`;
    el._vzInfo = info;
    el.setAttribute('aria-label', `${info.label}, ${info.detail}`);
    return el;
  }

  function termInfo(term, total) {
    const pct = total ? Math.round((term.count / total) * 100) : 0;
    let detail = `${term.count} คำตอบ (${pct}% ของผู้ตอบ)`;
    if (term.sentiment) detail += ` · บวก ${term.sentiment.pos} / ลบ ${term.sentiment.neg}`;
    return { label: term.label, detail, pick: { key: term.key, label: term.label, count: term.count } };
  }

  function clearLayer(keep) {
    for (const child of [...host.children]) {
      if (child !== tip && !child.classList.contains(keep)) child.remove();
    }
    if (keep !== 'vz-cloud') nodes.clear();
    if (keep !== 'vz-pills') pillKeys = new Set();
  }

  function layer(className) {
    let el = host.querySelector(`:scope > .${className}`);
    if (!el) {
      clearLayer(className);
      el = document.createElement('div');
      el.className = className;
      host.insertBefore(el, tip.parentNode === host ? tip : null);
    }
    if (tip.parentNode !== host) host.appendChild(tip);
    return el;
  }

  function renderEmpty(model) {
    clearLayer('vz-empty');
    let box = host.querySelector(':scope > .vz-empty');
    if (!box) { box = document.createElement('div'); box.className = 'vz-empty'; host.insertBefore(box, host.firstChild); }
    const allHidden = model.hiddenIds.size > 0;
    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = allHidden ? 'visibility_off' : 'qr_code_scanner';
    const text = document.createElement('div');
    text.textContent = allHidden ? 'คำตอบทั้งหมดถูกซ่อนอยู่' : 'ยังไม่มีคำตอบ — ให้ผู้ตอบสแกน QR แล้วพิมพ์คำตอบ';
    box.replaceChildren(icon, text);
    if (tip.parentNode !== host) host.appendChild(tip);
  }

  // The sentiment legend sits at the bottom-left; layouts keep this much clear below them.
  const legendRoom = layout => (layout.palette === 'sentiment' ? 40 : 0);

  function renderCloud(model, layout) {
    const W = host.clientWidth, H = host.clientHeight - legendRoom(layout);
    if (!W || !H) return;
    const wrap = layer('vz-cloud');
    const font = getComputedStyle(host).fontFamily;
    const items = layoutCloud(model.terms.slice(0, layout.maxWords), W, H, font);
    const seen = new Set();
    for (const it of items) {
      const info = termInfo(it.term, model.totalVisible);
      let el = nodes.get(it.term.key);
      const isNew = !el;
      if (isNew) {
        el = mark('span', '', info);
        nodes.set(it.term.key, el);
      }
      el._vzInfo = info;
      el.setAttribute('aria-label', `${info.label}, ${info.detail}`);
      el.className = `vz-mark vz-word ${colorClass(it.term, layout)}${isNew ? ' is-new' : ''}`;
      el.textContent = it.text;
      el.style.fontSize = `${it.size}px`;
      el.style.transform = `translate(${it.x + 5}px, ${it.y + 2}px)`;
      if (isNew) {
        wrap.appendChild(el);
        requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-new')));
      }
      seen.add(it.term.key);
    }
    for (const [key, el] of nodes) {
      if (seen.has(key)) continue;
      nodes.delete(key);
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 450);
    }
    wrap.setAttribute('aria-label', `เมฆคำ ${items.length} คำ`);
  }

  function renderPills(model, layout) {
    const wrap = layer('vz-pills');
    const terms = model.terms.slice(0, layout.maxWords);
    const maxC = terms[0].count, minC = terms[terms.length - 1].count;
    const pills = terms.map(term => {
      const r = maxC === minC ? 0.3 : (term.count - minC) / (maxC - minC);
      const tier = r >= 0.66 ? 't4' : r >= 0.4 ? 't3' : r >= 0.15 ? 't2' : 't1';
      const fresh = pillKeys.has(term.key) ? '' : ' is-new';
      const el = mark('span', `vz-pill ${tier} ${colorClass(term, layout)}${fresh}`, termInfo(term, model.totalVisible));
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = shortLabel(term.label);
      el.appendChild(t);
      if (layout.showCounts) {
        const n = document.createElement('span');
        n.className = 'n';
        n.textContent = term.count;
        el.appendChild(n);
      }
      return el;
    });
    wrap.replaceChildren(...pills);
    pillKeys = new Set(terms.map(t => t.key));
    wrap.setAttribute('aria-label', `ป้ายคำ ${pills.length} คำ`);
    // Shrink everything together until the set fits the stage.
    let scale = 1;
    wrap.style.setProperty('--vz-scale', '1');
    for (let i = 0; i < 8 && wrap.scrollHeight > wrap.clientHeight + 1; i++) {
      scale *= 0.86;
      wrap.style.setProperty('--vz-scale', scale.toFixed(3));
    }
  }

  function renderRanking(model, layout) {
    const wrap = layer('vz-rank');
    const H = host.clientHeight || 400;
    // Show as many rows as fit at >= 12px, up to the chosen limit (the table has the rest).
    const fitRows = Math.max(5, Math.floor((H - 36 - legendRoom(layout)) / (12 * 1.62)));
    const terms = model.terms.slice(0, Math.min(layout.maxWords, fitRows));
    // Each row is ~1.25em tall plus a 0.35em gap; 36px is the vertical padding.
    const setFont = f => {
      wrap.style.setProperty('--vz-rank-font', `${f.toFixed(1)}px`);
      wrap.style.setProperty('--vz-rank-gap', `${Math.max(2, f * 0.35).toFixed(1)}px`);
    };
    let font = Math.max(11, Math.min(30, (H - 36 - legendRoom(layout)) / terms.length / 1.62));
    setFont(font);
    const max = terms[0].count;
    const rows = terms.map(term => {
      const row = mark('div', 'vz-rank-row', termInfo(term, model.totalVisible));
      const label = document.createElement('span');
      label.className = 'vz-rank-label';
      label.textContent = shortLabel(term.label);
      const track = document.createElement('span');
      track.className = 'vz-rank-track';
      const bar = document.createElement('span');
      // One series -> one color; only the sentiment palette colors bars (with a legend).
      bar.className = `vz-rank-bar${layout.palette === 'sentiment' ? ' ' + colorClass(term, layout) : ''}`;
      bar.style.width = `${(term.count / max) * 100}%`;
      track.appendChild(bar);
      const num = document.createElement('span');
      num.className = 'vz-rank-num';
      num.textContent = layout.showCounts ? term.count : '';
      row.append(label, track, num);
      return row;
    });
    wrap.replaceChildren(...rows);
    wrap.setAttribute('aria-label', `อันดับคำตอบ ${rows.length} อันดับแรก`);
    // Fonts and label wrapping can still push the list past the stage: shrink until it fits.
    for (let i = 0; i < 8 && wrap.scrollHeight > wrap.clientHeight + 1 && font > 9; i++) {
      font *= 0.9;
      setFont(font);
    }
  }

  function renderStream(model, layout) {
    const wrap = layer('vz-stream');
    const items = model.visible.slice(0, layout.maxWords);
    const now = Date.now();
    const cards = items.map(r => {
      const p = processResponse(r);
      const label = model.labels?.[r.id];
      const detail = `${timeAgo(r.createdAt, now)}${label ? ` · ความรู้สึก: ${SENTIMENT_TH[label]}` : ''}`;
      const sameKey = model.visible.filter(v => processResponse(v).key === p.key).length;
      const el = mark('div', 'vz-card', { label: p.clean, detail, pick: { key: p.key, label: p.clean, count: sameKey } });
      const text = document.createElement('span');
      text.textContent = p.clean;
      const small = document.createElement('small');
      if (label && layout.palette === 'sentiment') {
        const dot = document.createElement('i');
        dot.className = `sw-${{ positive: 'pos', negative: 'neg', mixed: 'mix', neutral: 'neu' }[label] || 'neu'}`;
        small.append(dot, `${SENTIMENT_TH[label]} · `);
      }
      small.append(timeAgo(r.createdAt, now));
      el.append(text, small);
      if (!firstStream && !seenAnswers.has(r.id)) el.classList.add('is-fresh');
      seenAnswers.add(r.id);
      return el;
    });
    firstStream = false;
    wrap.replaceChildren(...cards);
    // Newest first, rows fill top-down: drop whole rows that would be cut off at the bottom.
    const limit = wrap.clientHeight - parseFloat(getComputedStyle(wrap).paddingBottom || '0');
    let shown = cards.length;
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].offsetTop + cards[i].offsetHeight > limit) { shown = i; break; }
    }
    if (shown < 1 && cards.length) shown = 1; // always show the newest answer
    for (const card of cards.slice(shown)) card.remove();
    wrap.setAttribute('aria-label', `คำตอบล่าสุด ${shown} รายการ`);
  }

  function renderLegend(layout) {
    host.querySelector(':scope > .vz-legend')?.remove();
    if (layout.palette !== 'sentiment') return;
    const legend = document.createElement('div');
    legend.className = 'vz-legend';
    for (const [cls, text] of [['pos', 'บวก'], ['neg', 'ลบ'], ['neu', 'กลาง / ผสม / ยังไม่วิเคราะห์']]) {
      const item = document.createElement('span');
      const dot = document.createElement('i');
      dot.style.background = `var(--vz-${cls})`;
      item.append(dot, text);
      legend.appendChild(item);
    }
    host.appendChild(legend);
  }

  // Big clouds can take a few hundred ms to lay out. When answers stream in, wait about
  // three times the last draw's cost between redraws so the page stays responsive;
  // layout changes and resizes still redraw on the next frame.
  let cost = 0, lastEnd = 0, timer = 0;
  function schedule(now) {
    if (now && timer) { clearTimeout(timer); timer = 0; }
    if (frame || timer) return;
    const wait = now ? 0 : lastEnd + Math.min(1500, cost * 3) - performance.now();
    if (wait > 16) timer = setTimeout(() => { timer = 0; frame = requestAnimationFrame(draw); }, wait);
    else frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = 0;
    const t0 = performance.now();
    drawNow();
    lastEnd = performance.now();
    cost = lastEnd - t0;
  }

  function drawNow() {
    if (!last) return;
    const { model, layout } = last;
    host.dataset.layout = layout.type;
    if (!model.totalVisible || !model.terms.length) {
      renderEmpty(model);
      renderLegend({ palette: '' });
      return;
    }
    host.querySelector(':scope > .vz-empty')?.remove();
    host.dataset.legend = String(!!legendRoom(layout));
    if (layout.type === 'pills') renderPills(model, layout);
    else if (layout.type === 'ranking') renderRanking(model, layout);
    else if (layout.type === 'stream') renderStream(model, layout);
    else renderCloud(model, layout);
    renderLegend(layout);
  }

  const resize = new ResizeObserver(() => { if (last) schedule(true); });
  resize.observe(host);
  document.fonts?.ready.then(() => { if (last) draw(); });

  return {
    render(model, layout) {
      const layoutChanged = !last || JSON.stringify(last.layout) !== JSON.stringify(layout);
      last = { model, layout };
      schedule(layoutChanged);
    },
    destroy() { resize.disconnect(); clearTimeout(timer); if (frame) cancelAnimationFrame(frame); },
  };
}

export function timeAgo(date, now = Date.now()) {
  const s = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (s < 45) return 'เมื่อสักครู่';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} นาทีที่แล้ว`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ชั่วโมงที่แล้ว`;
  return date.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
}

// ---------- CSV ----------
function pad(n) { return String(n).padStart(2, '0'); }
function stamp(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
// Excel-friendly: UTF-8 BOM for Thai, and a leading apostrophe on anything a spreadsheet
// would run as a formula — respondent text is untrusted.
function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
export function toCsv(responses, { labels = null, hiddenIds = new Set() } = {}) {
  const rows = [['เวลา', 'คำตอบ', 'ความรู้สึก (Local Engine)', 'ซ่อนจาก word cloud']];
  for (const r of [...responses].reverse()) {
    rows.push([stamp(r.createdAt), r.text, labels?.[r.id] ? SENTIMENT_TH[labels[r.id]] : '', hiddenIds.has(r.id) ? 'ซ่อน' : '']);
  }
  return '﻿' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
