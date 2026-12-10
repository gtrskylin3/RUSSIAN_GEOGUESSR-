import { GuessMap } from './map.js';

const $ = (id) => document.getElementById(id);
const API = '/api/tournament';
const SESSION = 'georussia.tournament';
const number = new Intl.NumberFormat('ru-RU');
let session = null;
let state = null;
let guess = null;
let map;
let poll;
let timer;
let generation = 0;
let busy = false;
let clockOffset = 0;
let config;
let lastRound = 0;
let lastPhase = '';
let requestedCode = '';
let lastLeaders = '';
let lastRoster = '';
let pollFailures = 0;
let pollController;
let lastSecond = null;
let actionVersion = 0;

function status(message = '') {
  $('tournament-status').textContent = message;
  $('tournament-status').hidden = !message;
}

async function request(path, method = 'GET', payload, token = session?.token, signal) {
  // Polling supplies its own abort signal; all other requests need a deadline too.
  const controller = signal ? null : new AbortController();
  const timeout = controller ? setTimeout(() => controller.abort(), method === 'GET' ? 8000 : 10000) : null;
  const started = performance.now();
  try {
    const response = await fetch(API + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      cache: 'no-store',
      signal: signal || controller.signal,
    });
    let data;
    try { data = await response.json(); }
    catch (error) {
      if (error.name === 'AbortError') throw error;
      data = null;
    }
    const received = performance.now();
    if (!response.ok || !data) throw new Error(data?.error || 'Турнирный сервер недоступен. Запустите server.py.');
    if (Number.isFinite(data.serverTime)) {
      // NTP-style midpoint estimate, subtracting known server processing time.
      // Keep time on the monotonic browser clock so wall-clock changes do not affect rounds.
      const serverReceived = data.serverReceivedTime;
      const serverSent = data.serverSentTime;
      if (Number.isFinite(serverReceived) && Number.isFinite(serverSent) && serverSent >= serverReceived) {
        const networkTime = Math.max(0, received - started - (serverSent - serverReceived));
        data.clientClockOffset = serverSent + networkTime / 2 - received;
      } else {
        // Compatibility with a server running an older version during deployment.
        data.clientClockOffset = data.serverTime + (received - started) / 2 - received;
      }
    }
    return data;
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
}

function remember(value) {
  session = value;
  try { sessionStorage.setItem(SESSION, JSON.stringify(value)); } catch {}
}

function loadSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION)); } catch { return null; }
}

function entry() {
  $('tournament-entry').hidden = false;
  $('tournament-entry').classList.toggle('join-only', Boolean(requestedCode));
  $('tournament-create').hidden = Boolean(requestedCode);
  $('tournament-other-room').hidden = !requestedCode;
  $('tournament-room').hidden = true;
  $('tournament-subtitle').textContent = 'Три раунда · 45 секунд на ответ · до 15 000 очков';
}

export function leaveTournamentScreen() {
  generation++;
  clearTimeout(poll);
  pollController?.abort();
  pollController = null;
  pollFailures = 0;
  lastLeaders = '';
  lastRoster = '';
  lastSecond = null;
  clearInterval(timer);
  state = null;
  lastRound = 0;
  lastPhase = '';
  guess = null;
}

export function openTournament(code) {
  leaveTournamentScreen();
  status();
  requestedCode = code?.toUpperCase() || '';
  entry();
  session = loadSession();
  const requested = requestedCode;
  if (requested) $('room-code').value = requested;
  if (session?.code && (!requested || session.code === requested)) {
    refresh(generation);
    timer = setInterval(updateTimer, 250);
  }
}

async function refresh(epoch) {
  if (epoch !== generation || !session) return;
  const version = actionVersion;
  const controller = new AbortController();
  pollController = controller;
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const result = await request(`/rooms/${session.code}`, 'GET', undefined, session.token, controller.signal);
    if (epoch === generation) pollFailures = 0;
    if (epoch !== generation || busy || version !== actionVersion) return;
    if (state && result.serverTime < state.serverTime) return;
    render(result);
    status();
  } catch (error) {
    if (epoch !== generation) return;
    pollFailures++;
    status(error.name === 'AbortError' ? 'Сервер не ответил. Повторяем подключение.' : error.message);
    if (!state) entry();
  } finally {
    clearTimeout(timeout);
    if (pollController === controller) pollController = null;
    if (epoch === generation && session && state?.phase !== 'finished') {
      const delay = pollFailures ? Math.min(12000, 1500 * 2 ** Math.min(pollFailures, 3)) : document.hidden ? 4000 : state?.phase === 'guess' ? 1200 : 2000;
      poll = setTimeout(() => refresh(epoch), delay + Math.random() * 350);
    }
  }
}

function connect(value) {
  remember(value);
  if (location.hash !== `#tournament/${value.code}`) location.hash = `tournament/${value.code}`;
  else openTournament(value.code);
}

