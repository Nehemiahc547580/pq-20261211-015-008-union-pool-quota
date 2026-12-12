import {DatabaseSync} from 'node:sqlite';
import {initialTime, slots, span} from '../station/timetable.js';
import {board, minute, must, showOptions, station} from '../station/availability.js';
import {booking, change, history, present, tracking} from '../reservations/ticket.js';
import {enter, queue} from '../reservations/door.js';
import {register, brief} from '../station/report.js';
import {alternatives} from '../station/suggest.js';
import {arrival, printable} from '../reservations/pass.js';
import {createPack, describePack, findPack, publicAvailable, releasePack} from '../station/quota.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

const parse = row => JSON.parse(row.value);

export function visits(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, minute INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS quotas (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, input TEXT NOT NULL, value TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO clock VALUES (1,?)').run(initialTime);
  const moment = db.prepare('SELECT minute FROM clock WHERE id=1');
  const moveClock = db.prepare('UPDATE clock SET minute=? WHERE id=1');
  const now = () => moment.get().minute;
  const all = db.prepare('SELECT value FROM tickets');
  const find = db.prepare('SELECT value FROM tickets WHERE key=?');
  const append = db.prepare('INSERT INTO tickets VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const everyPack = db.prepare('SELECT value FROM quotas');
  const onePack = db.prepare('SELECT value FROM quotas WHERE key=?');
  const savePack = db.prepare('INSERT INTO quotas VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const received = db.prepare('SELECT input,value FROM messages WHERE id=?');
  const save = db.prepare('INSERT INTO messages VALUES (?,?,?)');
  const tickets = () => all.all().map(parse);
  const packs = () => everyPack.all().map(parse);

  function ticket(key) {
    const row = find.get(tracking(key));
    must(row, 'not_found', '查不到这个预约代码', 404);
    return parse(row);
  }

  function submit(command, id, input) {
    must(typeof id === 'string' && /^[a-zA-Z0-9-]{8,90}$/u.test(id), 'request_key',
      '请提供本次办理编号', 400);
    const intent = JSON.stringify(canonical({command, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = received.get(id);
      if (prior) {
        must(prior.input === intent, 'different_request', '该操作号已用于不同的请求');
        db.exec('COMMIT');
        return {...parse(prior), reused: true};
      }
      let page = null;
      let pack = null;
      const active = now();
      if (command === 'advance') {
        const next = minute(input.minute);
        must(next > active, 'clock_reverse', '演示时间只能向后推进');
        moveClock.run(next);
      } else if (['quota', 'quota-create', 'quota_create', 'quota-package', 'quota_package', 'pack'].includes(command)) {
        const record = createPack(input, packs(), tickets(), active);
        savePack.run(record.id, JSON.stringify(record));
        pack = describePack(record, tickets(), active, true);
      } else if (['quota-release', 'quota_release', 'release-quota', 'release_quota', 'quota-close'].includes(command)) {
        const found = findPack(packs(), input.pack ?? input.packId ?? input.id ?? input.quota ?? input.code);
        must(found, 'missing_pack', '查不到这个团体配额包', 404);
        const stored = onePack.get(found.id);
        must(stored, 'missing_pack', '查不到这个团体配额包', 404);
        const released = releasePack(parse(stored), tickets(), active);
        savePack.run(released.id, JSON.stringify(released));
        pack = describePack(released, tickets(), active, true);
      } else {
        const allTickets = tickets();
        const allPacks = packs();
        let record;
        if (command === 'book') record = booking(input, allTickets, active, allPacks);
        else if (command === 'move' || command === 'cancel') {
          record = change(ticket(input.key), command, input, allTickets, active, allPacks);
        } else {
          must(['arrive', 'call', 'finish'].includes(command), 'missing_action', '没有这样的操作', 404);
          record = enter(ticket(input.key), command, input, allTickets, active);
        }
        const {packEvents = [], ...stored} = record;
        for (const updated of packEvents) savePack.run(updated.id, JSON.stringify(updated));
        append.run(stored.key, JSON.stringify(stored));
        page = present(stored, active);
      }
      const result = pack
        ? {operation: command, now: now(), pack}
        : {operation: command, now: now(), ticket: page};
      save.run(id, intent, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    submit,
    board: () => board(now()),
    options: (id, search) => showOptions(id, {...search, key: search.key ?? null}, tickets(), now(), packs()),
    read: key => present(ticket(key), now()),
    history: key => history(ticket(key)),
    door: id => queue(id, tickets(), now()),
    register: id => ({now: now(), slots: register(id, tickets(), now(), packs())}),
    brief: (id, target, from, through) => brief(id, target, tickets(), now(), from, through, packs()),
    alternatives: request => alternatives(tickets(), now(), request, packs()),
    quotas: (id, reveal = false) => {
      const site = station(id);
      const active = packs();
      const all = tickets();
      return {now: now(), site,
        slots: slots.filter(spec => spec.station === id && spec.start > now()).map(spec => ({
          id: spec.id, label: span(spec), start: spec.start, limit: spec.limit,
          available: publicAvailable(spec, all, active, now()),
        })),
        packs: active.filter(pack => pack.station === id).map(pack => describePack(pack, all, now(), reveal))};
    },
    arrival: key => {
      const record = present(ticket(key), now());
      return {ticket: record, arrival: arrival(record, queue(record.place.id, tickets(), record.now))};
    },
    printable: key => {
      const record = ticket(key);
      return printable(present(record, now()), history(record));
    },
    close: () => db.close(),
  };
}
