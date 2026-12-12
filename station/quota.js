import {randomBytes} from 'node:crypto';
import {findStation, findSlot} from './timetable.js';
import {must} from './decision.js';
import {quotaLead} from './timing.js';

const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function counted(ticket, now) {
  if (ticket.stage === 'cancelled' || ticket.stage === 'expired') return false;
  if (ticket.stage === 'booked') {
    const spec = findSlot(ticket.slot);
    if (spec && now > spec.end) return false;
  }
  return true;
}

export function occupiedSeats(spec, tickets, now) {
  return tickets.filter(ticket => ticket.slot === spec.id && counted(ticket, now)).length;
}

export function freeSeats(spec, tickets, now) {
  return Math.max(0, spec.limit - occupiedSeats(spec, tickets, now));
}

export function quotaClaimed(pack, tickets, now) {
  return tickets.filter(ticket => ticket.quota === pack.id && pack.slots.includes(ticket.slot) &&
    counted(ticket, now)).length;
}

export function unclaimed(pack, tickets, now) {
  if (pack.released) return 0;
  return Math.max(0, pack.total - quotaClaimed(pack, tickets, now));
}

export function activePacks(packs) {
  return packs.filter(pack => !pack.released);
}

function safeFree(spec, tickets, now) {
  return spec ? freeSeats(spec, tickets, now) : 0;
}

class Flow {
  constructor(size) {
    this.next = Array.from({length: size}, () => []);
    this.to = [];
    this.capacity = [];
  }

  add(from, to, capacity) {
    this.next[from].push(this.to.length);
    this.to.push(to);
    this.capacity.push(capacity);
    this.next[to].push(this.to.length);
    this.to.push(from);
    this.capacity.push(0);
  }

  run(source, sink) {
    let total = 0;
    for (;;) {
      const level = Array(this.next.length).fill(-1);
      level[source] = 0;
      const queue = [source];
      for (let head = 0; head < queue.length; head++) {
        const node = queue[head];
        for (const edge of this.next[node]) {
          if (this.capacity[edge] <= 0 || level[this.to[edge]] !== -1) continue;
          level[this.to[edge]] = level[node] + 1;
          queue.push(this.to[edge]);
        }
      }
      if (level[sink] === -1) return total;
      const cursor = Array(this.next.length).fill(0);
      const send = (node, flow) => {
        if (node === sink) return flow;
        for (; cursor[node] < this.next[node].length; cursor[node]++) {
          const edge = this.next[node][cursor[node]];
          const target = this.to[edge];
          if (this.capacity[edge] <= 0 || level[target] !== level[node] + 1) continue;
          const moved = send(target, Math.min(flow, this.capacity[edge]));
          if (moved > 0) {
            this.capacity[edge] -= moved;
            this.capacity[edge ^ 1] += moved;
            return moved;
          }
        }
        return 0;
      };
      let moved;
      while ((moved = send(source, Number.MAX_SAFE_INTEGER)) > 0) total += moved;
    }
  }
}

function flowFit(offers, roofs) {
  const demand = offers.reduce((sum, offer) => sum + offer.need, 0);
  if (demand === 0) return true;
  const slotIds = [...roofs.keys()];
  if (!slotIds.length) return false;
  const source = 0;
  const offerStart = 1;
  const slotStart = offerStart + offers.length;
  const sink = slotStart + slotIds.length;
  const flow = new Flow(sink + 1);
  const indexes = new Map(slotIds.map((id, index) => [id, index]));
  offers.forEach((offer, index) => {
    flow.add(source, offerStart + index, offer.need);
    for (const id of offer.slots) flow.add(offerStart + index, slotStart + indexes.get(id), offer.need);
  });
  slotIds.forEach((id, index) => flow.add(slotStart + index, sink, roofs.get(id) ?? 0));
  return flow.run(source, sink) === demand;
}

