// Если открыто как file:// — предупреждаем, т.к. Canvas-хромакей заблокируется
if (location.protocol === 'file:') {
  document.body.classList.add('file-protocol');
}

const $ = id => document.getElementById(id);

// ====== НАСТРОЙКИ КАДРИРОВАНИЯ ВИДЕО ======
// uee.mp4 снят в полный рост — приближаем к голове/груди.
// Если голова не попадает в лунку — меняй zoom и offsetY.
const UEE_CROP = {
  zoom: 2.6,       // увеличение (1 = всё видео целиком, 3 = только голова/торс)
  offsetX: 0.0,    // сдвиг по X в долях (-0.5 .. 0.5)
  offsetY: -0.22   // сдвиг вверх (отрицательное — поднимаем кадр к голове)
};

const ENERGY_CROP = {
  zoom: 1.8,
  offsetX: 0.0,
  offsetY: -0.1
};

// ====== ЭТАПЫ (по 6 попаданий) ======
const stages = [
  { mode: 'Лёгкий',  hits: 6, time: 15000, popTime: 1600, pauseTime: 900 },
  { mode: 'Средний', hits: 6, time: 12000, popTime: 1100, pauseTime: 650 },
  { mode: 'Хардкор', hits: 6, time: 9000,  popTime: 750,  pauseTime: 420 }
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

// ====== АУДИО ======
function playSound(src, onEnded) {
  if (currentAudio) { currentAudio.pause(); currentAudio = null; }
  currentAudio = new Audio(src);
  currentAudio.play().catch(() => {});
  if (onEnded) currentAudio.onended = onEnded;
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(id).classList.add('active');
}

// ====== ХРОМАКЕЙ ======
const ueeVideo = $('ueeVideo');
const offCanvas = document.createElement('canvas');
const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });
const slotCanvases = [...document.querySelectorAll('.slot-canvas')];
const slotCtxs = slotCanvases.map(c => c.getContext('2d'));

function applyChromaKey(ctx, w, h) {
  try {
    const frame = ctx.getImageData(0, 0, w, h);
    const d = frame.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i+1], b = d[i+2];
      // Убираем зелёный фон (включая тёмно-зелёный и яркий)
      if (g > 75 && g > r * 1.22 && g > b * 1.22) {
        d[i+3] = 0;
      } else if (g > r * 1.12 && g > b * 1.12 && g > 110) {
        // подавляем зелёную кайму по краям
        d[i+1] = Math.max(r, b);
      }
    }
    ctx.putImageData(frame, 0, 0);
  } catch (e) {
    // Если открыто через file:// — getImageData запрещён
    console.warn('Chroma key blocked (open via local server):', e);
  }
}

function drawCroppedVideo(ctx, video, crop, cw, ch) {
  if (video.readyState < 2) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;

  ctx.clearRect(0, 0, cw, ch);
  ctx.save();
  // масштабируем под лунку + zoom
  const baseScale = Math.max(cw / vw, ch / vh);
  const scale = baseScale * crop.zoom;
  const dw = vw * scale, dh = vh * scale;
  const dx = (cw - dw) / 2 + crop.offsetX * cw;
  const dy = (ch - dh) / 2 + crop.offsetY * ch;
  ctx.drawImage(video, dx, dy, dw, dh);
  ctx.restore();
}

// Обрабатываем ueeVideo в offCanvas один раз за кадр
function updateUeeBuffer() {
  if (ueeVideo.readyState < 2 || !ueeVideo.videoWidth) return;
  const w = 300, h = 300;
  if (offCanvas.width !== w || offCanvas.height !== h) {
    offCanvas.width = w;
    offCanvas.height = h;
  }
  drawCroppedVideo(offCtx, ueeVideo, UEE_CROP, w, h);
  applyChromaKey(offCtx, w, h);
}

// Отрисовка активной лунки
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
      // Рисуем из уже отхромакеенного буфера
      ctx.drawImage(offCanvas, 0, 0, canvas.width, canvas.height);
    }
  });

  requestAnimationFrame(renderSlots);
}

