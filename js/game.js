import { distanceKm, pointsFor } from './score.js';

export const ROUND_COUNT = 5;
export const DIFFICULTIES = {
  easy: { label: 'Лёгкая', seconds: null, hints: 2, caption: 'Без таймера · 2 подсказки' },
  medium: { label: 'Средняя', seconds: 120, hints: 1, caption: '2 минуты · 1 подсказка' },
  hard: { label: 'Сложная', seconds: 60, hints: 0, caption: '1 минута · без подсказок' },
};

export function eligibleLocations(locations, mode, difficulty) {
  const levels = { easy: ['easy'], medium: ['medium', 'easy'], hard: ['hard', 'medium', 'easy'] };
  const themed = ['siberia', 'archive', 'peoples', 'academy'].includes(mode);
  const matching = locations.filter((place) => {
    if (mode === 'academy') return place.tags.includes('academy');
    if (place.tags.includes('academy')) return false;
    return mode === 'mixed' || place.category === mode || (themed && place.tags.includes(mode));
  });
  const preferred = matching.filter((place) => place.difficulty === difficulty);
  if (!themed || preferred.length >= ROUND_COUNT) return preferred;
  const expanded = matching.filter((place) => levels[difficulty].includes(place.difficulty));
  return expanded.length >= ROUND_COUNT ? expanded : matching;
}

export class Game {
  constructor(locations, mode, difficulty, now = Date.now()) {
    const pool = eligibleLocations(locations, mode, difficulty);
    if (pool.length < ROUND_COUNT) throw new RangeError('Требуется пять мест для партии');
    for (let index = pool.length - 1; index > 0; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      [pool[index], pool[other]] = [pool[other], pool[index]];
    }
    this.locations = pool.slice(0, ROUND_COUNT);
    this.mode = mode;
    this.difficulty = difficulty;
    this.settings = DIFFICULTIES[difficulty];
    this.results = [];
    this.index = 0;
    this.openRound(now);
  }

  get place() { return this.locations[this.index]; }
  get total() { return this.results.reduce((sum, round) => sum + round.points, 0); }

  openRound(now) {
    this.phase = 'guess';
    this.guess = null;
    this.hintsUsed = 0;
    this.deadline = this.settings.seconds === null ? null : now + this.settings.seconds * 1000;
  }

  secondsLeft(now = Date.now()) {
    return this.deadline === null ? null : Math.max(0, Math.ceil((this.deadline - now) / 1000));
  }

  setGuess(point, now = Date.now()) {
    if (this.phase !== 'guess' || this.secondsLeft(now) === 0) return false;
    this.guess = point;
    return true;
  }

  takeHint(now = Date.now()) {
    if (this.phase !== 'guess' || this.secondsLeft(now) === 0 ||
        this.hintsUsed >= Math.min(this.settings.hints, this.place.hints.length)) return null;
    return this.place.hints[this.hintsUsed++];
  }

  submit(now = Date.now()) {
    if (this.phase !== 'guess') return null;
    const timedOut = this.secondsLeft(now) === 0;
    if (!this.guess && !timedOut) return null;
    this.phase = 'result';
    const place = this.place;
    const answer = { lat: place.latitude, lng: place.longitude };
    const distance = this.guess ? distanceKm(this.guess, answer) : null;
    const result = {
      place, answer, distance, guess: this.guess, timedOut,
      points: distance === null ? 0 : pointsFor(distance, this.hintsUsed, this.mode),
      hintsUsed: this.hintsUsed,
    };
    this.results.push(result);
    return result;
  }

  next(now = Date.now()) {
    if (this.phase !== 'result') return false;
    if (this.results.length === ROUND_COUNT) {
      this.phase = 'finished';
      return false;
    }
    this.index++;
    this.openRound(now);
    return true;
  }
}
