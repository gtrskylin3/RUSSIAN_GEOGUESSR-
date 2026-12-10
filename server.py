"""Local multiplayer server for ГеоРоссия (Python 3.9+)."""
import argparse
from collections import OrderedDict
from contextlib import closing
from copy import deepcopy
from functools import lru_cache
import hashlib
import io
import json
import math
import random
import re
import secrets
import socket
import sqlite3
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import qrcode
from qrcode.image.svg import SvgPathImage

ROOT = Path(__file__).resolve().parent
MODES = {
    'cities': 'Города России',
    'culture': 'Значимые исторические места',
    'siberia': 'Сибирь',
    'academy': 'Академгородок НСК',
}
ROUNDS = 3
SECONDS = 45
MAX_PLAYERS = 100
ROOM_CACHE_SIZE = 128
LOCK = threading.RLock()


def now_ms():
    return int(time.time() * 1000)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def score(guess, place, mode):
    lat, lng = map(math.radians, (guess['lat'], guess['lng']))
    target_lat, target_lng = map(math.radians, (place['latitude'], place['longitude']))
    a = math.sin((target_lat - lat) / 2) ** 2 + math.cos(lat) * math.cos(target_lat) * math.sin((target_lng - lng) / 2) ** 2
    distance = 12742 * math.asin(math.sqrt(min(1, a)))
    scale = 1 if mode == 'academy' else 500
    return {'distance': distance, 'points': math.floor(5000 * math.exp(-distance / scale) + 0.5), 'guess': guess}


@lru_cache(maxsize=256)
def ranked_leaderboard(entries):
    leaderboard = [{'name': name, 'rounds': rounds, 'total': sum(rounds)}
                   for name, rounds in entries]
    leaderboard.sort(key=lambda row: (-row['total'], row['name'].casefold()))
    for i, row in enumerate(leaderboard):
        row['rank'] = leaderboard[i - 1]['rank'] if i and row['total'] == leaderboard[i - 1]['total'] else i + 1
    return leaderboard


