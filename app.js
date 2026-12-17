// ===== 2005–2025 서울, 사람은 떠나고 집값은 오르다 =====
// 인구: 서울시 등록인구 중 한국인(내국인) 매년 실측 (지도에는 2005년 대비 '변화량'만 표시)
// 이야기: data/stories.js 의 큐레이션 기사(ACTS, STORIES)를 연도 위에 얹는다
// 집값: 2010·2015·2020·2025는 실거래 실측(ANCHOR_YEARS), 나머지는 가격지수로 보간한 추정치

const CREDITS = { author: '김민정' };   // 출처·제작 창에 표시됨. 이름을 바꿔 넣으세요.

const FIRST_YEAR = 2005;
const LAST_YEAR = 2025;
const YEARS = Array.from({ length: LAST_YEAR - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
const PRICE_BASE_YEAR = 2010;     // 집값 '배수'는 첫 실거래 앵커(2010)부터

const TEAL = '#4fd1c5';           // 인구
const ORANGE = '#ff9f45';         // 집값
const BG = '#0b0d10';
const LAND = '#15181c';
const BORDER = 'rgba(255,255,255,0.72)';
const DOT_UNIT = 2000;            // 점 1개 = 2,000명 (2005년 대비 증감)
const PLAY_MS = 700;              // 이야기 없는 해의 재생 간격
const STORY_MS = 6500;            // 이야기가 있는 해에 머무는 시간(기사가 2개 이상이면 더 길게)
const MINUS = '−';

let map, geoLayer;
let dotState = {};
let dotCache = {};
let currentYear = FIRST_YEAR;
let isPlaying = false;
let playTimer;
let highlightSet = new Set();    // 지금 이야기가 가리키는 구
let labelMarkers = {};
let displayMode = 'both';         // dots, choropleth, both
let selectedDistrict = null;

const yearIdx = y => y - FIRST_YEAR;
const prevYearOf = y => (y > FIRST_YEAR ? y - 1 : null);
const isActual = y => ANCHOR_YEARS.includes(y);
const $ = id => document.getElementById(id);

// ---------- 숫자 표기 ----------
const fmt = n => n.toLocaleString('ko-KR');
const sgn = v => (v > 0 ? '+' : v < 0 ? MINUS : '');
const pct = (a, b) => (a - b) / b * 100;
const signedPct = (v, d = 1) => `${sgn(v)}${Math.abs(v).toFixed(d)}%`;
const manMyeong = n => `${sgn(n)}${(Math.abs(n) / 10000).toFixed(1)}만 명`;     // 서울 단위
const people = n => (n === 0 ? '변화 없음' : `${sgn(n)}${fmt(Math.abs(n))}명`);    // 구 단위

const totalPop = y => POPULATION_TOTAL[y] ?? null;
const seoulChange = y => totalPop(y) - totalPop(FIRST_YEAR);
const guChange = (name, y) => POPULATION_DATA[y][name] - POPULATION_DATA[FIRST_YEAR][name];

// ---------- 이야기(막·기사) ----------
const actOf = y => ACTS.find(a => y >= a.start && y <= a.end);
const storiesOf = y => STORIES.filter(s => s.year === y);
const storiesOfDistrict = name => STORIES.filter(s => s.districts.includes(name));
const STORY_YEARS = [...new Set(STORIES.map(s => s.year))].sort((a, b) => a - b);
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function fmtDate(d) { const [y, m, dd] = d.split('-'); return dd ? `${y}.${m}.${dd}` : `${y}.${m}`; }

// ---------- 집값 색: 주황 한 가지, 비쌀수록 진하게 ----------
function priceAlpha(price) {
  if (price === null || price === undefined) return 0;
  const t = (Math.log(price) - Math.log(500)) / (Math.log(10000) - Math.log(500));
  return 0.1 + 0.8 * Math.min(1, Math.max(0, t));
}

// ---------- 점 생성 (폴리곤 안쪽에만, 시점이 바뀌어도 같은 위치 유지) ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

function pointInGeometry(lng, lat, geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  return polys.some(poly => {
    if (!pointInRing(lng, lat, poly[0])) return false;
    return !poly.slice(1).some(hole => pointInRing(lng, lat, hole));
  });
}

// 구마다 난수 흐름을 하나로 고정 → 점 개수가 늘면 기존 점은 그대로, 새 점만 추가됨
function getDotPoints(layer, name, count) {
  if (!dotCache[name]) {
    const seed = name.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
    dotCache[name] = { pts: [], rng: mulberry32(seed) };
  }
  const cache = dotCache[name];
  const b = layer.getBounds();
  const sw = b.getSouthWest(), ne = b.getNorthEast();
  let attempts = 0;
  while (cache.pts.length < count && attempts < count * 200) {
    const lat = sw.lat + cache.rng() * (ne.lat - sw.lat);
    const lng = sw.lng + cache.rng() * (ne.lng - sw.lng);
    if (pointInGeometry(lng, lat, layer.feature.geometry)) cache.pts.push(L.latLng(lat, lng));
    attempts++;
  }
  return cache.pts.slice(0, count);
}


// ---------- 지도: 인구 변화 점 ----------
function addDot(group, p, sign) {
  const m = sign >= 0
    ? L.circleMarker(p, { radius: 3.6, fillColor: TEAL, fillOpacity: 0.95, stroke: false, interactive: false, className: 'dot dot-in' })
    : L.circleMarker(p, { radius: 3.6, fill: false, color: TEAL, weight: 1.6, opacity: 0.95, interactive: false, className: 'dot dot-in ring' });
  group.addLayer(m);
  return m;
}

function fadeOut(group, m) {
  const el = m.getElement && m.getElement();
  if (el) {
    el.classList.remove('dot-in');
    el.classList.add('dot-out');
    setTimeout(() => group.removeLayer(m), 450);
  } else {
    group.removeLayer(m);
  }
}

function updateDots() {
  if (!geoLayer) return;                             // 경계 로딩 전
  if (displayMode === 'choropleth') { clearDots(); return; }

  // 2005년 대비 증감: 늘어난 구는 속 찬 점, 줄어든 구는 속 빈 고리.
  // 같은 위치 순서를 유지하므로 연도가 바뀌면 바뀐 개수만큼만 나타나거나 사라진다.
  geoLayer.eachLayer(layer => {
    const name = layer.feature.properties.SIG_KOR_NM;
    if (!POPULATION_DATA[currentYear] || POPULATION_DATA[currentYear][name] === undefined) return;
    const delta = guChange(name, currentYear);
    const sign = delta >= 0 ? 1 : -1;
    const n = Math.round(Math.abs(delta) / DOT_UNIT);

    let st = dotState[name];
    if (!st) { st = { group: L.layerGroup().addTo(map), markers: [], sign }; dotState[name] = st; }
    if (st.sign !== sign) {                          // 증가 ↔ 감소가 뒤집히면 다시 그림
      st.markers.forEach(m => fadeOut(st.group, m));
      st.markers = [];
      st.sign = sign;
    }
    const pts = getDotPoints(layer, name, n);
    while (st.markers.length > pts.length) fadeOut(st.group, st.markers.pop());
    while (st.markers.length < pts.length) st.markers.push(addDot(st.group, pts[st.markers.length], sign));
  });
}

function clearDots() {
  Object.values(dotState).forEach(st => map.removeLayer(st.group));
  dotState = {};
}

// ---------- 지도: 구 면과 경계 ----------
function baseStyle(name) {
  const price = PRICE_DATA[currentYear] ? PRICE_DATA[currentYear][name] : null;
  const showColor = displayMode !== 'dots';
  return {
    fillColor: showColor ? ORANGE : LAND,
    fillOpacity: showColor ? priceAlpha(price) * (isActual(currentYear) ? 1 : 0.88) : 1,
    color: highlightSet.has(name) ? TEAL : BORDER,
    weight: highlightSet.has(name) ? 3.5 : 1.5,
    opacity: 1
  };
}

function updateDistrictStyles() {
  if (!geoLayer) return;
  geoLayer.eachLayer(layer => {
    const name = layer.feature.properties.SIG_KOR_NM;
    layer.setStyle(baseStyle(name));
    if (highlightSet.has(name)) layer.bringToFront();
  });
}

// ---------- 왼쪽 정보 ----------
function updateStats() {
  const year = currentYear;
  const prev = prevYearOf(year);
  const actual = isActual(year);

  $('mapYear').textContent = year;
  const badge = $('dataBadge');
  badge.textContent = actual ? '집값 · 실거래 실측' : '집값 · 지수 보간 추정';
  badge.className = 'data-badge ' + (actual ? 'actual' : 'est');

  // 인구: 변화량만
  const d = seoulChange(year);
  $('popChange').textContent = year === FIRST_YEAR ? '기준 연도' : manMyeong(d);
  if (year === FIRST_YEAR) {
    $('popSub').textContent = '이 해를 0으로 두고 증감을 봅니다';
  } else {
    const dy = totalPop(year) - totalPop(prev);
    $('popSub').textContent = `${signedPct(pct(totalPop(year), totalPop(FIRST_YEAR)))} · 전년 ${sgn(dy)}${(Math.abs(dy) / 10000).toFixed(1)}만`;
  }

  // 집값
  const price = SEOUL_PRICE[year];
  $('priceNow').textContent = `${fmt(price)}만원`;
  if (prev) {
    const dp = price - SEOUL_PRICE[prev];
    $('priceSub').textContent = `전년 ${sgn(dp)}${fmt(Math.abs(dp))}만 · ${actual ? '실거래' : '추정'}`;
  } else {
    $('priceSub').textContent = '추정 (실거래 104건뿐)';
  }

  // 슬라이더 · 눈금
  const slider = $('yearSlider');
  slider.value = yearIdx(year);
  slider.style.setProperty('--p', (yearIdx(year) / (YEARS.length - 1) * 100) + '%');
  document.querySelectorAll('#sliderTicks span').forEach(el =>
    el.classList.toggle('active', parseInt(el.dataset.idx) === yearIdx(year)));

  const act = actOf(year);
  document.querySelectorAll('.act-seg').forEach(el => el.classList.toggle('active', parseInt(el.dataset.id) === act.id));

  drawTrendChart();
}

function buildTicks() {
  const wrap = $('sliderTicks');
  wrap.innerHTML = YEARS.map((y, i) => {
    const major = y % 5 === 0;
    const cls = [major ? 'major' : '', STORY_YEARS.includes(y) ? 'has-story' : ''].join(' ').trim();
    return `<span data-idx="${i}" class="${cls}" title="${y}년${STORY_YEARS.includes(y) ? ' · 이야기 있음' : ''}">${major ? `<em>${y}</em>` : ''}</span>`;
  }).join('');
  wrap.querySelectorAll('span').forEach(el =>
    el.addEventListener('click', () => { stopPlay(); setYear(YEARS[parseInt(el.dataset.idx)]); }));
}

// ---------- 이야기 카드 ----------
function renderStoryCard() {
  const act = actOf(currentYear);
  const items = storiesOf(currentYear);
  const base = act.start === FIRST_YEAR ? FIRST_YEAR : act.start - 1;
  const est = !isActual(base) || !isActual(act.end);

  $('storyAct').textContent = `${act.id}막 · ${act.name} · ${act.start}–${act.end}`;
  $('storyHeadline').textContent = act.headline;
  $('storyData').textContent =
    `${base}→${act.end}년 한국인 인구 ${manMyeong(totalPop(act.end) - totalPop(base))} · ` +
    `평당가 ${fmt(SEOUL_PRICE[base])}→${fmt(SEOUL_PRICE[act.end])}만원${est ? ' (추정 포함)' : ''}`;

  $('storyItems').innerHTML = items.map(st => `
    <div class="story-item">
      <p class="story-meta">${esc(st.outlet)} · ${fmtDate(st.date)}${st.basis ? ' · ' + esc(st.basis) : ''}</p>
      <p class="story-text${st.thin ? ' thin' : ''}">${esc(st.text)}</p>
      <div class="story-foot">
        <a class="story-link" href="${esc(st.url)}" target="_blank" rel="noopener">원문 보기</a>
        ${st.districts.length ? `<span class="story-hl">지도 강조 · ${st.districts.join(' · ')}</span>` : ''}
      </div>
    </div>`).join('');

  $('prevStory').disabled = !STORY_YEARS.some(y => y < currentYear);
  $('nextStory').disabled = !STORY_YEARS.some(y => y > currentYear);
}

function jumpStory(dir) {
  const target = dir < 0
    ? [...STORY_YEARS].reverse().find(y => y < currentYear)
    : STORY_YEARS.find(y => y > currentYear);
  if (target) { stopPlay(); setYear(target); }
}

function buildActsBar() {
  const n = YEARS.length - 1;
  $('actsBar').innerHTML = ACTS.map(a => {
    const l = Math.max(0, (a.start - FIRST_YEAR - 0.5) / n) * 100;
    const r = Math.min(1, (a.end - FIRST_YEAR + 0.5) / n) * 100;
    return `<button class="act-seg" data-id="${a.id}" data-start="${a.start}" style="left:calc(${l}% + 2px);width:calc(${r - l}% - 4px)">${a.name}</button>`;
  }).join('');
  $('actsBar').querySelectorAll('.act-seg').forEach(el =>
    el.addEventListener('click', () => { stopPlay(); setYear(parseInt(el.dataset.start)); }));
}

function updateLegend() {
  $('dotLegend').style.display = displayMode === 'choropleth' ? 'none' : 'flex';
  $('colorLegend').style.display = displayMode === 'dots' ? 'none' : 'flex';
  $('unitA').textContent = $('unitB').textContent = fmt(DOT_UNIT);
}

// ---------- 구 상세에서 쓰는 가격 표기 ----------
const priceTag = year => (isActual(year) ? '실거래' : '추정');

// ---------- 구 상세 ----------
function openDetailPanel(name) {
  selectedDistrict = name;
  const meta = DISTRICT_META[name] || {};

  $('detailTitle').textContent = name;
  $('detailPeriod').textContent = meta.period || '';
  $('detailStory').textContent = meta.story || '';

  const d = guChange(name, currentYear);
  const base = POPULATION_DATA[FIRST_YEAR][name];
  $('detailPopChange').textContent = currentYear === FIRST_YEAR ? '기준 연도' : `${people(d)} (${signedPct(pct(base + d, base))})`;
  const prev = prevYearOf(currentYear);
  $('detailPopYoY').textContent = prev ? people(POPULATION_DATA[currentYear][name] - POPULATION_DATA[prev][name]) : '-';

  const price = PRICE_DATA[currentYear]?.[name];
  $('detailPrice').textContent = price == null ? '자료 없음'
    : `${fmt(price)}만원 · ${priceTag(currentYear)}`;
  const p0 = PRICE_DATA[PRICE_BASE_YEAR][name], p1 = PRICE_DATA[LAST_YEAR][name];
  $('detailPriceChange').textContent = (p0 && p1) ? `×${(p1 / p0).toFixed(1)}` : '-';

  const related = storiesOfDistrict(name);
  $('detailStories').innerHTML = related.length
    ? `<h4>이 구가 나온 기사 (누르면 그 해로 이동)</h4>` + related.map(st =>
        `<button class="ds-item" data-year="${st.year}"><span class="ds-year">${st.year}</span>${esc(st.outlet)} · ${esc(st.text)}</button>`).join('')
    : '<p class="ds-none">이 구를 직접 다룬 선별 기사는 아직 없습니다.</p>';
  $('newsLink').hidden = related.length > 0;                      // 선별 기사가 있으면 검색 링크는 숨김

  const q = encodeURIComponent(`${name} 아파트`);
  $('newsLink').href =
    `https://search.naver.com/search.naver?where=news&query=${q}&ds=${currentYear}.01.01&de=${currentYear}.12.31` +
    `&nso=so%3Ar%2Cp%3Afrom${currentYear}0101to${currentYear}1231`;
  $('newsLabel').textContent = `${currentYear}년 ${name} 아파트 뉴스`;

  drawMiniCharts(name);
  $('detailPanel').classList.add('open');
  document.body.classList.add('detail-open');
}

function closeDetail() {
  $('detailPanel').classList.remove('open');
  document.body.classList.remove('detail-open');
  selectedDistrict = null;
}

// ---------- 차트 (캔버스, 고해상도 대응) ----------
function setupCanvas(id, w, h) {
  const canvas = $(id);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

function normalizer(values, yTop, yBot) {
  const valid = values.filter(v => v !== null && v !== undefined);
  const max = Math.max(...valid), min = Math.min(...valid);
  return v => yBot - ((v - min) / (max - min || 1)) * (yBot - yTop);
}

function drawXLabels(ctx, xs, y, curYear, color = '#a1a6ad') {
  ctx.font = '11px Pretendard, sans-serif';
  ctx.textAlign = 'center';
  YEARS.forEach((yr, i) => {
    if (yr % 5 !== 0 && yr !== curYear) return;
    if (yr !== curYear && Math.abs(yr - curYear) <= 2) return;     // 현재 연도 라벨과 겹치면 생략
    ctx.fillStyle = yr === curYear ? '#f4f4f5' : color;
    ctx.font = (yr === curYear ? '700 ' : '') + '11px Pretendard, sans-serif';
    ctx.fillText(String(yr), xs[i], y);
  });
}

// 메인 'X' 차트: 인구 변화(청록)와 평당가(주황)가 엇갈리는 모양. 현재 연도까지만 진하게 그려져 시간이 흐르며 그려진다.
function drawTrendChart() {
  const canvas = $('trendChart');
  const W = Math.round((canvas.parentElement && canvas.parentElement.clientWidth) || 324);
  const H = window.innerWidth <= 900 ? 124 : 210;
  const ctx = setupCanvas('trendChart', W, H);
  const box = { x0: 20, x1: W - 20, yTop: 26, yBot: H - 56 };
  const n = YEARS.length, cur = yearIdx(currentYear);
  const xs = YEARS.map((_, i) => box.x0 + (i / (n - 1)) * (box.x1 - box.x0));

  const series = [
    { vals: YEARS.map(seoulChange), color: TEAL, est: null, label: '인구 변화', labelDy: 20 },
    { vals: YEARS.map(y => SEOUL_PRICE[y]), color: ORANGE, est: YEARS.map(y => !isActual(y)), label: '평당가', labelDy: -12 }
  ];

  // 현재 막 구간을 옅게 칠한다
  const act = actOf(currentYear);
  const a0 = act.start - FIRST_YEAR, a1 = act.end - FIRST_YEAR;
  const bx0 = a0 === 0 ? xs[0] - 6 : (xs[a0 - 1] + xs[a0]) / 2;
  const bx1 = a1 === n - 1 ? xs[n - 1] + 6 : (xs[a1] + xs[a1 + 1]) / 2;
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(bx0, 6, bx1 - bx0, box.yBot + 8 - 6);

  // 이야기가 있는 해: 아래쪽 청록 점
  ctx.fillStyle = TEAL;
  STORY_YEARS.forEach(y => { ctx.beginPath(); ctx.arc(xs[yearIdx(y)], H - 24, 2.6, 0, Math.PI * 2); ctx.fill(); });

  // 현재 연도 가이드
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
  ctx.beginPath(); ctx.moveTo(xs[cur], 8); ctx.lineTo(xs[cur], box.yBot + 6); ctx.stroke(); ctx.setLineDash([]);

  series.forEach(s => {
    const ny = normalizer(s.vals, box.yTop, box.yBot);
    const ys = s.vals.map(ny);
    ctx.lineWidth = 3.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';

    // 아직 오지 않은 해: 흐리게
    ctx.strokeStyle = s.color; ctx.globalAlpha = 0.2; ctx.setLineDash([]);
    ctx.beginPath(); xs.forEach((x, i) => (i ? ctx.lineTo(x, ys[i]) : ctx.moveTo(x, ys[i]))); ctx.stroke();

    // 지나온 해: 진하게 (추정 구간은 점선)
    ctx.globalAlpha = 1;
    for (let i = 1; i <= cur; i++) {
      ctx.setLineDash(s.est && (s.est[i] || s.est[i - 1]) ? [5, 4] : []);
      ctx.beginPath(); ctx.moveTo(xs[i - 1], ys[i - 1]); ctx.lineTo(xs[i], ys[i]); ctx.stroke();
    }
    ctx.setLineDash([]);

    // 실측 앵커 점
    if (s.est) YEARS.forEach((y, i) => {
      if (i > cur || s.est[i]) return;
      ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(xs[i], ys[i], 3.6, 0, Math.PI * 2); ctx.fill();
    });

    // 현재 연도 점 (후광)
    ctx.fillStyle = s.color; ctx.globalAlpha = 0.25;
    ctx.beginPath(); ctx.arc(xs[cur], ys[cur], 11, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(xs[cur], ys[cur], 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = BG; ctx.beginPath(); ctx.arc(xs[cur], ys[cur], 2, 0, Math.PI * 2); ctx.fill();

    // 선 이름 (2025 끝점 옆)
    ctx.font = '700 12px Pretendard, sans-serif'; ctx.textAlign = 'right';
    ctx.fillStyle = s.color;
    ctx.fillText(s.label, box.x1, ys[n - 1] + s.labelDy);
  });

  drawXLabels(ctx, xs, H - 8, currentYear);
}

// 미니 차트 (구 상세)
function plotSeries(ctx, values, color, box, estFlags, curYear) {
  const ny = normalizer(values, box.yTop, box.yBot);
  const xs = YEARS.map((_, i) => box.x0 + (i / (YEARS.length - 1)) * (box.x1 - box.x0));
  const ys = values.map(v => (v === null || v === undefined ? null : ny(v)));

  ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.lineJoin = 'round';
  for (let i = 1; i < xs.length; i++) {
    if (ys[i] === null || ys[i - 1] === null) continue;
    ctx.setLineDash(estFlags && (estFlags[i] || estFlags[i - 1]) ? [4, 3] : []);
    ctx.beginPath(); ctx.moveTo(xs[i - 1], ys[i - 1]); ctx.lineTo(xs[i], ys[i]); ctx.stroke();
  }
  ctx.setLineDash([]);

  YEARS.forEach((y, i) => {
    if (ys[i] === null) return;
    const isCur = y === curYear, est = estFlags && estFlags[i];
    if (est && !isCur) return;
    ctx.beginPath(); ctx.arc(xs[i], ys[i], isCur ? 5 : 3.2, 0, Math.PI * 2);
    if (est) { ctx.fillStyle = BG; ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }
    else { ctx.fillStyle = color; ctx.fill(); }
  });
  return xs;
}

function drawMiniCharts(name) {
  const box = { x0: 14, x1: 266, yTop: 16, yBot: 88 };

  let ctx = setupCanvas('popChart', 280, 120);
  // 0선(2005년 수준)
  const popVals = YEARS.map(y => guChange(name, y));
  const ny = normalizer(popVals, box.yTop, box.yBot);
  ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(box.x0, ny(0)); ctx.lineTo(box.x1, ny(0)); ctx.stroke(); ctx.setLineDash([]);
  let xs = plotSeries(ctx, popVals, TEAL, box, null, currentYear);
  drawXLabels(ctx, xs, 114, currentYear);

  ctx = setupCanvas('priceChart', 280, 120);
  xs = plotSeries(ctx, YEARS.map(y => PRICE_DATA[y][name]), ORANGE, box, YEARS.map(y => !isActual(y)), currentYear);
  drawXLabels(ctx, xs, 114, currentYear);
}

// ---------- 시점 이동 ----------
function setYear(year) {
  if (!YEARS.includes(year)) return;
  currentYear = year;
  const hadHighlight = highlightSet.size > 0;
  highlightSet = new Set(storiesOf(year).flatMap(st => st.districts));   // 이야기가 가리키는 구
  updateStats();
  updateDistrictStyles();
  updateDots();
  renderStoryCard();
  if (hadHighlight || highlightSet.size) updateLabels();
  if (selectedDistrict) openDetailPanel(selectedDistrict);
}
function stepYear(dir) {
  setYear(Math.max(FIRST_YEAR, Math.min(LAST_YEAR, currentYear + dir)));
}

// 재생 = 이야기 따라가기: 이야기가 있는 해에서는 오래 머물고, 없는 해는 빠르게 지나간다.
const dwellFor = year => { const n = storiesOf(year).length; return n ? STORY_MS + (n - 1) * 2500 : PLAY_MS; };

function setPlaying(on) {
  isPlaying = on;
  const btn = $('playBtn');
  btn.textContent = on ? '멈춤' : '이야기 따라가기';
  btn.classList.toggle('playing', on);
  clearTimeout(playTimer);
  if (on) {
    if (currentYear >= LAST_YEAR) setYear(FIRST_YEAR);          // 끝에서 다시 누르면 처음부터
    scheduleNext();
  }
}
function scheduleNext() {
  clearTimeout(playTimer);
  playTimer = setTimeout(() => {
    if (!isPlaying) return;
    if (currentYear >= LAST_YEAR) { setPlaying(false); return; }
    setYear(currentYear + 1);
    scheduleNext();
  }, dwellFor(currentYear));
}
const togglePlay = () => setPlaying(!isPlaying);
const stopPlay = () => { if (isPlaying) setPlaying(false); };

// ---------- 지도 초기화 ----------
function fitSeoul() {
  if (!geoLayer) return;
  const narrow = window.innerWidth <= 900;
  map.fitBounds(geoLayer.getBounds(), {
    paddingTopLeft: narrow ? [16, Math.round(window.innerHeight * 0.4)] : [400, 64],
    paddingBottomRight: [28, narrow ? 80 : 130],
    animate: false
  });
}

// 구 이름 라벨. 이야기가 가리키는 구는 이름 + 인구 변화 + 평당가를 함께 보여준다.
function labelIcon(name) {
  if (highlightSet.has(name)) {
    const pop = currentYear === FIRST_YEAR ? '기준 연도' : people(guChange(name, currentYear));
    const price = PRICE_DATA[currentYear][name];
    return L.divIcon({
      className: 'gu-label', iconSize: [0, 0],
      html: `<span class="hl"><b>${name}</b><i class="t">${pop}</i><i class="o">${fmt(price)}만원</i></span>`
    });
  }
  return L.divIcon({
    className: 'gu-label' + (highlightSet.size ? ' dim' : ''), iconSize: [0, 0],
    html: `<span>${name.replace(/구$/, '')}</span>`
  });
}
function updateLabels() {
  Object.entries(labelMarkers).forEach(([name, m]) => m.setIcon(labelIcon(name)));
}
function addGuLabels() {
  geoLayer.eachLayer(layer => {
    const name = layer.feature.properties.SIG_KOR_NM;
    labelMarkers[name] = L.marker(layer.getBounds().getCenter(), {
      icon: labelIcon(name), interactive: false, keyboard: false, zIndexOffset: highlightSet.has(name) ? 1000 : 0
    }).addTo(map);
  });
}

function openInfo() {
  $('creditLine').textContent = CREDITS.author || '';
  $('infoModal').hidden = false;
}
const closeInfo = () => { $('infoModal').hidden = true; };

async function init() {
  // 배경지도(도로·타일) 없이 행정구역 경계만 그린다
  map = L.map('map', {
    center: [37.5665, 126.9780], zoom: 11, minZoom: 9, maxZoom: 15,
    zoomControl: false, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5
  });

  buildActsBar();
  buildTicks();
  updateLegend();
  updateStats();
  renderStoryCard();

  try {
    const response = await fetch(
      'https://cdn.jsdelivr.net/gh/southkorea/seoul-maps@master/juso/2015/json/seoul_municipalities_geo_simple.json'
    );
    const geoData = await response.json();

    geoLayer = L.geoJSON(geoData, {
      style: { fillColor: LAND, fillOpacity: 1, color: BORDER, weight: 1.5, opacity: 1, lineJoin: 'round' },
      onEachFeature: (feature, layer) => {
        const name = feature.properties.SIG_KOR_NM;
        layer.on('click', () => openDetailPanel(name));
        // 호버: 말풍선 없이, 외곽선이 진해지고 면 색이 밝아진다
        layer.on('mouseover', () => {
          const base = baseStyle(name);
          layer.setStyle({ weight: 3.5, color: TEAL, fillOpacity: Math.min(1, base.fillOpacity + 0.2) });
          layer.bringToFront();
        });
        layer.on('mouseout', () => layer.setStyle(baseStyle(name)));
      }
    }).addTo(map);

    addGuLabels();
    fitSeoul();
    map.setMaxBounds(geoLayer.getBounds().pad(0.6));
    updateDistrictStyles();
    updateDots();
  } catch (error) {
    console.error('GeoJSON 로드 실패:', error);
    $('mapError').hidden = false;
  }

  $('yearSlider').addEventListener('input', e => { stopPlay(); setYear(YEARS[parseInt(e.target.value)]); });
  $('playBtn').addEventListener('click', togglePlay);
  $('prevStory').addEventListener('click', () => jumpStory(-1));
  $('nextStory').addEventListener('click', () => jumpStory(1));
  $('detailStories').addEventListener('click', e => {
    const b = e.target.closest('.ds-item');
    if (b) { stopPlay(); setYear(parseInt(b.dataset.year)); }
  });

  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.toggle-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      displayMode = btn.dataset.mode;
      updateLegend();
      updateDistrictStyles();
      updateDots();
    });
  });

  $('zoomIn').addEventListener('click', () => map.zoomIn());
  $('zoomOut').addEventListener('click', () => map.zoomOut());
  $('infoBtn').addEventListener('click', openInfo);
  $('closeInfo').addEventListener('click', closeInfo);
  $('infoModal').addEventListener('click', e => { if (e.target === $('infoModal')) closeInfo(); });
  $('closeDetail').addEventListener('click', closeDetail);

  document.addEventListener('keydown', e => {
    if (e.code === 'Escape') { if (!$('infoModal').hidden) closeInfo(); else closeDetail(); }
    else if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowLeft') { stopPlay(); stepYear(-1); }
    else if (e.code === 'ArrowRight') { stopPlay(); stepYear(1); }
  });

  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { fitSeoul(); drawTrendChart(); if (selectedDistrict) drawMiniCharts(selectedDistrict); }, 150);
  });
}

init();
