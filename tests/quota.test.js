import assert from 'node:assert/strict';
import {test} from 'node:test';
import {local, operations} from './harness.js';

function task(desk) {
  let sequence = 0;
  const send = (operation, data) => desk.submit(operation, 'quota-' + String(++sequence).padStart(8, '0'), data);
  const book = (slot, role = 'parcel', quota) => send('book', {slot, role, ...(quota ? {quota} : {})}).ticket;
  const pack = (slots, total, station = 'grove') => send('quota', {station, slots, total}).pack;
  return {...operations(desk), send, book, pack};
}

test('a created package generates a unique code and hides it from public reads', t => {
  const desk = local(t);
  const task = operations(desk);
  const first = desk.submit('quota', 'create-first-pack', {station: 'grove', slots: ['grove-b', 'grove-c'], total: 2}).pack;
  const second = desk.submit('quota', 'create-second-pack', {station: 'grove', slots: ['grove-c', 'grove-d'], total: 1}).pack;
  assert.match(first.code, /^Q[A-Z2-9]{8}$/u);
  assert.equal(desk.options('grove', {role: 'parcel', start: null, end: null}).quota, false);
  assert.notEqual(first.code, second.code);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first.slots, ['grove-b', 'grove-c']);
  assert.equal(first.unclaimed, 2);
  assert.ok(Object.hasOwn(first, 'code'));
  for (const call of [() => desk.options('grove', {role: 'parcel', start: null, end: null}),
    () => desk.alternatives({role: 'parcel', site: 'grove', start: 420, end: 600}),
    () => desk.register('grove'), () => desk.door('grove'), () => desk.board()]) {
    assert.doesNotMatch(JSON.stringify(call()), new RegExp(first.code, 'u'));
  }
  const publicPacks = desk.quotas('grove');
  assert.ok(publicPacks.packs.every(item => !Object.hasOwn(item, 'code')));
  assert.doesNotMatch(JSON.stringify(publicPacks), new RegExp(first.code, 'u'));
  const staffPacks = desk.quotas('grove', true);
  assert.equal(staffPacks.packs.find(item => item.id === first.id).code, first.code);
});

test('creation validates the station, open shifts, positive totals and residual capacity', t => {
  const desk = local(t);
  const ops = task(desk);
  assert.throws(() => ops.send('quota', {station: 'missing', slots: ['grove-b'], total: 1}), {code: 'missing_station'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: [], total: 1}), {code: 'missing_slots'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-b'], total: 0}), {code: 'quota_total'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-b'], total: 1.5}), {code: 'quota_total'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['hall-a'], total: 1}), {code: 'wrong_station'});
  ops.advance(481);
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-b'], total: 1}), {code: 'closed'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-c'], total: 3}), {code: 'quota_capacity'});
  const booked = ops.book('grove-c', 'parcel');
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-c'], total: 2}), {code: 'quota_capacity'});
  const accepted = ops.send('quota', {station: 'grove', slots: ['grove-c'], total: 1}).pack;
  assert.equal(accepted.unclaimed, 1);
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-c'], total: 1}), {code: 'quota_capacity'});
  assert.equal(desk.read(booked.key).state, 'booked');
});

test('a public booking cannot take a later protected seat that a pack needs for an earlier closing shift', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-c', 'grove-d'], 2);
  const windows = desk.options('grove', {role: 'parcel', start: null, end: null}).windows;
  assert.equal(windows.find(item => item.id === 'grove-d').available, 1);
  assert.equal(windows.find(item => item.id === 'grove-c').canBook, true);
  const publicFirst = ops.book('grove-d');
  assert.equal(publicFirst.slot, 'grove-d');
  assert.throws(() => ops.book('grove-d'), {code: 'full'});
  assert.equal(desk.options('grove', {role: 'parcel', start: 540, end: 570}).windows.length, 1);
  assert.equal(desk.options('grove', {role: 'parcel', start: 540, end: 570}).windows[0].canBook, false);
  assert.equal(ops.book('grove-d', 'parcel', pack.code).slot, 'grove-d');
  ops.advance(495);
  const late = desk.options('grove', {role: 'parcel', start: null, end: null}).windows;
  assert.equal(late.find(item => item.id === 'grove-c').canBook, true);
  assert.equal(ops.book('grove-d', 'parcel', pack.code).slot, 'grove-d');
  assert.equal(desk.quotas('grove', true).packs[0].unclaimed, 0);
});

