const MAP_CENTER = [62, 85];
const MAP_ZOOM = 3;
const marker = (name, label) => L.divIcon({
  className: `game-pin ${name}`,
  html: '<svg width="35" height="43" viewBox="0 0 35 43" aria-hidden="true"><path d="M17.5 2a15 15 0 0 1 15 15c0 11-15 24-15 24s-15-13-15-24a15 15 0 0 1 15-15Z"/><circle cx="17.5" cy="17" r="5"/></svg>',
  iconSize: [35, 43],
  iconAnchor: [17.5, 41],
  tooltipAnchor: [0, -31],
  title: label,
});

function signedLongitude(lng) {
  return (lng + 540) % 360 - 180;
}

function nearestLongitude(lng, reference) {
  return lng + 360 * Math.round((reference - lng) / 360);
}

export class GuessMap {
  constructor(container, onGuess, onStatus) {
    this.onGuess = onGuess;
    this.onStatus = onStatus;
    this.map = L.map(container, {
      center: MAP_CENTER, zoom: MAP_ZOOM, minZoom: 2, maxZoom: 18, zoomSnap: 0.5, zoomDelta: 1,
      wheelPxPerZoomLevel: 25, wheelDebounceTime: 20, keyboardPanDelta: 160,
      maxBounds: [[-83, -185], [83, 370]], maxBoundsViscosity: 0.8,
    });
    this.layer = L.layerGroup().addTo(this.map);
    this.answerLayer = L.layerGroup().addTo(this.map);
    const fallbackPane = this.map.createPane('gameFallback');
    fallbackPane.style.zIndex = '210';
    this.map.attributionControl.setPrefix('<a href="https://leafletjs.com/" target="_blank" rel="noopener">Leaflet</a>');
    this.map.attributionControl.addAttribution('<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a>');
    fetch(new URL('../assets/map/world.geojson', import.meta.url)).then((response) => {
      if (!response.ok) throw new Error('Резервная карта недоступна');
      return response.json();
    }).then((world) => {
      for (const shift of [0, 360]) {
        L.geoJSON(world, {
          coordsToLatLng: ([lng, lat]) => L.latLng(lat, lng + shift),
          interactive: false,
          pane: 'gameFallback',
          style: (feature) => ({
            color: feature.properties?.name === 'Russia' ? '#526c63' : '#58706a',
            weight: 0.75,
            fillColor: feature.properties?.name === 'Russia' ? '#b7c8a9' : '#d1d1b3',
            fillOpacity: 1,
          }),
        }).addTo(this.map);
      }
    }).catch(() => this.onStatus('Резервная карта недоступна.'));
    const tilePane = this.map.createPane('gameTiles');
    tilePane.style.zIndex = '250';
    tilePane.style.pointerEvents = 'none';
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      pane: 'gameTiles',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxZoom: 18, referrerPolicy: 'strict-origin-when-cross-origin',
    }).addTo(this.map);
    this.tileWarning = false;
    tiles.on('tileerror', () => {
      if (this.tileWarning) return;
      this.tileWarning = true;
      this.onStatus('Часть карты недоступна. Можно играть по резервному контуру.');
    });
    this.map.on('click', (event) => this.select(event.latlng));
    container.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target === container) {
        event.preventDefault();
        this.select(this.map.getCenter());
      }
    });
    this.reset();
  }

  select(at) {
    if (!this.active) return;
    const point = { lat: at.lat, lng: signedLongitude(at.lng) };
    if (!this.onGuess(point)) return;
    this.layer.clearLayers();
    this.playerMarker = L.marker(at, {
      icon: marker('guess-pin', 'Ваша метка'), title: 'Ваша метка', draggable: true, keyboard: true,
    }).addTo(this.layer).bindTooltip('Ваша метка');
    this.playerMarker.on('dragend', () => this.select(this.playerMarker.getLatLng()));
  }

  reset() {
    this.active = true;
    this.layer.clearLayers();
    this.answerLayer.clearLayers();
    this.playerMarker = null;
    this.recenter();
  }

  recenter() {
    this.map.invalidateSize();
    this.map.setView(MAP_CENTER, MAP_ZOOM, { animate: false });
  }

  reveal(result) {
    this.active = false;
    this.map.invalidateSize();
    const reference = this.playerMarker?.getLatLng().lng ?? this.map.getCenter().lng;
    const answerAt = [result.answer.lat, nearestLongitude(result.answer.lng, reference)];
    if (this.playerMarker) {
      this.playerMarker.dragging.disable();
      const guessAt = this.playerMarker.getLatLng();
      L.polyline([guessAt, answerAt], {
        color: '#b34029', weight: 3, opacity: 0.92, dashArray: '7 6', interactive: false,
      }).addTo(this.answerLayer);
      this.map.fitBounds([guessAt, answerAt], { padding: [44, 44], maxZoom: 11, animate: false });
    } else {
      this.map.setView(answerAt, 6, { animate: false });
    }
    L.marker(answerAt, { icon: marker('answer-pin', 'Правильное место'), title: result.place.name })
      .addTo(this.answerLayer).bindTooltip('Правильное место');
  }
}
