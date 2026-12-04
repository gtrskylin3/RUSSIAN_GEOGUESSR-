const EARTH_RADIUS_KM = 6371;
export const MAX_POINTS = 5000;

export function distanceKm(first, second) {
  const rad = Math.PI / 180;
  const lat = (second.lat - first.lat) * rad;
  const lng = (second.lng - first.lng) * rad;
  const a = Math.sin(lat / 2) ** 2 + Math.cos(first.lat * rad) *
    Math.cos(second.lat * rad) * Math.sin(lng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function pointsFor(distance, hintsUsed, mode = 'russia') {
  return Math.round(MAX_POINTS * Math.exp(-distance / (mode === 'academy' ? 1 : 500)) * 0.8 ** hintsUsed);
}
