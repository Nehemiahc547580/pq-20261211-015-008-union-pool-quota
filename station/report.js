import {slots, span, time} from './timetable.js';
import {must, minute, slot, station} from './availability.js';
import {observed} from '../reservations/ticket.js';
import {freeSeats, heldSeats, occupiedSeats, publicAvailable, quotaClaimed} from './quota.js';

const states = ['booked', 'queued', 'called', 'served', 'cancelled', 'expired'];
const label = {booked: '未签到', queued: '等候', called: '正在受理', served: '已办结',
  cancelled: '已取消', expired: '过期未到'};
const kinds = {book: '预约', move: '改签转入', moveOut: '改签转出',
  arrive: '签到', call: '受理', finish: '办结', cancel: '取消',
  quotaClaim: '团体配额认领', quotaReturn: '团体配额退回', quotaRelease: '团体配额释出',
  quotaCreate: '建立团体配额'};

export function register(location, tickets, now, packs = []) {
  station(location);
  return slots.filter(window => window.station === location).map(window => {
    const tally = Object.fromEntries(states.map(field => [field, 0]));
    for (const ticket of tickets) if (ticket.slot === window.id) tally[observed(ticket, now)]++;
    const claimed = packs.filter(pack => pack.slots.includes(window.id))
      .reduce((sum, pack) => sum + tickets.filter(ticket => ticket.quota === pack.id && ticket.slot === window.id &&
        !['cancelled', 'expired'].includes(observed(ticket, now))).length, 0);
    return {
      id: window.id, label: span(window), start: window.start, end: window.end, capacity: window.limit,
      isOpen: window.start > now, ...tally,
      occupied: occupiedSeats(window, tickets, now),
      quotaClaimed: claimed,
      quotaHeld: heldSeats(window, tickets, packs, now),
      available: publicAvailable(window, tickets, packs, now),
    };
  });
}

function event(ticket, step) {
  const primary = {...step, number: step.number ?? null};
  if (step.kind !== 'move') return [primary];
  return [primary, {...primary, slot: step.from, kind: 'moveOut'}];
}

function quotaEvents(packs, target) {
  const rows = [];
  for (const pack of packs) {
    for (const step of pack.events) {
      if (step.kind === 'create' || step.kind === 'release') {
        if (!pack.slots.includes(target)) continue;
        rows.push({at: step.at, kind: step.kind === 'create' ? 'quotaCreate' : 'quotaRelease',
          number: null, slot: target});
      } else if (step.kind === 'claim' || step.kind === 'return') {
        if (step.slot !== target) continue;
        rows.push({at: step.at, kind: step.kind === 'claim' ? 'quotaClaim' : 'quotaReturn',
          number: null, slot: target});
      }
    }
  }
  return rows;
}

export function brief(place, target, tickets, now, from, through, packs = []) {
  const at = station(place);
  const slotInfo = slot(target);
  must(slotInfo.station === place, 'wrong_station', '查询的时段不在该服务点', 404);
  const lower = from === null ? 0 : minute(from, '开始');
  const upper = through === null ? now : minute(through, '结束');
  must(lower <= upper && upper <= now, 'invalid_scope', '请选择已经经过的有效办理时间范围', 422);
  const actions = tickets.flatMap(ticket => ticket.events.flatMap(step => event(ticket, step)))
    .concat(quotaEvents(packs, slotInfo.id));
  const events = actions.filter(step => step.slot === slotInfo.id && step.at >= lower && step.at <= upper)
    .sort((a, b) => a.at - b.at);
  const tally = Object.fromEntries(Object.keys(kinds).map(kind => [kind, 0]));
  for (const step of events) tally[step.kind]++;
  return {
    at, target, period: span(slotInfo), from: lower, through: upper, total: events.length,
    tally: Object.entries(tally).map(([kind, count]) => ({kind, label: kinds[kind], count})),
    events: events.map(step => ({at: step.at, kind: step.kind, label: kinds[step.kind], number: step.number})),
  };
}

export function shiftSheet(site, data, windows, now) {
  const chosen = windows.find(window => window.id === data.target);
  const entries = states.map(state => label[state] + ' ' + chosen[state]);
  const quota = data.tally.filter(item => item.kind.startsWith('quota'));
  return [
    site.name + ' · 班次小结', '班次 ' + data.period, '生成时间 ' + time(now),
    '办理记录范围 ' + time(data.from) + '–' + time(data.through),
    '物理容量 ' + chosen.capacity + ' · 当前占用 ' + chosen.occupied + ' · 散客可约余位 ' + chosen.available,
    '团体配额已认领 ' + chosen.quotaClaimed + ' · 团体配额锁席 ' + chosen.quotaHeld +
      ' · 团体配额释出 ' + (data.tally.find(item => item.kind === 'quotaRelease')?.count ?? 0),
    '当前人数 ' + entries.join(' · '), '',
    ...data.tally.map(item => item.label + ' ' + item.count), '',
    ...data.events.map(item => time(item.at) + ' · ' + item.label + (item.number ? ' · ' + item.number + ' 号' : '')),
    '',
  ].join('\n');
}
