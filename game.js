if (location.protocol === 'file:') {
  document.body.classList.add('file-protocol');
}

const $ = id => document.getElementById(id);
const ueeVideo = $('ueeVideo');
const energyVideo = $('energyVideo');

// ====== НАСТРОЙКА КАДРА ======
// zoom: 1 — всё видео целиком, 3+ — крупный план.
// focusX: 0.5 — центр по ширине.
// focusY: 0.16 — примерно голова (0 = верх, 0.5 = центр, 1 = низ).
// Если в лунке видно туловище/ноги вместо лица — уменьшай focusY (например 0.10),
// если лицо слишком обрезано — увеличивай до 0.20–0.25.
const UEE_CROP = {
  zoom: 3.1,
  focusX: 0.5,
  focusY: 0.16
};

const ENERGY_CROP = {
  zoom: 2.2,
  focusX: 0.5,
  focusY: 0.20
};

// ====== ЭТАПЫ ======
const stages = [
  { mode: 'Лёгкий',  hits: 6, time: 18000, popTime: 2200, pauseTime: 1100 },
  { mode: 'Средний', hits: 6, time: 14000, popTime: 1400, pauseTime: 800 },
  { mode: 'Хардкор', hits: 6, time: 10000, popTime: 900,  pauseTime: 500 }
];

let stageIndex = 0;
let hits = 0;
let activeSlot = -1;
let popTimeout = null;
let nextTimeout = null;
let timerId = null;
let stageEndTime = 0;
let playing = false;
let currentAudio = null;

// ====== ЗВУК ======
function playSound(src, onEnded) {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  currentAudio = new Audio(src);
  currentAudio.play().catch(() => {});
  if (onEnded) currentAudio.onended = onEnded;
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(id).classList.add('active');
}

// ====== ХРОМАКЕЙ ======
const offCanvas = document.createElement('canvas');
const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });
const slotCanvases = [...document.querySelectorAll('.slot-canvas')];
const slotCtxs = slotCanvases.map(c => c.getContext('2d'));

function applyChromaKey(ctx, w, h) {
  try {
    const frame = ctx.getImageData(0, 0, w, h);
    const d = frame.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];

      // Ярко-зелёный и тёмно-зелёный фон
      if (g > 80 && g > r * 1.22 && g > b * 1.22) {
        d[i + 3] = 0;
      } else if (g > r * 1.10 && g > b * 1.10 && g > 100) {
        // Подавляем зелёную кайму
        d[i + 1] = Math.max(r, b);
      }
    }
    ctx.putImageData(frame, 0, 0);
  } catch (e) {
    console.warn('Chroma key blocked (нужен http/https):', e);
  }
}

// Рисует видео так, чтобы точка (focusX, focusY) была в центре канваса
function drawCroppedVideo(ctx, video, crop, cw, ch) {
  if (video.readyState < 2) return;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  ctx.clearRect(0, 0, cw, ch);

  const baseScale = Math.max(cw / vw, ch / vh);
  const scale = baseScale * crop.zoom;
  const dw = vw * scale;
  const dh = vh * scale;

  const dx = cw / 2 - crop.focusX * dw;
  const dy = ch / 2 - crop.focusY * dh;

  ctx.drawImage(video, dx, dy, dw, dh);
}

function updateUeeBuffer() {
  if (ueeVideo.readyState < 2 || !ueeVideo.videoWidth) return;
  const w = 240;
  const h = 240;
  if (offCanvas.width !== w || offCanvas.height !== h) {
    offCanvas.width = w;
    offCanvas.height = h;
  }
  drawCroppedVideo(offCtx, ueeVideo, UEE_CROP, w, h);
  applyChromaKey(offCtx, w, h);
}

