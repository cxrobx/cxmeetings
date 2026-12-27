"""Duo archive exchange. The Mac owns sessions/, the mini owns duo-sessions/.
Never copy a live database, propagate a deletion or replace a changed record.
"""
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
import tempfile

ID = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}')
EDITABLE = ('chat_message', 'task_draft', 'follow_up', 'action')
SIDECARS = ('manifest.json', 'prep.json', 'published.json')
MAX = 32 * 1024 * 1024


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name, path)


@contextlib.contextmanager
def opened(directory, mirror=False, write=False):
    path = directory / 'session.db'
    if directory.is_symlink() or path.is_symlink() or not path.is_file():
        raise ValueError('Invalid session')
    flags = 'mode=rw' if write else 'mode=ro' + ('&immutable=1' if mirror else '')
    with contextlib.closing(sqlite3.connect(path.as_uri() + '?' + flags, uri=True, timeout=.4)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        row = db.execute('SELECT id,endedAt FROM session').fetchall()
        if len(row) != 1 or row[0][0] != directory.name or not row[0][1]:
            raise ValueError('Incomplete session')
        if db.execute('SELECT 1 FROM transcript WHERE redacted != 0 LIMIT 1').fetchone():
            raise ValueError('Do not export redacted sessions')
        yield db


def stamp(db, schema='main'):
    # Compare logical rows, independent of WAL checkpoints and page layout.
    digest = hashlib.sha256()
    for table in ('session', 'transcript', 'coach_suggestion', 'pulse', 'context_summary') + EDITABLE:
        if db.execute(f"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            for row in db.execute(f'SELECT * FROM {schema}.{table} ORDER BY id'):
                digest.update(json.dumps([table, row], separators=(',', ':')).encode())
    return digest.hexdigest()


def snapshot(db, directory, dest):
    with contextlib.closing(sqlite3.connect(str(dest / 'session.db'))) as target:
        db.backup(target)
    for name in SIDECARS:
        path = directory / name
        if not path.is_symlink() and path.is_file() and path.stat().st_size <= 2_000_000:
            (dest / name).write_bytes(path.read_bytes())


def apply(directory, incoming, expected, revision):
    # Only changed tables the app can edit in a replay. Use a transaction
    # against the open DB so an existing dashboard never loses its handle.
    with opened(directory, write=True) as db:
        found = stamp(db)
        if found == revision:
            return True
        if found != expected:
            return False
        db.execute('ATTACH DATABASE ? AS other', (str(incoming / 'session.db'),))
        if stamp(db, 'other') != revision:
            return False
        for table in EDITABLE:
            source = db.execute("SELECT sql FROM other.sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
            if not source:
                continue
            exists = db.execute("SELECT 1 FROM main.sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
            if not exists:
                # The schema is that of the installed CXMeetings DB. Never
                # execute DDL from another machine.
                columns = db.execute(f'PRAGMA other.table_info({table})').fetchall()
                if not all(re.fullmatch('[a-zA-Z_]+', c[1]) and c[2] in ('TEXT','INTEGER','REAL') for c in columns):
                    return False
                fields = ','.join('"' + c[1] + '" ' + c[2] + (' PRIMARY KEY' if c[1]=='id' else '') for c in columns)
                db.execute(f'CREATE TABLE main.{table} ({fields})')
            if db.execute(f'SELECT id FROM main.{table} EXCEPT SELECT id FROM other.{table} LIMIT 1').fetchone():
                return False
            db.execute(f'INSERT OR REPLACE INTO main.{table} SELECT * FROM other.{table}')
        if stamp(db) != revision:
            return False
        db.commit()
        return True


def receive(root, packet):
    key = packet['id']
    if not ID.fullmatch(key) or not root.is_dir():
        return False
    dst = root / key
    with tempfile.TemporaryDirectory(dir=root.parent) as space:
        incoming = Path(space) / key
        incoming.mkdir()
        for name in ('session.db',) + SIDECARS:
            if name in packet:
                data = base64.b64decode(packet[name], validate=True)
                if len(data) > MAX:
                    return False
                (incoming / name).write_bytes(data)
        with opened(incoming) as db:
            if stamp(db) != packet['revision'] or db.execute('PRAGMA quick_check').fetchone() != ('ok',):
                return False
        if not dst.exists():
            if packet['base'] is not None:
                return False
            incoming.rename(dst)
            return True
        return apply(dst, incoming, packet['base'], packet['revision'])


def send_laptop(packet):
    # Only the program is in argv. The meeting travels over stdin to the
    # existing private Mac alias, never via shell expansion or logs.
    command = '/usr/bin/python3 -c ' + shlex.quote(Path(__file__).read_text()) + ' receive'
    result = subprocess.run(['/usr/bin/ssh', '-T', '-oBatchMode=yes', '-oConnectTimeout=4', 'laptop', command],
                            input=json.dumps(packet).encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=30)
    if result.returncode:
        raise OSError('Laptop unavailable')
    return result.stdout.strip() == b'ok'


def exchange(base, send):
    mobile, mirror = base / 'duo-sessions', base / 'sessions'
    mobile.mkdir(mode=0o700, exist_ok=True)
    ledger = base / 'duo-archive.json'
    history = json.loads(ledger.read_text()) if ledger.exists() else {}
    queued = conflicts = 0
    for key in sorted({p.name for root in (mirror, mobile) if root.is_dir() for p in root.iterdir() if ID.fullmatch(p.name)}):
        local, mac = mobile / key, mirror / key
        known = history.get(key, {})
        try:
            if not local.exists():
                if known:
                    continue  # A local deletion is local. Do not resurrect it.
                with opened(mac, mirror=True) as db, tempfile.TemporaryDirectory(dir=base) as space:
                    rev = stamp(db)
                    dst = Path(space) / key
                    dst.mkdir()
                    snapshot(db, mac, dst)
                    dst.rename(local)
                    history[key] = {'base': rev, 'seen': rev}
                continue
            if not known and not (local / '.desktop').is_file():
                continue  # Keep the original transcript-only option private.
            with opened(local) as db:
                here = stamp(db)
                if here != known.get('base') and send:
                    with tempfile.TemporaryDirectory(dir=base) as space:
                        dst = Path(space)
                        snapshot(db, local, dst)
                        packet = {'id': key, 'base': known.get('base'), 'revision': here}
                        for name in ('session.db',) + SIDECARS:
                            if (dst / name).is_file():
                                if (dst / name).stat().st_size > MAX:
                                    raise ValueError('Session too large')
                                packet[name] = base64.b64encode((dst / name).read_bytes()).decode()
                    try:
                        if send(packet):
                            history[key] = {'base': here, 'seen': known.get('seen')}
                        else:
                            conflicts += 1
                    except (OSError, subprocess.TimeoutExpired):
                        queued += 1
                    continue
            if not mac.exists() or here != known.get('base'):
                continue
            with opened(mac, mirror=True) as db:
                there = stamp(db)
                if there == here:
                    history[key] = {'base': here, 'seen': here}
                elif there != known.get('seen'):
                    with tempfile.TemporaryDirectory(dir=base) as space:
                        snapshot(db, mac, Path(space))
                        if apply(local, Path(space), here, there):
                            history[key] = {'base': there, 'seen': there}
                        else:
                            conflicts += 1
        except (ValueError, OSError, sqlite3.Error):
            if known:
                conflicts += 1
    atomic(ledger, json.dumps(history).encode())
    return {'queued': queued, 'conflicts': conflicts}


if __name__ == '__main__':
    os.umask(0o077)
    base = Path.home() / '.meeting-copilot'
    if sys.argv[1] == 'receive':
        print('ok' if receive(base / 'sessions', json.load(sys.stdin)) else 'conflict')
    else:
        print(json.dumps(exchange(base, send_laptop if sys.argv[1] == 'exchange' else None)))
