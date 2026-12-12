import {call} from './api.js';
import {button, el, form, group, h, hour, p, panel} from './parts.js';

function cabin(pack) {
  const title = pack.released ? '已手动释出' : '保护中';
  return panel(h(3, title + ' · 团体配额包', {'data-quota-pack': pack.id}),
    p('剩余未领 ' + pack.unclaimed + ' · 已认领 ' + pack.claimed + ' / 共 ' + pack.total, {class: 'muted'}),
    el('p', {}, '配额码 ', el('code', {'data-quota-code': pack.id}, pack.code)),
    p('适用班次 ' + pack.slots.join('、'), {class: 'muted'}),
    p('建立于 ' + hour(pack.createdAt) + (pack.released
      ? ' · 释出于 ' + hour(pack.releasedAt) + ' · 退回 ' + pack.releasedRemaining + ' 个'
      : ''), {class: 'muted'}));
}

function describe(step) {
  if (step.kind === 'create') return '建立 · 共 ' + step.total + ' 个';
  if (step.kind === 'release') return '手动释出 · 退回 ' + step.remaining + ' 个';
  if (step.kind === 'claim') return '认领 1 个 · ' + step.slot;
  if (step.kind === 'return') return '退回 1 个 · ' + step.slot + (step.released ? ' · 已释出' : '');
  return step.kind;
}

export function quotaDesk(host, place, signal, changed, reloadParent) {
  const view = el('div', {'aria-live': 'polite'});
  const choices = el('div', {class: 'checks'});
  const total = el('input', {type: 'number', name: 'total', min: 1, max: 500, step: 1, required: true, value: '1'});
  const status = el('div', {'aria-live': 'polite'});
  const create = form(async values => {
    const slots = [...choices.querySelectorAll('input:checked')].map(input => input.value);
    status.textContent = '正在建立团体配额包…';
    const created = await changed('quota', {station: place.id, slots, total: Number(values.get('total'))});
    status.textContent = created ? '已建立团体配额包，请把配额码交给企业职工。' : '未能建立配额包，请查看提示。';
    await load();
  }, el('label', {}, '总配额人数', total), choices,
    group(el('button', {type: 'submit', 'data-quota-create': true}, '创建团体配额包')));
  host.replaceChildren(h(2, place.name + ' · 团体配额'), panel(create), status, view);

  async function load() {
    view.textContent = '正在读取配额包…';
    try {
      const data = await call('quotas/' + place.id + '?reveal=1', {signal});
      const options = data.slots.map(item => {
        const checked = el('input', {type: 'checkbox', name: 'slots', value: item.id, 'data-quota-slot': item.id});
        return el('label', {class: 'check'}, checked, item.label + ' · 散客余 ' + item.available);
      });
      choices.replaceChildren(...options, options.length ? '' : p('暂无可选班次。', {class: 'muted'}));
      if (!data.packs.length) {
        view.replaceChildren(p('这个服务点还没有团体配额包。'));
        return;
      }
      view.replaceChildren(el('div', {}, ...data.packs.map(pack => {
        const card = cabin(pack);
        if (!pack.released && pack.unclaimed > 0) {
          card.append(group(button('释出未领额度', () => release(pack), {class: 'alt', 'data-release': pack.id})));
        }
        card.append(...pack.events.map(step => p(hour(step.at) + ' · ' + describe(step), {class: 'muted'})));
        return card;
      })));
    } catch (error) {
      if (!signal.aborted) view.textContent = error.message;
    }
  }

  async function release(pack) {
    status.textContent = '正在释出未领额度…';
    const done = await changed('quota-release', {pack: pack.id});
    status.textContent = done ? '未领额度已退回公共池。' : '未能释出，请查看提示。';
    await load();
    return reloadParent?.();
  }

  load();
  return load;
}
