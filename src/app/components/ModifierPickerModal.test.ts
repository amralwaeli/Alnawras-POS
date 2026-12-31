import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModifierPickerModal, buildChoices, defaultFollowUps, startingPick } from './ModifierPickerModal';
import { choicesText, rpcChoices } from '../models/modifierLines';
import type { ModifierGroup, ModifierOption } from '../models/types';

const opt = (id: string, groupId: string, name: string, extra: Partial<ModifierOption> = {}): ModifierOption =>
  ({ id, groupId, name, addOnPrice: 0, isDefault: false, displayOrder: 0, ...extra });
const group = (id: string, name: string, options: ModifierOption[], extra: Partial<ModifierGroup> = {}): ModifierGroup =>
  ({ id, name, type: 'single', branchId: 'A', isActive: true, options, createdAt: new Date(), ...extra });

const ice = group('ice', 'Ice', [opt('ice-n', 'ice', 'Normal', { isDefault: true }), opt('ice-x', 'ice', 'Extra', { addOnPrice: 1.5 })], { printDefault: false });
const sugar = group('sugar', 'Sugar', [opt('sug-n', 'sugar', 'Normal', { isDefault: true }), opt('sug-0', 'sugar', 'No')], { printDefault: false });
const mojito = opt('mojito', 'drink', 'Mojito', { followUpGroupIds: ['ice', 'sugar'], followUpGroups: [ice, sugar] });
const drink = group('drink', 'Free drink', [mojito, opt('water', 'drink', 'Water')]);

describe('modifier picker follow-ups', () => {
  it('starts each follow-up group on its default', () => {
    expect(defaultFollowUps(mojito)).toEqual({ ice: 'ice-n', sugar: 'sug-n' });
    expect(defaultFollowUps(opt('water', 'drink', 'Water'))).toEqual({});
  });

  it('puts follow-ups after their drink, the note on the drink, and counts add-ons', () => {
    const { chosen, extra } = buildChoices([drink], { drink: new Set(['mojito']) },
      { mojito: { ice: 'ice-x', sugar: 'sug-n' } }, { mojito: `  ${'x'.repeat(70)} ` });
    expect(chosen).toEqual([
      { groupId: 'drink', groupName: 'Free drink', optionId: 'mojito', optionName: 'Mojito', price: 0, note: 'x'.repeat(60) },
      { groupId: 'ice', groupName: 'Ice', optionId: 'ice-x', optionName: 'Extra', price: 1.5, parentOptionId: 'mojito' },
      { groupId: 'sugar', groupName: 'Sugar', optionId: 'sug-n', optionName: 'Normal', price: 0, parentOptionId: 'mojito', hideOnTicket: true },
    ]);
    expect(extra).toBe(1.5);
    expect(rpcChoices(chosen)).toEqual({
      option_ids: ['mojito'],
      follow_ups: [{ option_id: 'ice-x', parent_id: 'mojito' }, { option_id: 'sug-n', parent_id: 'mojito' }],
      option_notes: { mojito: 'x'.repeat(60) },
    });
    expect(choicesText(chosen)).toBe(`Mojito (Ice: Extra, "${'x'.repeat(60)}")`);
  });

  it('ignores follow-ups of an option that is not chosen, and leaves plain groups as before', () => {
    const { chosen } = buildChoices([drink], { drink: new Set(['water']) }, { mojito: { ice: 'ice-x' } }, { mojito: 'cold' });
    expect(chosen).toEqual([{ groupId: 'drink', groupName: 'Free drink', optionId: 'water', optionName: 'Water', price: 0 }]);
    expect(rpcChoices(chosen)).toEqual({ option_ids: ['water'] });
  });
});

describe('what a pick-one group starts on', () => {
  const start = (...options: Partial<ModifierOption>[]) =>
    startingPick(group('g', 'Type', options.map((o, i) => opt(`o${i}`, 'g', `O${i}`, o))))?.id;

  it('starts empty when the options differ in price and none is the default', () => {
    expect(start({}, { addOnPrice: 9 })).toBeUndefined();
    expect(start({}, {}, { addOnPrice: 3 })).toBeUndefined();
  });

  it('keeps the default, and the first option when all cost the same', () => {
    expect(start({}, { addOnPrice: 9, isDefault: true })).toBe('o1');
    expect(start({}, {})).toBe('o0');
    expect(start({ addOnPrice: 2 }, { addOnPrice: 2 })).toBe('o0');
  });

  it('still starts empty for a drink choice, and copes with a group without options', () => {
    expect(start({ askNote: true }, {})).toBeUndefined();
    expect(start()).toBeUndefined();
  });

  it('a group without options does not block Add; an unanswered one does', () => {
    const blocked = (options: ModifierOption[]) => renderToStaticMarkup(createElement(ModifierPickerModal,
      { productName: 'P', groups: [group('g', 'Type', options)], onConfirm: () => {}, onClose: () => {} })).includes('disabled=""');
    expect(blocked([])).toBe(false);
    expect(blocked([opt('a', 'g', 'A'), opt('b', 'g', 'B', { addOnPrice: 9 })])).toBe(true);
  });
});