// ====== ЛОГИКА ИГРЫ ======
function startGame() {
  stageIndex = 0;
  playing = true;
  playSound('assets/intro.ogg', () => {
    startStage();
  });
}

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

  ueeVideo.currentTime = 0;
  ueeVideo.play().catch(() => {});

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

function spawnTarget() {
  if (!playing) return;
  const st = stages[stageIndex];

  // выбираем случайную свободную лунку
  let slot;
  do {
    slot = Math.floor(Math.random() * 6);
  } while (slot === activeSlot);

  activeSlot = slot;
  $('hitWord').classList.add('show');

  // если не успел ударить — промах = поражение
  clearTimeout(popTimeout);
  popTimeout = setTimeout(() => {
    if (!playing) return;
    $('hitWord').classList.remove('show');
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

// Клик по лунке
document.querySelectorAll('.hole').forEach(hole => {
  hole.addEventListener('pointerdown', e => {
    if (!playing) return;
    e.preventDefault();
    const slot = Number(hole.dataset.slot);
    const st = stages[stageIndex];

    moveHammer(e.clientX, e.clientY);
    swingHammer();

    if (slot === activeSlot) {
      // Попал!
      hits++;
      activeSlot = -1;
      clearTimeout(popTimeout);
      $('hitWord').classList.remove('show');
      $('hitsLabel').textContent = `${hits} / ${st.hits}`;

      if (hits >= st.hits) {
        clearInterval(timerId);
        playing = false;
        stagePassed();
      } else {
        scheduleNextPop();
      }
    } else {
      // Промах по пустой лунке
      playerLose();
    }
  });
});

// ====== ПЕРЕХОД МЕЖДУ ЭТАПАМИ ======
function stagePassed() {
  clearTimeout(popTimeout);
  clearTimeout(nextTimeout);
  activeSlot = -1;

  stageIndex++;
  if (stageIndex >= stages.length) {
    playerWin();
    return;
  }

  // Показываем energy.mp4 с хромакеем
  showScreen('transition');
  const ev = $('energyVideo');
  const ec = $('energyCanvas');
  const ectx = ec.getContext('2d', { willReadFrequently: true });

  ec.width = 480;
  ec.height = 480;

  ev.currentTime = 0;
  ev.play().catch(() => {});

  const energyLoop = () => {
    if (!$('transition').classList.contains('active')) return;
    if (ev.readyState >= 2 && ev.videoWidth) {
      drawCroppedVideo(ectx, ev, ENERGY_CROP, ec.width, ec.height);
      applyChromaKey(ectx, ec.width, ec.height);
    }
    requestAnimationFrame(energyLoop);
  };
  energyLoop();

  // Через 3 секунды — следующий этап
  setTimeout(() => {
    ev.pause();
    startStage();
  }, 3200);
}

// ====== ПОБЕДА / ПОРАЖЕНИЕ ======
function playerWin() {
  playing = false;
  clearInterval(timerId);
  clearTimeout(popTimeout);
  clearTimeout(nextTimeout);
  $('hitWord').classList.remove('show');
  ueeVideo.pause();

  $('modalText').textContent = 'ПОБЕДА! УЭЭЭЭЭ';
  showScreen('modal');
  playSound('assets/cry.ogg');
}

function playerLose() {
  playing = false;
  clearInterval(timerId);
  clearTimeout(popTimeout);
  clearTimeout(nextTimeout);
  $('hitWord').classList.remove('show');
  ueeVideo.pause();

  $('modalText').textContent = 'ПРОМАХ! А ТЫ ШЛЮХА!';
  showScreen('modal');
  playSound('assets/shluha.ogg');
}

// ====== КНОПКИ ======
$('startBtn').addEventListener('click', startGame);

$('restartBtn').addEventListener('click', () => {
  if (currentAudio) currentAudio.pause();
  playing = false;
  activeSlot = -1;
  clearInterval(timerId);
  clearTimeout(popTimeout);
  clearTimeout(nextTimeout);
  showScreen('menu');
});

// Запуск отрисовки лунок
renderSlots();