function holdsAt(packs, tickets, now, threshold) {
  const offers = [];
  const roofs = new Map();
  for (const pack of activePacks(packs)) {
    const need = unclaimed(pack, tickets, now);
    if (need <= 0) continue;
    const usable = pack.slots.map(findSlot)
      .filter(spec => spec && spec.start > now && spec.start - quotaLead > threshold);
    if (!usable.length) continue;
    for (const spec of usable) roofs.set(spec.id, safeFree(spec, tickets, now));
    offers.push({need, slots: usable.map(spec => spec.id)});
  }
  return flowFit(offers, roofs);
}

export function feasible(packs, tickets, now) {
  const active = activePacks(packs);
  if (!active.length) return true;
  const thresholds = new Set([now]);
  for (const pack of active) {
    for (const id of pack.slots) {
      const spec = findSlot(id);
      if (!spec) continue;
      const at = spec.start - quotaLead;
      if (at > now) thresholds.add(at);
    }
  }
  for (const threshold of thresholds) if (!holdsAt(active, tickets, now, threshold)) return false;
  return true;
}

function probes(tickets, id, count) {
  const extra = [];
  for (let index = 0; index < count; index++) {
    extra.push({key: 'capacity-probe-' + index, slot: id, stage: 'booked', number: null, quota: null, events: []});
  }
  return [...tickets, ...extra];
}

export function publicMoveAllowed(ticket, spec, tickets, packs, now) {
  const rest = tickets.filter(item => item.key !== ticket.key);
  if (freeSeats(spec, rest, now) <= 0) return false;
  return feasible(packs, probes(rest, spec.id, 1), now);
}

export function capacityLimit(packs, tickets, now, specs) {
  const ids = specs.map(spec => spec.id);
  const probe = total => ({id: 'capacity-probe-pack', code: 'QPROBE000', station: specs[0].station,
    slots: ids, total, createdAt: now, released: false, events: []});
  let low = 0;
  let high = specs.reduce((sum, spec) => sum + freeSeats(spec, tickets, now), 0);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (feasible([...activePacks(packs), probe(middle)], tickets, now)) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function publicAvailable(spec, tickets, packs, now) {
  if (spec.start <= now) return 0;
  const free = freeSeats(spec, tickets, now);
  const active = activePacks(packs);
  if (!active.length) return free;
  const relevant = active.filter(pack => pack.slots.includes(spec.id));
  if (!relevant.length) return free;
  const guarded = active.filter(pack => pack.slots.some(id => id === spec.id ||
    (findSlot(id)?.start ?? 0) > now));
  let allowed = 0;
  for (let count = 1; count <= free; count++) {
    if (!feasible(guarded, probes(tickets, spec.id, count), now)) break;
    allowed = count;
  }
  return Math.max(0, allowed);
}

export function heldSeats(spec, tickets, packs, now) {
  if (spec.start <= now) return 0;
  return Math.max(0, freeSeats(spec, tickets, now) - publicAvailable(spec, tickets, packs, now));
}

export function findPack(packs, value) {
  if (typeof value !== 'string') return null;
  const wanted = value.trim().toLowerCase();
  if (!wanted) return null;
  return packs.find(pack => pack.id === wanted || pack.code.toLowerCase() === wanted) ?? null;
}

export function findCode(packs, value) {
  if (typeof value !== 'string') return null;
  const wanted = value.trim().toLowerCase();
  if (!wanted) return null;
  return packs.find(pack => pack.code.toLowerCase() === wanted) ?? null;
}

function code(packs) {
  for (;;) {
    const bytes = randomBytes(8);
    let text = '';
    for (const byte of bytes) text += codeAlphabet[byte % codeAlphabet.length];
    const candidate = 'Q' + text;
    if (!packs.some(pack => pack.code.toLowerCase() === candidate.toLowerCase())) return candidate;
  }
}

function identifier(packs) {
  for (;;) {
    const candidate = randomBytes(6).toString('hex');
    if (!packs.some(pack => pack.id === candidate)) return candidate;
  }
}

function requestedSlots(input) {
  const value = input.slots ?? input.slot ?? input.windows ?? input.shifts ?? input.shift ??
    input.slotIds ?? input.shiftIds;
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const unique = [...new Set(list.map(item => String(item).trim()).filter(Boolean))];
  must(unique.length > 0, 'missing_slots', '请选择至少一个适用班次', 422);
  return unique;
}

export function createPack(input, packs, tickets, now) {
  const site = findStation(input.station ?? input.site ?? input.siteId ?? input.place);
  must(site, 'missing_station', '没有这样的服务点', 404);
  const ids = requestedSlots(input);
  const specs = ids.map(id => {
    const spec = findSlot(id);
    must(spec, 'missing_slot', '没有此预约时段', 404);
    must(spec.station === site.id, 'wrong_station', '适用班次须属于同一服务点', 422);
    must(spec.start > now, 'closed', '只能选择尚未开班的班次', 409);
    return spec;
  });
  const raw = input.total ?? input.count ?? input.seats ?? input.size ?? input.quota ?? input.headcount;
  must(typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== ''), 'quota_total',
    '总配额人数须为正整数', 422);
  const total = Number(raw);
  must(Number.isSafeInteger(total) && total > 0, 'quota_total', '总配额人数须为正整数', 422);
  must(total <= 500, 'quota_total', '总配额人数超出上限', 422);
  const reserve = capacityLimit(packs, tickets, now, specs);
  must(reserve >= total, 'quota_capacity', '所选班次扣除既有预约与活跃配额后容量不足', 409,
    {slots: ids, total, available: reserve});
  const pack = {id: identifier(packs), code: code(packs), station: site.id, slots: ids, total,
    createdAt: now, released: false, releasedAt: null, releasedRemaining: null, events: []};
  pack.events.push({kind: 'create', at: now, total, slots: ids});
  return pack;
}

