// ====================================================
// Client for the Quick Vibe Poll Local Engine (a Python service the user runs on their
// own Windows machine, loopback only). The engine checks two things on every call:
// the browser Origin must be on its allowlist, and POSTs need the per-run access key.
// The key lives in sessionStorage for this tab only and is never written to Firestore.
// ====================================================
export const ENGINE_URL = 'http://127.0.0.1:8783';
export const ENGINE_BATCH = 200; // engine MAX_BATCH
const KEY_STORAGE = 'qvp-engine-key';

export class EngineError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function getEngineKey() {
  try { return sessionStorage.getItem(KEY_STORAGE) || ''; } catch (e) { return ''; }
}
export function setEngineKey(key) {
  try {
    if (key) sessionStorage.setItem(KEY_STORAGE, key.trim());
    else sessionStorage.removeItem(KEY_STORAGE);
  } catch (e) { /* storage unavailable: key is kept in the input only */ }
}

async function call(path, init = {}) {
  let res;
  try {
    res = await fetch(ENGINE_URL + path, { ...init, mode: 'cors', cache: 'no-store', credentials: 'omit' });
  } catch (e) {
    // A refused origin also lands here: the engine's 403 carries no CORS header, so the
    // browser hides it behind the same network error as "engine not running".
    throw new EngineError('unreachable',
      `เชื่อมต่อ Local Engine ไม่ได้ — ตรวจว่า (1) เปิด "Quick Vibe Poll Engine" บนเครื่องนี้อยู่ `
      + `(2) ถ้าเบราว์เซอร์ถามว่าให้เว็บนี้เข้าถึงอุปกรณ์/แอปบนเครื่องได้ไหม ให้กดอนุญาต `
      + `(3) engine อนุญาตเว็บ ${location.origin} แล้ว`);
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* non-JSON error page */ }
  if (res.status === 401) {
    throw new EngineError('bad_key', 'Key ไม่ถูกต้อง — key เปลี่ยนทุกครั้งที่เปิด engine ใหม่ ให้คัดลอกจากหน้าต่าง engine อีกครั้ง');
  }
  if (!res.ok) {
    throw new EngineError('failed', `Engine ตอบกลับผิดพลาด (HTTP ${res.status}${body?.message ? `: ${body.message}` : ''})`);
  }
  return body;
}

// -> { ok, version, ... }
export function engineHealth() {
  return call('/v1/health');
}

// responses: [{ id, text }] -> Map(id -> { label, score, matched_terms })
export async function analyzeSentiment(responses, key, onProgress) {
  if (!key) throw new EngineError('bad_key', 'กรุณาวาง key จากหน้าต่าง engine ก่อน');
  const out = new Map();
  let version = '';
  for (let i = 0; i < responses.length; i += ENGINE_BATCH) {
    const chunk = responses.slice(i, i + ENGINE_BATCH);
    const body = await call('/v1/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Engine-Key': key },
      body: JSON.stringify({
        responses: chunk.map(r => ({ id: r.id, text: r.text })),
        options: { sentiment: true, include_sentences: false, include_keywords: false },
      }),
    });
    version = body?.version || version;
    for (const r of body?.results || []) {
      if (r?.id && r.sentiment) out.set(r.id, r.sentiment);
    }
    onProgress?.(Math.min(i + chunk.length, responses.length), responses.length);
  }
  return { version, results: out };
}