async function run(action) {
  if (busy) return;
  busy = true;
  actionVersion++;
  const epoch = generation;
  try { status(); await action(epoch); }
  catch (error) {
    if (epoch === generation) status(error.name === 'AbortError'
      ? 'Сервер не ответил вовремя. Если вы отправили действие, проверьте состояние комнаты перед повтором.'
      : error.message);
  }
  finally { busy = false; syncControls(); }
}

function syncControls() {
  $('tournament-create').querySelector('button').disabled = busy;
  $('tournament-join').querySelector('button').disabled = busy;
  $('tournament-start').disabled = busy || !state?.players;
  $('tournament-next').disabled = busy;
  $('tournament-submit').disabled = busy || !guess || state?.phase !== 'guess' || state.submitted || performance.now() + clockOffset >= state.deadline;
}

function updateTimer() {
  if (!state || state.phase !== 'guess') return;
  const remaining = Math.max(0, Math.ceil((state.deadline - performance.now() - clockOffset) / 1000));
  if (remaining === lastSecond) return;
  lastSecond = remaining;
  $('tournament-timer').textContent = `0:${String(remaining).padStart(2, '0')}`;
  $('tournament-timer-box').classList.toggle('urgent', remaining <= 10);
  if (!remaining && !state.submitted && state.role === 'player') $('tournament-map-help').textContent = 'Время вышло. Ожидаем результаты.';
  syncControls();
}

function renderLeaderboard() {
  const key = JSON.stringify([state.self, state.leaderboard]);
  if (key === lastLeaders) return;
  lastLeaders = key;
  const body = $('tournament-leaders');
  body.replaceChildren(...state.leaderboard.map((player) => {
    const row = document.createElement('tr');
    if (player.name === state.self) row.className = 'current-player';
    const values = [player.rank, player.name, ...Array.from({ length: 3 }, (_, i) => player.rounds[i] === undefined ? '—' : number.format(player.rounds[i])), number.format(player.total)];
    for (const value of values) {
      const td = document.createElement('td');
      td.textContent = value;
      row.append(td);
    }
    return row;
  }));
}

function setInvite() {
  const base = $('tournament-base').value.trim().replace(/\/+$/, '');
  if (!base || !$('tournament-base').validity.valid || !state) return;
  try {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
  } catch { status('Укажите доступный HTTP(S)-адрес без параметров.'); return; }
  const target = `${base}/#tournament/${state.code}`;
  $('tournament-join-link').href = target;
  $('tournament-join-link').textContent = target;
  const url = `${API}/rooms/${state.code}/qr?base=${encodeURIComponent(base)}`;
  if ($('tournament-qr').getAttribute('src') !== url) $('tournament-qr').src = url;
}

function setupMap() {
  if (!map) {
    map = new GuessMap($('tournament-map'), (point) => {
      if (state?.phase !== 'guess' || state.submitted || state.role !== 'player' || performance.now() + clockOffset >= state.deadline) return false;
      guess = point;
      $('tournament-map-help').textContent = 'Метка установлена. Подтвердите ответ.';
      syncControls();
      return true;
    }, (message) => {
      if (state?.phase === 'guess' && !state.submitted) $('tournament-map-help').textContent = message;
    });
  }
  map.setRegion(state.mode === 'academy' ? 'academy' : state.mode === 'siberia' ? 'siberia' : 'russia');
  map.reset();
}

function distanceText(distance) {
  return distance === null ? 'Ответ не отправлен' : distance < 1 ? `${number.format(Math.round(distance * 1000))} м` : `${number.format(Number(distance.toFixed(1)))} км`;
}

