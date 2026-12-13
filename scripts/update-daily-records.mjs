// EarthVibe 2.5 — daily-records.js 자동 갱신 (GitHub Actions에서 매일 실행)
//
// 하는 일
//   1. USGS 지난 7일 피드(2.5_week.geojson)를 한 번 받는다.
//   2. index.html 안에 있는 계산 코드를 그대로 꺼내 실행한다. 페이지와 똑같은 규칙으로
//      - 지난 날짜(기록 시작일 이후, 최근 6일)를 0시~23:59:59(KST) 기준으로 한 번만 확정하고
//      - 오늘(KST)은 0시부터 지금까지의 값으로 진행 중 행을 갱신한다.
//      이미 확정된 날짜는 다시 계산하지 않는다.
//   3. 결과를 daily-records.js에 쓴다. 커밋은 워크플로가 한다.
//
// 비밀값이 필요 없다(USGS 공개 피드). 실패하면 파일을 바꾸지 않고 0이 아닌 코드로 끝난다.
//
// 테스트용 환경변수 (실제 실행에서는 쓰지 않음)
//   USGS_FEED_FILE  피드를 인터넷 대신 이 파일에서 읽는다
//   NOW             지금 시각을 이 ISO 시각으로 본다
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const INDEX = path.join(ROOT, 'index.html');
const RECORDS = path.join(ROOT, 'daily-records.js');
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
if (Number.isNaN(NOW)) throw new Error('NOW 값이 올바른 시각이 아닙니다');

// ── index.html에서 계산 코드 꺼내기 ──
const html = fs.readFileSync(INDEX, 'utf8');
function section(startMarker, endMarker) {
  const i = html.indexOf(startMarker), j = html.indexOf(endMarker, i);
  if (i < 0 || j < 0) throw new Error(`index.html에서 코드 구간을 찾지 못했습니다: ${startMarker}`);
  return html.slice(i, j);
}
function fn(name) {
  const i = html.indexOf(`\nfunction ${name}(`);
  const j = html.indexOf('\n}\n', i);
  if (i < 0 || j < 0) throw new Error(`index.html에서 함수 ${name}을 찾지 못했습니다`);
  return html.slice(i, j + 3);
}
const code = section('/* ───────────── 실제 데이터 원천 설정', '/* ───────────── 표시 도우미') +
  fn('preservedRows') + fn('mergedRows') + fn('preservedFileText') +
  '\nthis.api = { SOURCE_URL, kstDate, resetEvaluationState, applySuccessfulReading, applyFinals, normalizeUsgs, preservedFileText,' +
  ' setLive: (s) => { liveState = s; }, getRows: () => mergedRows() };\nlet liveState = resetEvaluationState(\'live\');\n';

// ── 기존 보존 파일 읽기 ──
function loadPreserved() {
  if (!fs.existsSync(RECORDS)) return null;
  const box = { window: {} };
  vm.runInNewContext(fs.readFileSync(RECORDS, 'utf8'), box, { filename: 'daily-records.js' });
  return box.window.T04_PRESERVED ?? null;
}

class FixedDate extends Date {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return NOW; }
}
const ctx = {
  window: { T04_PRESERVED: loadPreserved(), crypto: globalThis.crypto }, location: { hash: '' }, navigator: { onLine: true },
  crypto: globalThis.crypto, TextEncoder, URL, Intl, Math, JSON, Promise, Map, Set, Array, Object, Number, String, Error, TypeError,
  Date: process.env.NOW ? FixedDate : Date, setTimeout, clearTimeout, console
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'index.html (계산 코드)' });
const api = ctx.api;

// ── 피드 받기 (최대 3번 시도) ──
async function getFeed() {
  if (process.env.USGS_FEED_FILE) return fs.readFileSync(process.env.USGS_FEED_FILE, 'utf8');
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(api.SOURCE_URL, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'EarthVibe-2.5 daily update (GitHub Actions)' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      last = e;
      console.warn(`피드 받기 실패 (${attempt}/3): ${e.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 20000 * attempt));
    }
  }
  throw last;
}

const fetchedAt = new Date(NOW).toISOString();
const body = await getFeed();
const n = await api.normalizeUsgs(body, fetchedAt);   // 형식이 바뀌었으면 여기서 오류로 멈춘다
let state = api.applySuccessfulReading(api.resetEvaluationState('live'), n.reading, { evidence: n.evidence });
state = api.applyFinals(state, n.finals);
api.setLive(state);

const before = fs.existsSync(RECORDS) ? fs.readFileSync(RECORDS, 'utf8') : '';
fs.writeFileSync(RECORDS, api.preservedFileText(fetchedAt));
const rows = api.getRows();
console.log(`조회 시각 ${fetchedAt} (KST ${api.kstDate(fetchedAt)}) · 오늘 값 ${n.reading.normalized_value}건`);
for (const r of rows) console.log(`  ${r.record_date}  ${String(r.normalized_value).padStart(4)}건  ${r.finalized ? '확정' : '진행 중'}`);
console.log(before ? '기존 daily-records.js를 갱신했습니다.' : '새 daily-records.js를 만들었습니다.');
