// ====================================================
// Quick Vibe Poll ("คำ") — Firestore data layer
// polls/{pollId}                      public question + status (owner writes)
// polls/{pollId}/responses/{id}       anonymous answers (anyone adds while open; owner reads)
// polls/{pollId}/private/settings     hidden words + display layout (owner)
// polls/{pollId}/private/analysis     Local Engine sentiment results (owner with engine access)
// Shapes here must stay in sync with the polls rules in firestore.rules.
// ====================================================
import {
  doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where, orderBy, limit,
  getDocs, onSnapshot, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { db, isAdmin, vibeAccess } from './firebase-config.js';

export const QUESTION_MAX = 200;
export const ANSWER_MAX = 200;
export const DEVICE_LIMITS = [1, 3, 5, 10];
// Upper bound on answers streamed into the owner's page; the UI says so when it is reached.
export const RESPONSE_WINDOW = 2000;

// Choices for how many words/answers a layout shows.
export const WORD_LIMITS = Object.freeze([10, 20, 30, 40, 60, 80, 100, 150, 200]);

export const DEFAULT_LAYOUT = Object.freeze({
  type: 'cloud',        // cloud | pills | ranking | stream
  palette: 'vivid',     // vivid | mono | theme | sentiment
  background: 'dark',   // dark | light
  maxWords: 40,         // one of WORD_LIMITS
  showCounts: true,
  wordMode: 'whole',    // whole (each answer is one term) | split (Thai word segmentation)
});

const pollRef = (id) => doc(db, 'polls', id);
const responsesCol = (id) => collection(db, 'polls', id, 'responses');
const privateRef = (id, name) => doc(db, 'polls', id, 'private', name);

// Reads straight from the server (not the 30 s profile cache in firebase-config.js) so a
// permission an admin just granted shows up on the next page load.
export async function loadAccess(uid) {
  const [admin, snap] = await Promise.all([
    isAdmin(uid).catch(() => false),
    getDoc(doc(db, 'users', uid)).catch(() => null),
  ]);
  const profile = snap && snap.exists() ? snap.data() : null;
  return { admin, ...vibeAccess(profile, admin) };
}

// ---- Polls ----
export async function createPoll(uid, { question, maxPerDevice }) {
  const ref = await addDoc(collection(db, 'polls'), {
    ownerUid: uid,
    question: question.trim().slice(0, QUESTION_MAX),
    status: 'open',
    maxPerDevice,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function listMyPolls(uid) {
  const snap = await getDocs(query(collection(db, 'polls'), where('ownerUid', '==', uid)));
  const polls = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
  // Sorted here instead of with orderBy so the query needs no composite index.
  polls.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return polls;
}

export async function getPoll(id) {
  const snap = await getDoc(pollRef(id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export function watchPoll(id, onChange, onError) {
  return onSnapshot(pollRef(id),
    snap => {
      // Offline with nothing cached Firestore reports "no such document" from the cache; that is
      // not proof the poll is gone, so wait for the server's answer instead.
      if (!snap.exists() && snap.metadata.fromCache) return;
      onChange(snap.exists() ? { id: snap.id, ...snap.data({ serverTimestamps: 'estimate' }) } : null);
    },
    onError);
}

export async function setPollStatus(id, status) {
  await updateDoc(pollRef(id), { status, updatedAt: serverTimestamp() });
}

export async function deletePoll(id) {
  // Children first: the rules recognise the owner through the parent poll document.
  const snap = await getDocs(responsesCol(id));
  for (let i = 0; i < snap.docs.length; i += 450) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 450).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
  const batch = writeBatch(db);
  batch.delete(privateRef(id, 'settings'));
  batch.delete(privateRef(id, 'analysis'));
  await batch.commit();
  await deleteDoc(pollRef(id));
}

// ---- Responses ----
export async function submitResponse(pollId, text) {
  await addDoc(responsesCol(pollId), { text, createdAt: serverTimestamp() });
}

// Newest first. Each item: { id, text, createdAt: Date }
export function watchResponses(pollId, onChange, onError) {
  const q = query(responsesCol(pollId), orderBy('createdAt', 'desc'), limit(RESPONSE_WINDOW));
  return onSnapshot(q, snap => {
    onChange(snap.docs.map(d => {
      const data = d.data({ serverTimestamps: 'estimate' });
      return { id: d.id, text: String(data.text || ''), createdAt: data.createdAt?.toDate?.() || new Date() };
    }));
  }, onError);
}

export async function deleteResponses(pollId, ids) {
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db);
    ids.slice(i, i + 450).forEach(rid => batch.delete(doc(db, 'polls', pollId, 'responses', rid)));
    await batch.commit();
  }
}

// ---- Owner settings (hidden words + layout) ----
export function normalizeLayout(layout) {
  const l = { ...DEFAULT_LAYOUT, ...(layout || {}) };
  if (!['cloud', 'pills', 'ranking', 'stream'].includes(l.type)) l.type = DEFAULT_LAYOUT.type;
  if (!['vivid', 'mono', 'theme', 'sentiment'].includes(l.palette)) l.palette = DEFAULT_LAYOUT.palette;
  if (!['dark', 'light'].includes(l.background)) l.background = DEFAULT_LAYOUT.background;
  if (!WORD_LIMITS.includes(l.maxWords)) l.maxWords = DEFAULT_LAYOUT.maxWords;
  if (!['whole', 'split'].includes(l.wordMode)) l.wordMode = DEFAULT_LAYOUT.wordMode;
  l.showCounts = l.showCounts !== false;
  return l;
}

export function watchSettings(pollId, onChange, onError) {
  return onSnapshot(privateRef(pollId, 'settings'), snap => {
    const data = snap.exists() ? snap.data() : {};
    onChange({
      hiddenWords: Array.isArray(data.hiddenWords) ? data.hiddenWords.filter(w => typeof w === 'string') : [],
      layout: normalizeLayout(data.layout),
    });
  }, onError);
}

export async function saveSettings(pollId, { hiddenWords, layout }) {
  await setDoc(privateRef(pollId, 'settings'), {
    hiddenWords: hiddenWords.slice(0, 500),
    layout: normalizeLayout(layout),
    updatedAt: serverTimestamp(),
  });
}

// ---- Local Engine results ----
export function watchAnalysis(pollId, onChange, onError) {
  return onSnapshot(privateRef(pollId, 'analysis'),
    snap => onChange(snap.exists() ? snap.data({ serverTimestamps: 'estimate' }) : null),
    onError);
}

export async function saveAnalysis(pollId, { engineVersion, total, counts, labels, matched }) {
  await setDoc(privateRef(pollId, 'analysis'), {
    engineVersion, total, counts, labels, matched, analyzedAt: serverTimestamp(),
  });
}

// ---- Links ----
// Production serves /v/<id> through a hosting rewrite (firebase.json); local http-server
// has no rewrites, so dev links use the query-string form.
export function answerUrl(pollId, loc = location) {
  const local = loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
  return local
    ? `${loc.origin}/vibe-answer.html?p=${encodeURIComponent(pollId)}`
    : `${loc.origin}/v/${encodeURIComponent(pollId)}`;
}

// Many Android scanner apps detect links with an old pattern that only knows classic endings
// (.com, .org, .net, country codes) and show anything else (.site, .app, .dev) as plain text.
// The QR therefore points at the project's Firebase default domain, which ends in .com and
// serves exactly the same site, while the copyable link keeps the daddysecret.site name.
const FIREBASE_PROJECT_ID = 'minierp-25208';
const BRAND_HOSTS = new Set(['daddysecret.site', 'www.daddysecret.site']);
export function qrUrl(pollId, loc = location) {
  const url = new URL(answerUrl(pollId, loc));
  if (BRAND_HOSTS.has(url.hostname)) url.hostname = `${FIREBASE_PROJECT_ID}.firebaseapp.com`;
  else if (url.hostname.endsWith('.web.app')) url.hostname = url.hostname.replace(/\.web\.app$/, '.firebaseapp.com');
  return url.toString();
}