function render(next) {
  const roundChanged = next.round !== lastRound;
  const phaseChanged = next.phase !== lastPhase;
  state = next;
  if (roundChanged || phaseChanged) lastSecond = null;
  if (next.phase === 'finished') {
    clearTimeout(poll);
    clearInterval(timer);
  }
  clockOffset = Number.isFinite(state.clientClockOffset) ? state.clientClockOffset : state.serverTime - performance.now();
  const host = state.role === 'host';
  const lobby = state.phase === 'lobby';
  const guessing = state.phase === 'guess';
  const finished = state.phase === 'finished';
  $('tournament-entry').hidden = true;
  $('tournament-room').hidden = false;
  $('tournament-lobby').hidden = !lobby;
  $('tournament-play').hidden = lobby;
  $('active-room-code').textContent = state.code;
  $('tournament-mode-label').textContent = state.label;
  $('tournament-player-count').textContent = `Участников: ${state.players}`;
  $('tournament-subtitle').textContent = host ? 'Вы — ведущий' : `Вы играете как ${state.self}`;
  if (lobby) {
    $('tournament-lobby-message').textContent = host ? 'Начните, когда все подключатся.' : 'Ведущий скоро начнёт игру.';
    $('tournament-invite').hidden = !host;
    const roster = JSON.stringify(state.leaderboard.map(({ name }) => name));
    if (roster !== lastRoster) {
      lastRoster = roster;
      $('tournament-roster').replaceChildren(...state.leaderboard.map(({ name }) => {
        const li = document.createElement('li'); li.textContent = name; return li;
      }));
    }
    if (host && (phaseChanged || !$('tournament-base').value)) {
      if (!config) request('/config').then((value) => {
        config = value;
        if (state?.role === 'host' && state.phase === 'lobby') {
          $('tournament-base').value = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? config.publicUrl : location.origin;
          setInvite();
        }
      }).catch((error) => status(error.message));
      else { $('tournament-base').value = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? config.publicUrl : location.origin; setInvite(); }
    }
  } else {
    $('tournament-round').textContent = finished ? 'Турнир завершён' : `Раунд ${state.round} / 3`;
    $('tournament-progress').replaceChildren(...Array.from({ length: 3 }, (_, i) => {
      const item = document.createElement('span'); item.className = finished || i < state.round - 1 ? 'done' : i === state.round - 1 ? 'active' : ''; return item;
    }));
    $('tournament-answered').textContent = `${state.answered} / ${state.players}`;
    $('tournament-play-grid').hidden = finished;
    $('tournament-play-grid').classList.toggle('host-view', host);
    $('tournament-map-panel').hidden = host;
    $('tournament-result').hidden = guessing || finished;
    $('tournament-timer-box').hidden = !guessing;
    $('tournament-submit').hidden = !guessing || state.submitted;
    $('tournament-table-title').textContent = finished ? 'Итоговая таблица лидеров' : 'Таблица лидеров';
    if (roundChanged || phaseChanged && lastPhase === '') {
      guess = null;
      $('tournament-photo').src = state.photo;
      $('tournament-photo').alt = 'Фотография загадочной локации';
      if (!host && !finished) setupMap();
    }
    if (guessing && !host) {
      if (state.submitted) { map.active = false; map.playerMarker?.dragging.disable(); $('tournament-map-help').textContent = 'Ответ принят. Ждём остальных игроков.'; }
      else if (roundChanged || phaseChanged) $('tournament-map-help').textContent = 'Поставьте метку и подтвердите ответ. Без подтверждения — 0 очков.';
    }
    if (!guessing && !finished && (roundChanged || phaseChanged)) {
      const place = state.place;
      $('tournament-place').textContent = place.name;
      $('tournament-description').textContent = `${place.city} · ${place.description}`;
      $('tournament-photo-credit').textContent = `${place.imageAuthor} · ${place.imageLicense}`;
      $('tournament-photo-credit').href = place.imageSource;
      $('tournament-fact').href = place.sourceUrl;
      $('tournament-photo').alt = place.name;
      $('tournament-next').hidden = !host;
      $('tournament-next').textContent = state.round === 3 ? 'Показать итоги' : 'Следующий раунд';
      $('tournament-personal-score').textContent = host ? 'Все ответы приняты. Можно перейти к следующему раунду.' : `${distanceText(state.result?.distance ?? null)} · +${number.format(state.result?.points ?? 0)} очков`;
      if (!host) {
        map.showGuess(state.result?.guess);
        map.reveal({ answer: { lat: place.latitude, lng: place.longitude }, place });
        $('tournament-map-help').textContent = 'Зелёная метка — правильное место.';
      }
    }
    renderLeaderboard();
    updateTimer();
  }
  lastRound = state.round;
  lastPhase = state.phase;
  syncControls();
}

async function roomAction(action, payload = {}) {
  await run(async (epoch) => {
    syncControls();
    const result = await request(`/rooms/${session.code}/${action}`, 'POST', payload);
    if (generation === epoch) render(result);
  });
}

export function initTournament() {
  $('tournament-create').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async (epoch) => {
      syncControls();
      const value = await request('/rooms', 'POST', { mode: event.target.elements.mode.value }, null);
      if (generation === epoch) connect(value);
    });
  });
  $('tournament-join').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async (epoch) => {
      syncControls();
      const code = $('room-code').value.trim().toUpperCase();
      const value = await request(`/rooms/${code}/join`, 'POST', { name: $('player-name').value.trim() }, null);
      if (generation === epoch) connect(value);
    });
  });
  $('room-code').addEventListener('input', () => { $('room-code').value = $('room-code').value.toUpperCase(); });
  $('tournament-base').addEventListener('change', setInvite);
  $('tournament-start').addEventListener('click', () => roomAction('start'));
  $('tournament-next').addEventListener('click', () => roomAction('next'));
  $('tournament-submit').addEventListener('click', () => { if (guess && state) roomAction('guess', { ...guess, round: state.round }); });
  $('tournament-reset-map').addEventListener('click', () => map?.recenter());
  $('tournament-expand-map').addEventListener('click', () => {
    const expanded = $('tournament-play-grid').classList.toggle('map-expanded');
    $('tournament-expand-map').setAttribute('aria-pressed', String(expanded));
    map?.resize();
  });
  $('tournament-leave').addEventListener('click', () => {
    leaveTournamentScreen();
    remember(null);
    if (location.hash !== '#tournament') location.hash = 'tournament'; else entry();
  });
}