test('a valid code claims a seat even when the public view is full, but only within the package', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-a'], 1);
  assert.throws(() => ops.book('grove-a', 'rider', 'QBADCODE2'), {code: 'quota_invalid'});
  assert.throws(() => ops.book('grove-a', 'parcel', pack.code), {code: 'role'});
  assert.throws(() => ops.book('grove-b', 'rider', pack.code), {code: 'quota_scope'});
  assert.throws(() => ops.book('hall-a', 'rider', pack.code), {code: 'wrong_station'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-c'], total: 'two'}), {code: 'quota_total'});
  assert.throws(() => ops.send('quota', {station: 'grove', slots: ['grove-c'], total: null}), {code: 'quota_total'});
  ops.book('grove-a', 'rider');
  const window = desk.options('grove', {role: 'rider', start: 450, end: 480}).windows
    .find(item => item.id === 'grove-a');
  assert.equal(window.canBook, false);
  assert.equal(window.reason, 'full');
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-a').available, 0);
  const claimed = ops.book('grove-a', 'rider', pack.code);
  assert.equal(claimed.group, true);
  assert.equal(desk.quotas('grove', true).packs.find(item => item.id === pack.id).unclaimed, 0);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-a').occupied, 2);
  assert.throws(() => ops.book('grove-a', 'rider', pack.code), {code: 'quota_empty'});
  assert.throws(() => ops.book('grove-a', 'rider'), {code: 'full'});
});

test('a group ticket moving inside its package keeps one quota, while leaving returns the seat', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-b', 'grove-c', 'grove-d'], 2);
  const member = ops.book('grove-c', 'parcel', pack.code);
  const now = () => desk.quotas('grove', true).packs.find(item => item.id === pack.id);
  assert.equal(now().unclaimed, 1);
  const kept = ops.send('move', {slot: 'grove-b', key: member.key, revision: 0}).ticket;
  assert.equal(kept.group, true);
  assert.equal(kept.slot, 'grove-b');
  assert.equal(now().unclaimed, 1);
  assert.deepEqual(desk.history(member.key).map(item => item.kind), ['book', 'move']);
  const hallSeat = ops.book('hall-a');
  ops.book('hall-a');
  assert.throws(() => ops.send('move', {slot: 'hall-a', key: kept.key, revision: 1}), {code: 'full'});
  ops.send('cancel', {key: hallSeat.key, revision: 0});
  const moved = ops.send('move', {slot: 'hall-a', key: kept.key, revision: 1}).ticket;
  assert.equal(moved.group, false);
  assert.equal(now().unclaimed, 2);
});

test('cancelling a group ticket returns its quota to the pack and a released pack sends it public', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-b', 'grove-c'], 2);
  const first = ops.book('grove-c', 'parcel', pack.code);
  assert.equal(desk.quotas('grove', true).packs[0].unclaimed, 1);
  ops.send('cancel', {key: first.key, revision: 0});
  assert.equal(desk.quotas('grove', true).packs[0].unclaimed, 2);
  const second = ops.book('grove-c', 'parcel', pack.code);
  const again = ops.book('grove-b', 'parcel', pack.code);
  const released = ops.send('quota-release', {pack: pack.id}).pack;
  assert.equal(released.released, true);
  assert.equal(released.unclaimed, 0);
  assert.equal(released.releasedRemaining, 0);
  ops.send('cancel', {key: second.key, revision: 0});
  const after = desk.quotas('grove', true).packs[0];
  assert.equal(after.unclaimed, 0);
  assert.equal(after.releasedRemaining, 0);
  assert.match(JSON.stringify(desk.brief('grove', 'grove-c', 420, 420)), /quotaReturn/u);
  assert.equal(desk.read(again.key).state, 'booked');
});

