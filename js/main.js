import { initTournament, openTournament, leaveTournamentScreen } from './tournament.js';
import { DIFFICULTIES, Game, ROUND_COUNT, eligibleLocations } from './game.js';
import { GuessMap } from './map.js';
import { bestRecord, records, saveRecord, unlockLocation, unlockedLocations } from './storage.js';

const MODES = {
  mixed: { label: 'Смешанный режим', short: 'Смешанный', icon: 'shuffle', photo: '006', caption: 'Города, культура и природа' },
  cities: { label: 'Города', icon: 'city', photo: '003', caption: 'Улицы, площади и архитектура' },
  culture: { label: 'Культурное наследие', icon: 'culture', photo: '016', caption: 'Монастыри, крепости и памятники' },
  nature: { label: 'Природа', icon: 'nature', photo: '031', caption: 'Горы, озёра и заповедники' },
  siberia: { label: 'Сибирь', icon: 'nature', caption: 'От Оби до Байкала' },
  archive: { label: 'Исторические фотографии', icon: 'camera', caption: 'Снимки начала XX века' },
  academy: { label: 'Академгородок НСК', icon: 'city', caption: 'Кампус и знакомые места' },
  peoples: { label: 'Народы России', icon: 'users', caption: 'Памятники и культурные традиции' },
};
const mainModes = ['cities', 'culture', 'nature', 'mixed'];
const extraModes = ['siberia', 'archive', 'peoples', 'academy'];
const selector = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('ru-RU');
const distanceFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const count = (value) => number.format(value);
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
};
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const put = (id, value) => { selector(id).textContent = value; };
const distanceText = (km) => km === null ? '—' : km < 1 ? `${count(Math.round(km * 1000))} м` : `${distanceFormat.format(km)} км`;
const photoCredit = (place) => `${place.imageAuthor} · ${place.imageLicense}`;
const modeLink = (mode) => `#settings/${mode}`;

let locations = [];
let catalogError = false;
let selectedMode = 'mixed';
let selectedDifficulty = 'easy';
let game;
let gameMap;
let lastSummary;
let ticker;
let screen = 'home';

function createHomeModes() {
  for (const key of mainModes) {
    const mode = MODES[key];
    const card = node('a', undefined, 'category-card');
    card.href = modeLink(key);
    card.style.setProperty('--card-image', `url("assets/images/${mode.photo}.webp")`);
    const pictogram = node('span', undefined, 'stat-icon');
    pictogram.append(icon(mode.icon));
    card.append(pictogram, node('strong', mode.short ?? mode.label));
    selector('home-categories').append(card);
  }
  for (const key of extraModes) {
    const mode = MODES[key];
    const card = node('a', undefined, 'mode-chip');
    card.href = modeLink(key);
    card.append(icon(mode.icon), document.createTextNode(mode.label));
    selector('home-extras').append(card);
  }
}

