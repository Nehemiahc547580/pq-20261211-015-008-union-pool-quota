import {randomBytes} from 'node:crypto';
import {must, openSlot, openQuotaSlot, group, slot, freeSeats} from '../station/availability.js';
import {findStation, occupations, span} from '../station/timetable.js';
import {findPack, publicMoveAllowed, settle, unclaimed} from '../station/quota.js';

export {arrivalLead} from '../station/timing.js';

export function observed(ticket, now) {
  if (ticket.stage === 'booked' && now > slot(ticket.slot).end) return 'expired';
  return ticket.stage;
}

export function ensureCurrent(ticket, revision) {
  must(Number.isSafeInteger(revision) && revision === ticket.revision, 'old_ticket', '预约卡已经更新，请重新读取',
    409, {revision: ticket.revision});
}

export function tracking(raw) {
  must(typeof raw === 'string' && /^[a-f0-9]{16}$/u.test(raw), 'invalid_code', '请提供 16 位到场代码', 400);
  return raw;
}

function claimCode(input) {
  const raw = input.quota ?? input.quotaCode ?? input.packCode ?? input.groupCode ?? input.code;
  if (raw === undefined || raw === null) return null;
  must(typeof raw === 'string', 'quota_invalid', '团体配额码格式不正确', 422);
  const text = raw.trim();
  return text === '' ? null : text;
}

export function booking(input, all, now, packs = []) {
  const role = group(input.role);
  const code = claimCode(input);
  let found;
  let quota = null;
  if (code) {
    const claim = openQuotaSlot(input.slot, role, all, now, packs, code);
    found = claim.spec;
    quota = claim.pack.id;
  } else {
    found = openSlot(input.slot, role, all, now, packs);
  }
  const key = randomBytes(8).toString('hex');
  return {key, role, slot: found.id, revision: 0, stage: 'booked', number: null, quota,
    events: [{kind: 'book', at: now, slot: found.id}], packEvents: settle('book', null, {slot: found.id, quota}, packs, now)};
}

export function change(ticket, kind, input, all, now, packs = []) {
  ensureCurrent(ticket, input.revision);
  const state = observed(ticket, now);
  must(state === 'booked', state === 'expired' ? 'expired' : 'already_arrived',
    '只能变更尚未到场的有效预约');
  let chosen = ticket.slot;
  let quota = ticket.quota ?? null;
  if (kind === 'move') {
    const next = slot(input.slot);
    must(next.id !== ticket.slot, 'unchanged_slot', '正在使用该时段');
    const existing = ticket.quota ? packs.find(pack => pack.id === ticket.quota) : null;
    if (existing && !existing.released && existing.slots.includes(next.id)) {
      chosen = quotaSlotForMove(ticket, next, all, now, existing);
    } else {
      const code = claimCode(input);
      if (code) {
        const claim = openQuotaSlot(next.id, ticket.role, all, now, packs, code);
        chosen = claim.spec.id;
        quota = claim.pack.id;
      } else {
        must(next.group.includes(ticket.role), 'role', '此服务班次不适用这个岗位');
        must(next.start > now, 'closed', '该班已经开始，无法继续约位');
        must(publicMoveAllowed(ticket, next, all, packs, now), 'full', '这个班次已满，原安排仍有效');
        chosen = next.id;
        quota = null;
      }
    }
  }
  if (kind === 'cancel') quota = null;
  const next = {...ticket, slot: chosen, quota,
    stage: kind === 'cancel' ? 'cancelled' : state, revision: ticket.revision + 1,
    events: [...ticket.events, {kind, at: now, slot: chosen, from: ticket.slot}]};
  return {...next, packEvents: settle(kind, ticket, next, packs, now)};
}

function quotaSlotForMove(ticket, spec, all, now, pack) {
  must(spec.start > now, 'closed', '该班已经开始，无法继续约位');
  must(spec.group.includes(ticket.role), 'role', '此服务班次不适用这个岗位');
  must(!pack.released && pack.slots.includes(spec.id), 'quota_scope', '这个配额包不适用该班次', 409);
  must(freeSeats(spec, all, now) > 0, 'full', '这个班次已满，原安排仍有效');
  return spec.id;
}

export function present(ticket, now) {
  const spec = slot(ticket.slot);
  const place = findStation(spec.station);
  const result = {
    key: ticket.key, place, slot: spec.id, time: span(spec), start: spec.start, end: spec.end,
    role: ticket.role, roleName: occupations[ticket.role], revision: ticket.revision,
    state: observed(ticket, now), number: ticket.number, now,
  };
  result.group = Boolean(ticket.quota);
  return result;
}

export function history(ticket) {
  return ticket.events.map(event => {
    const spec = slot(event.slot);
    const place = findStation(spec.station);
    return {...event, place: place.name, time: span(spec)};
  });
}

export {findPack, unclaimed};