class GameError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class Tournament:
    def __init__(self, db_path, catalog):
        self.catalog = catalog
        self.places = {p['id']: p for p in catalog}
        self.db_path = str(db_path)
        self.rooms = OrderedDict()
        with closing(sqlite3.connect(self.db_path)) as conn, conn:
            conn.execute('CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, state TEXT NOT NULL)')

    def cache_room(self, code, room):
        self.rooms[code] = room
        self.rooms.move_to_end(code)
        if len(self.rooms) > ROOM_CACHE_SIZE:
            self.rooms.popitem(last=False)

    def load_room(self, code):
        # Called under LOCK. Cached snapshots are never mutated in place.
        if code in self.rooms:
            self.rooms.move_to_end(code)
            return self.rooms[code]
        with closing(sqlite3.connect(self.db_path)) as conn:
            record = conn.execute('SELECT state FROM rooms WHERE code=?', (code,)).fetchone()
        if not record:
            raise GameError('Комната не найдена.', 404)
        room = json.loads(record[0])
        self.cache_room(code, room)
        return room

    def save_room(self, code, room):
        with closing(sqlite3.connect(self.db_path)) as conn, conn:
            conn.execute('UPDATE rooms SET state=? WHERE code=?', (json.dumps(room), code))
        self.cache_room(code, room)

    def create(self, mode):
        if not isinstance(mode, str) or mode not in MODES:
            raise GameError('Выберите категорию.')
        pool = [p for p in self.catalog if (mode in p['tags'] if mode in ('academy', 'siberia') else p['category'] == mode and 'academy' not in p['tags'])]
        if mode == 'siberia':
            pool = [p for p in pool if 'academy' not in p['tags']]
        if len(pool) < ROUNDS:
            raise GameError('Недостаточно мест в этой категории.')
        token = secrets.token_urlsafe(32)
        with LOCK, closing(sqlite3.connect(self.db_path)) as conn, conn:
            while True:
                code = ''.join(secrets.choice('ABCDEFGHJKLMNPQRSTUVWXYZ23456789') for _ in range(6))
                if not conn.execute('SELECT 1 FROM rooms WHERE code=?', (code,)).fetchone():
                    break
            room = {'mode': mode, 'places': [p['id'] for p in random.sample(pool, ROUNDS)], 'host': token_hash(token),
                    'players': {}, 'phase': 'lobby', 'round': -1, 'deadline': None}
            conn.execute('INSERT INTO rooms VALUES (?, ?)', (code, json.dumps(room)))
        # The first request loads this newly created room into the cache.
        return {'code': code, 'token': token}

    def close_round(self, room):
        if room['phase'] != 'guess':
            return
        key = str(room['round'])
        for player in room['players'].values():
            player['answers'].setdefault(key, {'distance': None, 'points': 0, 'guess': None})
        room['phase'] = 'result'
        room['deadline'] = None

    def advance_clock(self, room):
        if room['phase'] == 'guess' and now_ms() >= room['deadline']:
            self.close_round(room)

    def open_round(self, room):
        room['round'] += 1
        room['deadline'] = now_ms() + SECONDS * 1000
        room['phase'] = 'guess'

    def view(self, code, room, role, player, timestamp):
        index = room['round']
        visible_round = index if room['phase'] in ('result', 'finished') else index - 1
        leaderboard = ranked_leaderboard(tuple(
            (participant['name'], tuple(participant['answers'].get(str(i), {}).get('points', 0)
                                       for i in range(visible_round + 1)))
            for participant in room['players'].values()
        ))
        data = {'code': code, 'mode': room['mode'], 'label': MODES[room['mode']], 'role': role, 'phase': room['phase'],
                'round': index + 1, 'roundCount': ROUNDS, 'seconds': SECONDS, 'deadline': room['deadline'], 'serverTime': timestamp,
                'players': len(room['players']), 'answered': sum(str(index) in p['answers'] for p in room['players'].values()),
                'leaderboard': leaderboard, 'self': player['name'] if player else None}
        if index >= 0:
            place = self.places[room['places'][index]]
            data['photo'] = f'/api/tournament/rooms/{code}/photo/{index + 1}'
            if player:
                data['submitted'] = str(index) in player['answers']
            if room['phase'] in ('result', 'finished'):
                data['place'] = place
                if player:
                    data['result'] = player['answers'].get(str(index))
        return data

    def action(self, code, action, token='', payload=None):
        payload = payload or {}
        with LOCK:
            snapshot = self.load_room(code)
            expired = snapshot['phase'] == 'guess' and now_ms() >= snapshot['deadline']
            room = deepcopy(snapshot) if expired or action != 'state' else snapshot
            if expired:
                self.close_round(room)
                self.save_room(code, room)
                # A later mutation must not change the newly cached snapshot.
                if action != 'state':
                    room = deepcopy(room)
            hashed = token_hash(token)
            player = room['players'].get(hashed)
            role = 'host' if secrets.compare_digest(hashed, room['host']) else 'player' if player else 'guest'
            if action == 'state':
                if role == 'guest':
                    raise GameError('Войдите в комнату по коду и нику.', 401)
            elif action == 'join':
                if role != 'guest':
                    raise GameError('Вы уже в комнате.')
                if room['phase'] != 'lobby':
                    raise GameError('Турнир уже начался.', 409)
                name = payload.get('name')
                if not isinstance(name, str) or not 1 <= len(name.strip()) <= 24 or any(ord(c) < 32 for c in name):
                    raise GameError('Введите ник длиной от 1 до 24 символов.')
                name = name.strip()
                if any(p['name'].casefold() == name.casefold() for p in room['players'].values()):
                    raise GameError('Этот ник уже занят.', 409)
                if len(room['players']) >= MAX_PLAYERS:
                    raise GameError('Комната заполнена.', 409)
                token = secrets.token_urlsafe(32)
                room['players'][token_hash(token)] = {'name': name, 'answers': {}}
                result = {'code': code, 'token': token}
            else:
                if role == 'guest':
                    raise GameError('Войдите в комнату по коду и нику.', 401)
                if action in ('start', 'next') and role != 'host':
                    raise GameError('Управлять раундами может только ведущий.', 403)
                if action == 'start':
                    if room['phase'] != 'lobby' or not room['players']:
                        raise GameError('Дождитесь участников.', 409)
                    self.open_round(room)
                elif action == 'guess':
                    if role != 'player':
                        raise GameError('Ведущий не участвует в рейтинге.', 403)
                    key = str(room['round'])
                    if payload.get('round') != room['round'] + 1 or room['phase'] != 'guess' or key in player['answers']:
                        raise GameError('Этот раунд уже закрыт или ответ принят.', 409)
                    lat, lng = payload.get('lat'), payload.get('lng')
                    if any(type(v) not in (int, float) or not math.isfinite(v) for v in (lat, lng)) or not -90 <= lat <= 90 or not -180 <= lng <= 180:
                        raise GameError('Поставьте корректную метку.')
                    player['answers'][key] = score({'lat': lat, 'lng': lng}, self.places[room['places'][room['round']]], room['mode'])
                    if all(key in p['answers'] for p in room['players'].values()):
                        self.close_round(room)
                elif action == 'next':
                    if room['phase'] != 'result':
                        raise GameError('Дождитесь конца раунда.', 409)
                    if room['round'] + 1 == ROUNDS:
                        room['phase'] = 'finished'
                    else:
                        self.open_round(room)
                elif action != 'state':
                    raise GameError('Неизвестная команда.', 404)
            if action != 'state':
                self.save_room(code, room)
            if action == 'join':
                return result
            timestamp = now_ms()
        # Render from an immutable snapshot outside the lock.
        return self.view(code, room, role, player, timestamp)

    def photo(self, code, index):
        with LOCK:
            room = self.load_room(code)
            if not 0 <= index <= room['round']:
                raise GameError('Фотография пока недоступна.', 404)
            return ROOT / self.places[room['places'][index]]['image']


def lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(('192.0.2.1', 9))
            return sock.getsockname()[0]
    except OSError:
        return '127.0.0.1'


class GameHTTPServer(ThreadingHTTPServer):
    # Simultaneous round starts can burst well beyond the stdlib's default queue.
    request_queue_size = 128


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_bytes(self, content, mime, status=200, cache='no-store'):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(content)

    def send_json(self, value, status=200):
        if 'serverTime' in value:
            # Keep serverTime as the snapshot version; expose timing separately.
            value = {**value, 'serverReceivedTime': self.request_received_ms,
                     'serverSentTime': now_ms()}
        self.send_bytes(json.dumps(value, ensure_ascii=False).encode(), 'application/json; charset=utf-8', status)

    def token(self):
        value = self.headers.get('Authorization', '')
        return value[7:] if value.startswith('Bearer ') and len(value) < 200 else ''

    def api(self, method):
        parsed = urlsplit(self.path)
        path = parsed.path.rstrip('/')
        if method == 'GET' and path == '/api/tournament/config':
            return self.send_json({'publicUrl': self.server.public_url, 'modes': MODES})
        payload = {}
        if method == 'POST':
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 <= size <= 4096:
                raise GameError('Слишком большой запрос.', 413)
            payload = json.loads(self.rfile.read(size)) if size else {}
            if not isinstance(payload, dict):
                raise GameError('Некорректный запрос.')
            if path == '/api/tournament/rooms':
                return self.send_json(self.server.tournament.create(payload.get('mode')), 201)
        match = re.fullmatch(r'/api/tournament/rooms/([A-Z2-9]{6})(?:/(join|start|guess|next|qr|photo/([1-3])))?', path)
        if not match:
            raise GameError('Запрос не найден.', 404)
        code, action, index = match.groups()
        if method == 'GET' and index:
            photo = self.server.tournament.photo(code, int(index) - 1)
            return self.send_bytes(photo.read_bytes(), 'image/webp', cache='private, max-age=3600')
        if method == 'GET' and action == 'qr':
            base = parse_qs(parsed.query).get('base', [self.server.public_url])[0]
            url = urlsplit(base)
            if len(base) > 200 or url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment:
                raise GameError('Введите доступный HTTP(S)-адрес игры.')
            target = base.rstrip('/') + '/#tournament/' + code
            image = qrcode.make(target, image_factory=SvgPathImage, border=4)
            buffer = io.BytesIO()
            image.save(buffer)
            return self.send_bytes(buffer.getvalue(), 'image/svg+xml')
        if method == 'GET' and action is None:
            return self.send_json(self.server.tournament.action(code, 'state', self.token()))
        if method == 'POST' and action in ('join', 'start', 'guess', 'next'):
            return self.send_json(self.server.tournament.action(code, action, self.token(), payload))
        raise GameError('Метод не поддерживается.', 405)

    def handle_api(self, method):
        self.request_received_ms = now_ms()
        try:
            self.api(method)
        except GameError as error:
            self.send_json({'error': str(error)}, error.status)
        except (ValueError, TypeError, OverflowError):
            self.send_json({'error': 'Некорректный запрос.'}, 400)

    def allowed_static(self):
        path = unquote(urlsplit(self.path).path)
        target = (ROOT / path.lstrip('/')).resolve()
        try:
            relative = target.relative_to(ROOT)
        except ValueError:
            return False
        return path == '/' or str(relative) in ('index.html', 'sources.html') or (
            relative.parts and relative.parts[0] in ('assets', 'css', 'js', 'data') and target.is_file() and not any(p.startswith('.') for p in relative.parts))

    def do_GET(self):
        if self.path.startswith('/api/'):
            self.handle_api('GET')
        elif self.allowed_static():
            super().do_GET()
        else:
            self.send_error(404)

    def do_HEAD(self):
        if self.allowed_static():
            super().do_HEAD()
        else:
            self.send_error(404)

    def do_POST(self):
        self.handle_api('POST')


def main():
    parser = argparse.ArgumentParser(description='Сервер ГеоРоссии')
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--public-url', help='Доступный участникам адрес сайта, например http://192.168.1.5:8000')
    parser.add_argument('--db', type=Path, default=ROOT / 'dist' / 'tournaments.sqlite3')
    args = parser.parse_args()
    args.db.parent.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((ROOT / 'data/locations.json').read_text(encoding='utf-8'))
    server = GameHTTPServer((args.bind, args.port), Handler)
    server.tournament = Tournament(args.db, catalog)
    server.public_url = args.public_url or f'http://{lan_ip()}:{server.server_port}'
    print(f'ГеоРоссия: http://127.0.0.1:{server.server_port}\nАдрес для участников: {server.public_url}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