export function releasePack(pack, tickets, now) {
  if (pack.released) return {...pack};
  const remaining = unclaimed(pack, tickets, now);
  return {...pack, released: true, releasedAt: now, releasedRemaining: remaining,
    events: [...pack.events, {kind: 'release', at: now, remaining}]};
}

export function settle(kind, previous, next, packs, now) {
  const changes = new Map();
  const oldQuota = previous?.quota ?? null;
  const newQuota = next?.quota ?? null;
  const add = (id, event) => {
    const pack = packs.find(item => item.id === id);
    if (!pack) return;
    const current = changes.get(id) ?? pack;
    changes.set(id, {...current, events: [...current.events, event]});
  };
  if (!previous) {
    if (newQuota) add(newQuota, {kind: 'claim', at: now, slot: next.slot});
  } else if (kind === 'cancel') {
    if (oldQuota) add(oldQuota, {kind: 'return', at: now, slot: previous.slot, to: null,
      released: packs.find(item => item.id === oldQuota)?.released ?? false});
  } else if (kind === 'move') {
    if (oldQuota && oldQuota !== newQuota) {
      add(oldQuota, {kind: 'return', at: now, slot: previous.slot, to: next.slot,
        released: packs.find(item => item.id === oldQuota)?.released ?? false});
    }
    if (newQuota && oldQuota !== newQuota) add(newQuota, {kind: 'claim', at: now, slot: next.slot});
  }
  return [...changes.values()];
}

export function describePack(pack, tickets, now, withCode = false) {
  const claimed = quotaClaimed(pack, tickets, now);
  const free = unclaimed(pack, tickets, now);
  return {
    id: pack.id, station: pack.station, slots: pack.slots, total: pack.total,
    createdAt: pack.createdAt, released: pack.released, releasedAt: pack.releasedAt,
    releasedRemaining: pack.releasedRemaining, claimed, unclaimed: free,
    events: pack.events.map(({kind, at, slot, total, remaining, to, released}) => ({
      kind, at, slot: slot ?? null, total: total ?? null, remaining: remaining ?? null,
      to: to ?? null, released: released ?? null,
    })),
    ...(withCode ? {code: pack.code} : {}),
  };
}
