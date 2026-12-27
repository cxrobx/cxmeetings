from pathlib import Path
import json
import sqlite3
import tempfile
import unittest
import uuid
from archive import exchange, receive


def make(folder, key):
    path = folder / key
    path.mkdir(parents=True)
    with sqlite3.connect(path / 'session.db') as db:
        db.executescript('CREATE TABLE session(id TEXT, endedAt INTEGER); CREATE TABLE transcript(id TEXT, redacted INTEGER); CREATE TABLE action(id TEXT PRIMARY KEY, title TEXT);')
        db.execute('INSERT INTO session VALUES (?,123)', (key,))
        db.execute("INSERT INTO transcript VALUES ('a',0)")
    db.close()
    return path


def edit(path, title):
    with sqlite3.connect(path / 'session.db') as db:
        db.execute("INSERT OR REPLACE INTO action VALUES ('a',?)", (title,))
    db.close()


def read(path):
    with sqlite3.connect(path / 'session.db') as db:
        result = db.execute('SELECT title FROM action').fetchall()
    db.close()
    return result


class SyncTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.base = Path(scratch.name)
        self.mac = self.base / 'sessions'
        self.mac.mkdir()
        self.duo = self.base / 'duo-sessions'
        self.key = str(uuid.uuid4())

    def sync(self):
        return exchange(self.base, lambda packet: receive(self.mac, packet))

    def test_bidirectional(self):
        source = make(self.duo, self.key)
        (source / '.desktop').touch()
        (source / 'prep.json').write_text('{}')
        edit(source,'one')
        def fail(_):
            raise OSError()
        self.assertEqual(exchange(self.base,fail)['queued'],1)
        self.sync()
        remote = self.mac / self.key
        self.assertTrue((remote / 'prep.json').exists())
        self.assertEqual(read(remote),[('one',)])
        self.sync()
        edit(remote,'two')
        self.sync()
        self.assertEqual(read(source),[('two',)])
        edit(source,'three')
        self.sync()
        self.assertEqual(read(remote),[('three',)])
        edit(source,'here')
        edit(remote,'there')
        self.assertEqual(self.sync()['conflicts'],1)
        self.assertEqual(read(source),[('here',)])
        self.assertEqual(read(remote),[('there',)])

    def test_import_avoids_sidecars_and_redactions(self):
        source = make(self.mac,self.key)
        remote = make(self.mac,str(uuid.uuid4()))
        with sqlite3.connect(remote / 'session.db') as db:
            db.execute('UPDATE transcript SET redacted=1')
        db.close()
        before = list(source.iterdir())
        self.sync()
        self.assertEqual(before,list(source.iterdir()))
        self.assertEqual([p.name for p in self.duo.iterdir()],[self.key])
        # A replay's first follow-up creates a table on the other machine.
        with sqlite3.connect(self.duo / self.key / 'session.db') as db:
            db.execute('CREATE TABLE follow_up(id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
            db.execute("INSERT INTO follow_up VALUES (1,'draft')")
        db.close()
        self.assertEqual(self.sync()['conflicts'],0)
        with sqlite3.connect(source / 'session.db') as db:
            self.assertEqual(db.execute('SELECT data FROM follow_up').fetchone(),('draft',))
        db.close()

    def test_legacy_and_live_never_export(self):
        make(self.duo, self.key)
        live = make(self.duo,str(uuid.uuid4()))
        (live / '.desktop').touch()
        with sqlite3.connect(live / 'session.db') as db:
            db.execute('UPDATE session SET endedAt=NULL')
        db.close()
        self.sync()
        self.assertFalse(list(self.mac.iterdir()))