function renderSlots() {
  updateUeeBuffer();

  slotCanvases.forEach((canvas, idx) => {
    const ctx = slotCtxs[idx];
    if (canvas.width !== canvas.clientWidth || canvas.height !== canvas.clientHeight) {
      canvas.width = canvas.clientWidth || 150;
      canvas.height = canvas.clientHeight || 150;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (idx === activeSlot && offCanvas.width) {
      ctx.drawImage(offCanvas, 0, 0, canvas.width, canvas.height);
    }
  });

  requestAnimationFrame(renderSlots);
}

// ====== СТАРТ + РАЗБЛОКИРОВКА ЗВУКА ВИДЕО ======
$('startBtn').addEventListener('click', () => {
  // Разблокировка звука для обоих видео по жесту пользователя
  [ueeVideo, energyVideo].forEach(v => {
    v.muted = false;
    v.volume = 1;
    const p = v.play();
    if (p && p.then) {
      p.then(() => {
        v.pause();
        v.currentTime = 0;
      }).catch(() => {});
    }
  });

  playSound('assets/intro.ogg', () => {
    stageIndex = 0;
    startStage();
  });
});

// ====== ЭТАП ======
function startStage() {
  const st = stages[stageIndex];
  hits = 0;
  activeSlot = -1;
  playing = true;
  stageEndTime = Date.now() + st.time;

  $('modeLabel').textContent = st.mode;
  $('hitsLabel').textContent = `0 / ${st.hits}`;
  $('timerLabel').textContent = (st.time / 1000).toFixed(1);

  showScreen('game');

  clearInterval(timerId);
  timerId = setInterval(() => {
    const left = stageEndTime - Date.now();
    if (left <= 0) {
      $('timerLabel').textContent = '0.0';
      playerLose();
      return;
    }
    $('timerLabel').textContent = (left / 1000).toFixed(1);
  }, 50);

  scheduleNextPop();
}

function scheduleNextPop() {
  clearTimeout(nextTimeout);
  if (!playing) return;

  const st = stages[stageIndex];
  nextTimeout = setTimeout(() => {
    if (!playing) return;
    spawnTarget();
  }, st.pauseTime);
}

function clearActiveSlot() {
  document.querySelectorAll('.hole').forEach(h => h.classList.remove('active'));
  activeSlot = -1;
  $('hitWord').classList.remove('show');
  clearTimeout(popTimeout);
  ueeVideo.pause();
}

function spawnTarget() {
  if (!playing) return;

  const st = stages[stageIndex];
  let slot;
  do {
    slot = Math.floor(Math.random() * 6);
  } while (slot === activeSlot);

  activeSlot = slot;

  const hole = document.querySelector(`.hole[data-slot="${slot}"]`);
  hole.classList.add('active');
  $('hitWord').classList.add('show');

  // Проигрываем видео с "УЭЭЭЭЭ" со звуком с самого начала
  ueeVideo.muted = false;
  ueeVideo.volume = 1;
  ueeVideo.currentTime = 0;
  ueeVideo.play().catch(() => {});

  clearTimeout(popTimeout);
  popTimeout = setTimeout(() => {
    if (!playing) return;
    playerLose();
  }, st.popTime);
}

// ====== МОЛОТОК ======
const hammer = $('hammer');

function moveHammer(x, y) {
  hammer.style.left = (x - 55) + 'px';
  hammer.style.top = (y - 95) + 'px';
}

window.addEventListener('pointermove', e => moveHammer(e.clientX, e.clientY));
window.addEventListener('touchmove', e => {
  if (e.touches[0]) moveHammer(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: true });

function swingHammer() {
  hammer.classList.add('swing');
  setTimeout(() => hammer.classList.remove('swing'), 110);
}

document.querySelectorAll('.hole').forEach(hole => {
  hole.addEventListener('pointerdown', e => {
    if (!playing) return;
    e.preventDefault();

    const slot = Number(hole.dataset.slot);
    const st = stages[stageIndex];

    moveHammer(e.clientX, e.clientY);
    swingHammer();

    if (slot === activeSlot) {
      hits++;
      clearActiveSlot();
      $('hitsLabel').textContent = `${hits} / ${st.hits}`;

      if (hits >= st.hits) {
        clearInterval(timerId);
        playing = false;
        stagePassed();
      } else {
        scheduleNextPop();
      }
    } else {
      playerLose();
    }
  });
});

// ====== ПЕРЕХОД МЕЖДУ ЭТАПАМИ ======
function stagePassed() {
  clearActiveSlot();
  clearInterval(timerId);
  clearTimeout(nextTimeout);

  stageIndex++;
  if (stageIndex >= stages.length) {
    playerWin();
    return;
  }

  showScreen('transition');

  const ec = $('energyCanvas');
  const ectx = ec.getContext('2d', { willReadFrequently: true });
  ec.width = 480;
  ec.height = 480;

  energyVideo.muted = false;
  energyVideo.volume = 1;
  energyVideo.currentTime = 0;

  let transitionEnded = false;

  const endTransition = () => {
    if (transitionEnded) return;
    transitionEnded = true;
    energyVideo.pause();
    startStage();
  };

  energyVideo.onended = endTransition;

  energyVideo.play().catch(() => {});

  const energyLoop = () => {
    if (transitionEnded) return;
    if (energyVideo.readyState >= 2 && energyVideo.videoWidth) {
      drawCroppedVideo(ectx, energyVideo, ENERGY_CROP, ec.width, ec.height);
      applyChromaKey(ectx, ec.width, ec.height);
    }
    requestAnimationFrame(energyLoop);
  };
  energyLoop();

  // Страховка, если видео не загрузилось или зациклилось
  setTimeout(endTransition, 4000);
}

// ====== ПОБЕДА / ПОРАЖЕНИЕ ======
function playerWin() {
  playing = false;
  clearInterval(timerId);
  clearActiveSlot();

  $('modalText').textContent = 'ПОБЕДА! УЭЭЭЭЭ';
  showScreen('modal');
  playSound('assets/cry.ogg');
}

function playerLose() {
  playing = false;
  clearInterval(timerId);
  clearActiveSlot();

  $('modalText').textContent = 'ПРОМАХ! А ТЫ ШЛЮХА!';
  showScreen('modal');
  playSound('assets/shluha.ogg');
}

$('restartBtn').addEventListener('click', () => {
  if (currentAudio) currentAudio.pause();
  playing = false;
  clearActiveSlot();
  clearInterval(timerId);
  clearTimeout(nextTimeout);
  showScreen('menu');
});

renderSlots();
