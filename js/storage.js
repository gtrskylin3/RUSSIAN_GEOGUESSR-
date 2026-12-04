const KEY = 'georussia.v1';

function storedProgress() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
    return {
      records: data.records && typeof data.records === 'object' && !Array.isArray(data.records) ? data.records : {},
      unlocked: Array.isArray(data.unlocked) ? data.unlocked : [],
    };
  } catch {
    return { records: {}, unlocked: [] };
  }
}

let progress = storedProgress();

function update(change) {
  const saved = storedProgress();
  progress = {
    records: { ...saved.records, ...progress.records },
    unlocked: [...new Set([...saved.unlocked, ...progress.unlocked])],
  };
  change(progress);
  try { localStorage.setItem(KEY, JSON.stringify(progress)); } catch {}
}

export function unlockLocation(id) {
  update((state) => {
    if (!state.unlocked.includes(id)) state.unlocked.push(id);
  });
}

export function unlockedLocations() {
  return new Set(progress.unlocked);
}

export function records() {
  return Object.values(progress.records).filter((record) => record && Number.isFinite(record.points));
}

export function saveRecord(mode, difficulty, points) {
  const key = `${mode}:${difficulty}`;
  update((state) => {
    const former = state.records[key];
    if (!former || points > former.points) state.records[key] = { mode, difficulty, points };
  });
  return progress.records[key].points;
}

export function bestRecord() {
  return Math.max(0, ...records().map((record) => record.points));
}

window.addEventListener('storage', (event) => {
  if (event.key === KEY) progress = storedProgress();
});