function createOption(name, value, option) {
  const label = node('label', undefined, 'option');
  const input = node('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  const copy = node('span');
  copy.append(node('strong', option.label), node('small', option.caption));
  if (option.icon) label.append(icon(option.icon));
  label.append(copy, input);
  return label;
}

function createSettings() {
  for (const key of [...mainModes, ...extraModes]) {
    selector('categories').append(createOption('mode', key, MODES[key]));
  }
  for (const [key, difficulty] of Object.entries(DIFFICULTIES)) {
    selector('difficulties').append(createOption('difficulty', key, difficulty));
  }
  const form = selector('settings-form');
  form.addEventListener('change', () => {
    selectedMode = form.elements.mode.value;
    selectedDifficulty = form.elements.difficulty.value;
    history.replaceState(null, '', modeLink(selectedMode));
    syncSettings();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (selector('start-game').disabled) return;
    if (!window.L) {
      put('pool-message', 'Не удалось загрузить карту. Обновите страницу.');
      return;
    }
    game = new Game(locations, selectedMode, selectedDifficulty);
    lastSummary = null;
    location.hash = 'game';
  });
  selector('fallback-mode').addEventListener('click', () => { location.hash = modeLink('mixed'); });
}

function syncSettings() {
  const form = selector('settings-form');
  form.elements.mode.value = selectedMode;
  form.elements.difficulty.value = selectedDifficulty;
  const size = eligibleLocations(locations, selectedMode, selectedDifficulty).length;
  const enough = size >= ROUND_COUNT;
  const label = size === 1 ? 'место' : size >= 2 && size <= 4 ? 'места' : 'мест';
  let message = `Доступно ${size} ${label}.`;
  if (!locations.length) message = catalogError ? 'Каталог не загрузился. Обновите страницу.' : 'Загружаем каталог…';
  else if (!enough) message += ' Для игры нужно пять разных мест.';
  put('pool-message', message);
  selector('start-game').disabled = !enough;
  selector('fallback-mode').hidden = !locations.length || enough || selectedMode === 'mixed';
}

function selectScreen(name) {
  screen = name;
  for (const section of document.querySelectorAll('[data-screen]')) section.hidden = section.id !== screen;
  for (const link of document.querySelectorAll('[data-nav]')) {
    const active = name === link.dataset.nav || (link.dataset.nav === 'game' && ['game', 'settings', 'summary'].includes(name));
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  closeMenu();
}

function route() {
  const [page, mode] = location.hash.slice(1).split('/');
  const old = screen;
  let next = ['home', 'settings', 'game', 'summary', 'atlas', 'records', 'about', 'tournament'].includes(page) ? page : 'home';
  if ((next === 'game' && !game) || (next === 'summary' && !lastSummary)) next = 'settings';
  if (old === 'game' && next !== 'game') {
    stopTimer();
    if (game?.phase !== 'finished') game = null;
  }
  if (next === 'settings' && Object.hasOwn(MODES, mode)) selectedMode = mode;
  if (old === 'tournament' && next !== 'tournament') leaveTournamentScreen();
  selectScreen(next);
  switch (next) {
    case 'settings': syncSettings(); break;
    case 'game': if (old !== 'game') renderRound(); break;
    case 'summary': renderSummary(); break;
    case 'atlas': renderAtlas(); break;
    case 'records': renderRecords(); break;
    case 'tournament': openTournament(mode); break;
  }
  if (page === 'rules') {
    selector('rules').scrollIntoView();
  } else {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

function updateHeader() {
  put('header-record', count(bestRecord()));
}

function renderRound() {
  stopTimer();
  selector('round-result').hidden = true;
  selector('submit-guess').disabled = true;
  selector('submit-guess').hidden = false;
  selector('timer-box').classList.remove('urgent');
  selector('reset-map').disabled = false;
  put('game-mode', `${MODES[game.mode].label} · ${game.settings.label}`);
  put('round-title', `Раунд ${game.index + 1} / ${ROUND_COUNT}`);
  put('game-score', count(game.total));
  const progress = Array.from({ length: ROUND_COUNT }, (_, index) =>
    node('span', '', index === game.index ? 'active' : index < game.index ? 'done' : ''));
  selector('round-progress').replaceChildren(...progress);
  const photo = selector('round-photo');
  const photoStatus = selector('photo-status');
  photoStatus.hidden = true;
  selector('expand-photo').disabled = false;
  photo.alt = 'Фотография загадочной локации';
  photo.onerror = () => {
    photoStatus.textContent = 'Фотография не загрузилась.';
    photoStatus.hidden = false;
    selector('expand-photo').disabled = true;
  };
  photo.src = game.place.image;
  if (game.index + 1 < ROUND_COUNT) new Image().src = game.locations[game.index + 1].image;
  if (!gameMap) {
    gameMap = new GuessMap(selector('map'), (point) => {
      if (!game?.setGuess(point)) return false;
      selector('submit-guess').disabled = false;
      updateMapHelp('Метка установлена. Её можно перенести.');
      return true;
    }, (message) => updateMapHelp(message));
  }
  gameMap.setRegion(game.mode === 'academy' ? 'academy' : game.mode === 'siberia' ? 'siberia' : 'russia');
  gameMap.reset();
  updateMapHelp(gameMap.tileWarning ? 'Поставьте метку. Часть карты показана в резервном режиме.' : 'Поставьте метку на карте.');
  selector('hints').replaceChildren();
  updateHint();
  refreshTimer();
  if (game.deadline !== null) ticker = setInterval(refreshTimer, 200);
  selector('round-title').focus({ preventScroll: true });
}

function updateMapHelp(message) {
  if (game?.phase === 'guess') put('map-help', message);
}

function stopTimer() {
  clearInterval(ticker);
  ticker = undefined;
}

function refreshTimer() {
  if (game?.phase !== 'guess') return;
  const left = game.secondsLeft();
  if (left === null) {
    put('timer', 'Без лимита');
    return;
  }
  const minutes = Math.floor(left / 60);
  put('timer', `${minutes}:${String(left % 60).padStart(2, '0')}`);
  selector('timer-box').classList.toggle('urgent', left <= 15);
  if (left === 0) completeRound();
}

function updateHint() {
  const remaining = Math.min(game.settings.hints, game.place.hints.length) - game.hintsUsed;
  selector('hint').disabled = remaining === 0 || game.phase !== 'guess';
  put('hint-label', game.settings.hints === 0 ? 'Без подсказок' : `Подсказка · ${remaining}`);
}

function completeRound() {
  const result = game?.submit();
  if (!result) return;
  stopTimer();
  if (result.timedOut) put('timer', '0:00');
  const { place } = result;
  gameMap.reveal(result);
  selector('reset-map').disabled = true;
  selector('submit-guess').hidden = true;
  selector('hint').disabled = true;
  put('game-score', count(game.total));
  put('map-help', result.guess ? 'Оранжевая метка — ваш ответ. Зелёная — правильное место.' : 'Зелёная метка — правильное место.');
  put('result-category', MODES[place.category].label);
  put('result-title', place.name);
  put('result-region', `${place.city} · ${place.region}`);
  put('result-description', place.description);
  put('result-distance', distanceText(result.distance));
  put('result-points', `+${count(result.points)}`);
  selector('result-status').hidden = !result.timedOut;
  put('result-status', result.timedOut
    ? (result.guess ? 'Время закончилось. Засчитана последняя метка.' : 'Время закончилось. Метка отсутствует.')
    : '');
  const photoLink = selector('result-photo-source');
  photoLink.textContent = photoCredit(place);
  selector('result-source').href = place.sourceUrl;
  photoLink.href = place.imageSource;
  selector('round-photo').alt = place.name;
  put('next-round', game.results.length === ROUND_COUNT ? 'К итогам игры' : 'Следующий раунд');
  unlockLocation(place.id);
  if (selector('photo-dialog').open) selector('photo-dialog').close();
  const panel = selector('round-result');
  panel.hidden = false;
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'nearest', behavior: 'auto' });
}

function nextRound() {
  if (game?.phase !== 'result') return;
  if (game.next()) {
    renderRound();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  const previousBest = records().find((record) => record.mode === game.mode && record.difficulty === game.difficulty)?.points;
  const best = saveRecord(game.mode, game.difficulty, game.total);
  lastSummary = { mode: game.mode, difficulty: game.difficulty, results: game.results, total: game.total,
    best, improved: previousBest === undefined || best > previousBest };
  updateHeader();
  location.hash = 'summary';
}

function addRow(parent, values) {
  const row = node('tr');
  for (const value of values) row.append(node('td', value));
  parent.append(row);
}

function renderSummary() {
  const { mode, difficulty, results, total, best, improved } = lastSummary;
  const distances = results.flatMap((result) => result.distance === null ? [] : [result.distance]);
  const closest = distances.length ? Math.min(...distances) : null;
  put('summary-mode', `${MODES[mode].label} · ${DIFFICULTIES[difficulty].label}`);
  put('summary-message', improved ? 'Рекорд для этой категории и сложности обновлён.' : 'Все пять раундов завершены.');
  selector('summary-stats').replaceChildren(...[
    ['Очки за игру', `${count(total)} / 25 000`], ['Рекорд', count(best)], ['Самый точный ответ', distanceText(closest)],
  ].map(([label, value]) => {
    const card = node('div', undefined, 'summary-stat');
    card.append(node('span', label), node('strong', value));
    return card;
  }));
  const body = selector('summary-rounds');
  body.replaceChildren();
  results.forEach((result, index) => {
    addRow(body, [String(index + 1), result.place.name, distanceText(result.distance), count(result.points)]);
  });
}

function sourceLink(text, href) {
  const link = node('a', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function emptyState(title, message) {
  const card = node('div', undefined, 'panel empty-state');
  card.append(icon('lock'), node('h2', title), node('p', message));
  const link = node('a', 'Начать игру', 'button primary compact');
  link.href = '#settings';
  card.append(link);
  return card;
}

function renderAtlas() {
  const unlocked = unlockedLocations();
  const places = locations.filter((place) => unlocked.has(place.id));
  const parent = selector('atlas-list');
  parent.replaceChildren();
  put('atlas-count', `Открыто ${places.length} из ${locations.length} мест.`);
  if (!places.length) {
    parent.append(emptyState('Здесь появятся открытые места', 'Завершите раунд, чтобы сохранить фотографию и справку.'));
    return;
  }
  for (const place of places) {
    const card = node('article', undefined, 'panel atlas-card');
    const image = node('img');
    image.src = place.image;
    image.alt = place.name;
    image.loading = 'lazy';
    const detail = node('div', undefined, 'text-panel');
    detail.append(node('h2', place.name), node('p', `${place.city} · ${place.region}`, 'place-region'), node('p', place.description));
    const links = node('div', undefined, 'source-row');
    links.append(sourceLink('Источник справки', place.sourceUrl), sourceLink(photoCredit(place), place.imageSource));
    detail.append(links);
    card.append(image, detail);
    parent.append(card);
  }
}

function renderRecords() {
  const parent = selector('records-content');
  parent.replaceChildren();
  const saved = records().filter(({ mode, difficulty }) => MODES[mode] && DIFFICULTIES[difficulty])
    .sort((first, second) => second.points - first.points);
  if (!saved.length) {
    parent.append(emptyState('Рекордов пока нет', 'Сыграйте пять раундов. Лучший результат сохранится здесь.'));
    return;
  }
  const table = node('table');
  const head = node('thead');
  const row = node('tr');
  for (const title of ['Категория', 'Сложность', 'Очки']) row.append(node('th', title));
  head.append(row);
  const body = node('tbody');
  for (const { mode, difficulty, points } of saved) {
    addRow(body, [MODES[mode].label, DIFFICULTIES[difficulty].label, count(points)]);
  }
  table.append(head, body);
  parent.append(table);
}

const menuButton = document.querySelector('.mobile-menu');
function closeMenu() {
  menuButton.setAttribute('aria-expanded', 'false');
  selector('site-nav').classList.remove('is-open');
}
menuButton.addEventListener('click', () => {
  const open = selector('site-nav').classList.toggle('is-open');
  menuButton.setAttribute('aria-expanded', String(open));
});
document.querySelector('.site-nav').addEventListener('click', closeMenu);
selector('hint').addEventListener('click', () => {
  const hint = game?.takeHint();
  if (hint) selector('hints').append(node('li', hint));
  updateHint();
  refreshTimer();
});
selector('reset-map').addEventListener('click', () => gameMap?.recenter());
selector('expand-map').addEventListener('click', () => {
  const expanded = selector('game').querySelector('.play-grid').classList.toggle('map-expanded');
  selector('expand-map').setAttribute('aria-pressed', String(expanded));
  gameMap?.resize();
});
selector('submit-guess').addEventListener('click', completeRound);
selector('next-round').addEventListener('click', nextRound);
const photoDialog = selector('photo-dialog');
selector('expand-photo').addEventListener('click', () => {
  const enlarged = photoDialog.querySelector('img');
  enlarged.src = game.place.image;
  enlarged.alt = game.phase === 'result' ? game.place.name : 'Фотография загадочной локации';
  photoDialog.showModal();
});
photoDialog.querySelector('button').addEventListener('click', () => photoDialog.close());
photoDialog.addEventListener('click', (event) => { if (event.target === photoDialog) photoDialog.close(); });
document.addEventListener('visibilitychange', refreshTimer);
window.addEventListener('hashchange', route);
window.addEventListener('storage', () => {
  updateHeader();
  if (screen === 'records') renderRecords();
  if (screen === 'atlas') renderAtlas();
});

initTournament();
createHomeModes();
createSettings();
updateHeader();
route();
fetch(new URL('../data/locations.json', import.meta.url)).then((response) => {
  if (!response.ok) throw new Error('Каталог недоступен');
  return response.json();
}).then((catalog) => {
  locations = catalog;
  put('location-count', count(locations.length));
  syncSettings();
  if (screen === 'atlas') renderAtlas();
}).catch(() => {
  catalogError = true;
  syncSettings();
});
