import {slots, places, occupations, findStation, findSlot, span} from './timetable.js';
import {freeSeats, occupiedSeats, publicAvailable, unclaimed, findCode} from './quota.js';

export {Decision, must} from './decision.js';
import {Decision, must} from './decision.js';

export function group(value) {
  must(Object.hasOwn(occupations, value), 'unknown_role', '请选择一种岗位时段', 422);
  return value;
}

export function station(value) {
  const result = findStation(value);
  must(result, 'missing_station', '没有这样的服务点', 404);
  return result;
}

export function slot(value) {
  const result = findSlot(value);
  must(result, 'missing_slot', '没有此预约时段', 404);
  return result;
}

export function minute(value, label = '时刻') {
  must(Number.isSafeInteger(value) && value >= 0 && value < 1440, 'invalid_time', label + '无效', 422);
  return value;
}

export function quote(spec, bookings, now, role, packs = []) {
  const available = publicAvailable(spec, bookings, packs, now);
  const reasons = spec.start <= now ? 'closed' : !spec.group.includes(role) ? 'role' :
    available <= 0 ? 'full' : null;
  return {id: spec.id, label: span(spec), starts: spec.start, ends: spec.end,
    canBook: reasons === null, reason: reasons, available};
}

export function openSlot(id, role, bookings, now, packs = []) {
  const spec = slot(id);
  const current = quote(spec, bookings, now, group(role), packs);
  must(current.canBook, current.reason, {
    closed: '该班已经开始，无法继续约位', role: '此服务班次不适用这个岗位',
    full: '这个班次已满，原安排仍有效',
  }[current.reason]);
  return spec;
}

export function claimable(pack, spec, role, bookings, now) {
  if (!pack || pack.released || !pack.slots.includes(spec.id)) return false;
  if (spec.start <= now || !spec.group.includes(role)) return false;
  if (unclaimed(pack, bookings, now) <= 0) return false;
  return freeSeats(spec, bookings, now) > 0;
}

export function quotaSlot(id, role, bookings, now, pack) {
  const spec = slot(id);
  must(spec.start > now, 'closed', '该班已经开始，无法继续约位');
  must(spec.group.includes(role), 'role', '此服务班次不适用这个岗位');
  must(pack && !pack.released, 'quota_invalid', '团体配额码已失效', 409);
  must(pack.slots.includes(spec.id), 'quota_scope', '这个配额包不适用该班次', 409);
  must(unclaimed(pack, bookings, now) > 0, 'quota_empty', '该配额包的额度已经领完', 409);
  must(freeSeats(spec, bookings, now) > 0, 'full', '这个班次已满，原安排仍有效');
  return spec;
}

export function openQuotaSlot(id, role, bookings, now, packs, code) {
  const pack = findCode(packs, code);
  must(pack, 'quota_invalid', '团体配额码无效', 409);
  const spec = slot(id);
  must(pack.station === spec.station, 'wrong_station', '团体配额码不适用该服务点', 409);
  return {spec: quotaSlot(id, role, bookings, now, pack), pack};
}

export function showOptions(id, query, bookings, now, packs = []) {
  const place = station(id);
  const role = group(query.role);
  const start = query.start === null ? 0 : minute(query.start, '最早可到');
  const end = query.end === null ? 1439 : minute(query.end, '最迟离开');
  must(start < end, 'invalid_window', '最早时间须早于最迟时间', 422);
  const results = slots.filter(item => item.station === id && item.start >= start && item.end <= end);
  const requested = query.code ?? query.quota ?? query.group ?? null;
  const pack = requested === null || requested === '' ? null : findCode(packs, requested);
  must(requested === null || requested === '' || pack, 'quota_invalid', '团体配额码无效', 409);
  const membership = query.key && /^[a-f0-9]{16}$/u.test(query.key)
    ? bookings.find(ticket => ticket.key === query.key && ticket.quota) : null;
  const memberPack = membership ? packs.find(item => item.id === membership.quota && !item.released) : null;
  const windows = results.map(spec => {
    const own = claimable(pack, spec, role, bookings, now);
    const inherited = Boolean(memberPack && memberPack.slots.includes(spec.id) &&
      freeSeats(spec, bookings, now) > 0);
    const base = quote(spec, bookings, now, role, packs);
    if (!own && !inherited) return {...base, quota: false};
    if (inherited && spec.start <= now) return {...base, quota: true};
    if (inherited && !spec.group.includes(role)) return {...base, quota: true};
    return {...base, canBook: true, reason: null, quota: true,
      available: own ? Math.min(base.available, freeSeats(spec, bookings, now)) : freeSeats(spec, bookings, now)};
  });
  return {place, role, start, end, now, quota: pack !== null, windows};
}

export function board(now) {
  return {now, roles: Object.entries(occupations).map(([key, name]) => ({key, name})), sites: places.map(place => ({
    id: place.id, name: place.name, type: place.type,
    next: slots.find(spec => spec.station === place.id && spec.start > now)?.start ?? null,
  }))};
}

export {occupiedSeats, freeSeats, publicAvailable};