test('existing group cards survive release and still check in, queue and finish', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-b', 'grove-c'], 2);
  const waiting = ops.book('grove-c', 'parcel', pack.code);
  const spare = ops.book('grove-c', 'driver', pack.code);
  const released = ops.send('quota-release', {pack: pack.id}).pack;
  assert.equal(released.unclaimed, 0);
  assert.equal(released.releasedRemaining, 0);
  ops.advance(505);
  const arrived = ops.stage('arrive', waiting);
  assert.equal(arrived.number, 1);
  const called = ops.stage('call', arrived);
  const served = ops.stage('finish', called);
  assert.equal(served.state, 'served');
  assert.equal(desk.read(spare.key).state, 'booked');
  assert.throws(() => ops.send('quota-release', {pack: 'missing-pack'}), {code: 'missing_pack'});
  assert.equal(ops.send('quota-release', {pack: pack.id}).pack.released, true);
});

test('overlapping packages on one station each keep their own feasibility', t => {
  const desk = local(t);
  const ops = task(desk);
  const early = ops.pack(['grove-b', 'grove-c'], 1);
  const late = ops.pack(['grove-c', 'grove-d'], 1);
  assert.deepEqual(desk.quotas('grove', true).packs.map(item => [item.slots, item.unclaimed]),
    [[['grove-b', 'grove-c'], 1], [['grove-c', 'grove-d'], 1]]);
  const first = ops.book('grove-c', 'parcel', early.code);
  const second = ops.book('grove-d', 'parcel', late.code);
  assert.equal(first.group, true);
  assert.equal(second.group, true);
  assert.throws(() => ops.book('grove-c', 'parcel', early.code), {code: 'quota_empty'});
  assert.throws(() => ops.book('grove-c', 'parcel', late.code), {code: 'quota_empty'});
  const register = desk.register('grove').slots;
  assert.equal(register.find(item => item.id === 'grove-c').quotaClaimed, 1);
  assert.equal(register.find(item => item.id === 'grove-d').quotaClaimed, 1);
  assert.ok(register.every(item => item.available >= 0));
});

test('a package stops protecting seats once a shift enters the final quarter hour', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-b', 'grove-d'], 2);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-d').available, 1);
  ops.advance(465);
  const near = desk.register('grove').slots.find(item => item.id === 'grove-b');
  assert.equal(near.available, 1);
  assert.equal(near.quotaHeld, 0);
  const inside = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(inside.available, 1);
  const claimed = ops.book('grove-b', 'parcel', pack.code);
  assert.equal(claimed.slot, 'grove-b');
  const later = ops.book('grove-d', 'parcel', pack.code);
  assert.equal(later.slot, 'grove-d');
  assert.throws(() => ops.book('grove-d', 'parcel', pack.code), {code: 'quota_empty'});
  ops.advance(495);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-b').isOpen, false);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-d').available, 2);
});

test('release makes unclaimed seats public immediately and reports never expose codes', t => {
  const desk = local(t);
  const ops = task(desk);
  const pack = ops.pack(['grove-c', 'grove-d'], 2);
  const cell = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(cell.available, 1);
  assert.equal(cell.quotaHeld, 2);
  const before = desk.options('grove', {role: 'rider', start: null, end: null}).windows;
  assert.equal(before.find(item => item.id === 'grove-d').available, 1);
  const released = ops.send('quota-release', {pack: pack.id}).pack;
  assert.equal(released.releasedRemaining, 2);
  const after = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(after.available, 3);
  assert.equal(after.quotaHeld, 0);
  assert.equal(ops.book('grove-d').slot, 'grove-d');
  const brief = desk.brief('grove', 'grove-d', 420, 420);
  assert.ok(brief.events.some(item => item.kind === 'quotaRelease'));
  assert.ok(brief.events.some(item => item.kind === 'quotaCreate'));
  const text = JSON.stringify(brief);
  assert.doesNotMatch(text, new RegExp(pack.code, 'u'));
  assert.doesNotMatch(JSON.stringify(desk.register('grove')), new RegExp(pack.code, 'u'));
  assert.doesNotMatch(desk.printable(ops.book('grove-d').key), new RegExp(pack.code, 'u'));
});
