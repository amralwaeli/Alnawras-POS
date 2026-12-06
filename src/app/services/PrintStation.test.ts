import { describe, it, expect, vi } from 'vitest';
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
import { routeItems, fallbackTargets, offlineBanner } from './PrintStation';
import { PrintService } from './PrintService';

describe('routeItems', () => {
  it('sends a free drink choice to the drinks ticket and the meal to the kitchen', () => {
    const r = routeItems([{
      id: 'i1', product_name: 'Family Lamb Maqluba', quantity: 1, station: 'kitchen', also: [],
      modifiers: [{ optionId: 'lemon', optionName: 'Lemon Juice' }], option_stations: { lemon: 'juice' },
    }]);
    expect(r.get('kitchen')).toEqual([expect.objectContaining({ product_name: 'Family Lamb Maqluba', modifiers: [] })]);
    expect(r.get('juice')).toEqual([expect.objectContaining({ id: 'i1', product_name: 'Lemon Juice', quantity: 1 })]);
    expect(r.get('juice')![0].notes).toBeUndefined();
  });

  it('prints a shawarma plate at shawarma and the kitchen', () => {
    const r = routeItems([{ id: 'i2', product_name: 'Shawarma Plate', quantity: 2, station: 'shawarma', also: ['kitchen'], modifiers: [] }]);
    expect([...r.keys()].sort()).toEqual(['kitchen', 'shawarma']);
  });

  it('groups the same free drink from three meals into one line', () => {
    const meal = (id: string) => ({
      id, product_name: 'Family Meal', quantity: 1, station: 'kitchen',
      modifiers: [{ optionId: 'lemon', optionName: 'Lemon Juice' }], option_stations: { lemon: 'juice' },
    });
    const r = routeItems([meal('a'), meal('b'), meal('c')]);
    expect(r.get('juice')).toEqual([expect.objectContaining({ product_name: 'Lemon Juice', quantity: 3, ids: ['a', 'b', 'c'] })]);
    expect(r.get('kitchen')).toEqual([expect.objectContaining({ quantity: 3, ids: ['a', 'b', 'c'] })]);
  });

  it('does not merge different products, choices or notes', () => {
    const r = routeItems([
      { id: 'a', product_name: 'Tea', quantity: 1, station: 'juice', modifiers: [] },
      { id: 'b', product_name: 'Coffee', quantity: 1, station: 'juice', modifiers: [] },
      { id: 'c', product_name: 'Tea', quantity: 1, station: 'juice', modifiers: [{ optionName: 'Sugar' }] },
      { id: 'd', product_name: 'Tea', quantity: 1, station: 'juice', modifiers: [], notes: 'hot' },
      { id: 'e', product_name: 'Tea', quantity: 2, station: 'juice', modifiers: [], notes: '' },
    ]);
    expect(r.get('juice')!.map(l => [l.product_name, l.quantity, l.ids])).toEqual([
      ['Tea', 3, ['a', 'e']], ['Coffee', 1, ['b']], ['Tea', 1, ['c']], ['Tea', 1, ['d']],
    ]);
  });

  describe('follow-up choices (0066)', () => {
    const drinkMeal = (id: string, ice: string, note?: string) => ({
      id, product_name: 'Set Meal', quantity: 2, station: 'kitchen',
      modifiers: [
        { optionId: 'mojito', optionName: 'Mojito', groupName: 'Free drink', ...(note ? { note } : {}) },
        { optionId: ice, optionName: ice === 'ice-n' ? 'Normal' : 'Less', groupName: 'Ice', parentOptionId: 'mojito', ...(ice === 'ice-n' ? { hideOnTicket: true } : {}) },
        { optionId: 'sug-0', optionName: 'No sugar', groupName: 'Sugar', parentOptionId: 'mojito' },
        { optionId: 'rice', optionName: 'Rice' },
      ],
      option_stations: { mojito: 'juice' },
    });

    it('sends the free drink with its follow-ups and note to drinks; the meal keeps none of them', () => {
      const r = routeItems([drinkMeal('a', 'ice-l', 'no mint')]);
      expect(r.get('juice')).toEqual([expect.objectContaining({
        product_name: 'Mojito', quantity: 2, notes: 'no mint',
        modifiers: [expect.objectContaining({ optionName: 'Ice: Less' }), expect.objectContaining({ optionName: 'No sugar' })],
      })]);
      expect(r.get('juice')![0].modifiers.some((m: any) => m.parentOptionId)).toBe(false);
      expect(r.get('kitchen')![0].modifiers.map((m: any) => m.optionName)).toEqual(['Rice']);
    });

    it('drops hidden defaults and does not merge different ice or notes', () => {
      const r = routeItems([drinkMeal('a', 'ice-n'), drinkMeal('b', 'ice-l'), drinkMeal('c', 'ice-l', 'warm'), drinkMeal('d', 'ice-l')]);
      expect(r.get('juice')!.map(l => [l.modifiers.map((m: any) => m.optionName), l.notes, l.ids])).toEqual([
        [['No sugar'], undefined, ['a']],
        [['Ice: Less', 'No sugar'], undefined, ['b', 'd']],
        [['Ice: Less', 'No sugar'], 'warm', ['c']],
      ]);
      expect(r.get('kitchen')).toHaveLength(1);
    });

    it('keeps follow-ups of a choice made at the item station under the item', () => {
      const r = routeItems([{ ...drinkMeal('a', 'ice-l', 'cold'), option_stations: {} }]);
      expect([...r.keys()]).toEqual(['kitchen']);
      const lines = PrintService.choiceLines(r.get('kitchen')![0].modifiers).map((l: any) => l.text.trim());
      expect(lines).toEqual(['+ Mojito', '+ Ice: Less', '+ No sugar', '*** cold', '+ Rice']);
    });

    it('prints a plain drink with only hidden defaults as one line', () => {
      const r = routeItems([{ id: 't', product_name: 'Lemon Juice', quantity: 1, station: 'juice',
        modifiers: [{ optionId: 'ice-n', optionName: 'Normal', hideOnTicket: true }] }]);
      expect(r.get('juice')![0].modifiers).toEqual([]);
      expect(PrintService.formatKitchenTicket({}, [{ product_name: 'Tea', quantity: 1, modifiers: [{ optionName: 'Normal', hideOnTicket: true }] }], 'juice')
        .some((l: any) => typeof l === 'object' && l.text.includes('Normal'))).toBe(false);
    });

    it('sends an ask-note drink with no follow-ups to drinks with its note (0069)', () => {
      const r = routeItems([{ id: 'n', product_name: 'Set Meal', quantity: 1, station: 'kitchen',
        modifiers: [{ optionId: 'water', optionName: 'Water', groupName: 'Free drink', note: 'no ice' }, { optionId: 'rice', optionName: 'Rice' }],
        option_stations: { water: 'juice' } }]);
      expect(r.get('juice')).toEqual([expect.objectContaining({ product_name: 'Water', quantity: 1, notes: 'no ice', modifiers: [] })]);
      expect(r.get('kitchen')![0].modifiers.map((m: any) => m.optionName)).toEqual(['Rice']);
    });
  });

  it('keeps a plain item at its own station only', () => {
    const r = routeItems([{ id: 'i3', product_name: 'Tea', quantity: 1, station: 'juice', modifiers: [] }]);
    expect([...r.keys()]).toEqual(['juice']);
  });
});

describe('cashier fallback', () => {
  const kitchen = { id: 'k', stations: ['kitchen'] };
  const shawarma = { id: 's', stations: ['shawarma'] };
  const cashier = { id: 'c', stations: ['cashier'] };
  const kitchenCashier = { id: 'kc', stations: ['kitchen', 'cashier'] };

  it('sends a shawarma ticket the shawarma printer missed to the cashier printers', () => {
    expect(fallbackTargets('shawarma', [kitchen, shawarma, cashier, kitchenCashier]).map(p => p.id)).toEqual(['c', 'kc']);
  });

  it('skips a kitchen+cashier printer for a kitchen ticket (it already tried)', () => {
    expect(fallbackTargets('kitchen', [kitchen, cashier, kitchenCashier]).map(p => p.id)).toEqual(['c']);
  });

  it('gives a cashier ticket no fallback', () => {
    expect(fallbackTargets('cashier', [cashier, kitchenCashier])).toEqual([]);
  });

  it('says where to take the ticket', () => {
    expect(offlineBanner('shawarma')).toBe('*** SHAWARMA PRINTER OFFLINE — take to Shawarma ***');
    expect(offlineBanner('juice')).toBe('*** DRINKS PRINTER OFFLINE — take to Drinks ***');
    expect(offlineBanner('grill')).toBe('*** GRILL PRINTER OFFLINE — take to Grill ***');
  });
});

describe('takeaway lines on a dine-in bill (0072)', () => {
  const T = '     *** TAKEAWAY ***';
  const texts = (lines: any[]) => lines.map(l => (typeof l === 'string' ? l : l.text));

  it('does not merge a takeaway line with a dine-in line of the same product; its free drink is takeaway too', () => {
    const r = routeItems([
      { id: 'a', product_name: 'Chicken', quantity: 3, station: 'kitchen', modifiers: [] },
      { id: 'b', product_name: 'Chicken', quantity: 1, station: 'kitchen', modifiers: [], takeaway: true },
      { id: 'c', product_name: 'Chicken', quantity: 2, station: 'kitchen', modifiers: [], takeaway: true },
      { id: 'd', product_name: 'Set', quantity: 1, station: 'kitchen', takeaway: true,
        modifiers: [{ optionId: 'lemon', optionName: 'Lemon Juice' }], option_stations: { lemon: 'juice' } },
    ]);
    expect(r.get('kitchen')!.filter(l => l.product_name === 'Chicken').map(l => [l.quantity, !!l.takeaway, l.ids]))
      .toEqual([[3, false, ['a']], [3, true, ['b', 'c']]]);
    expect(r.get('juice')).toEqual([expect.objectContaining({ product_name: 'Lemon Juice', takeaway: true })]);
  });

  it('prints *** TAKEAWAY *** under a takeaway item on station, fallback-wrapped and cancel tickets', () => {
    const order = { orderType: 'dine-in', tableNumber: 4 };
    const t = PrintService.formatKitchenTicket(order, [
      { product_name: 'Chicken', quantity: 3, modifiers: [] },
      { product_name: 'Chicken', quantity: 1, modifiers: [], notes: 'no salt', takeaway: true },
    ], 'kitchen');
    const s = texts(t);
    expect(s.filter(x => x === T)).toHaveLength(1);
    expect(s.indexOf(T)).toBe(s.indexOf('1 x Chicken') + 2);   // after its note
    expect(t.find((l: any) => l.text === T)).toMatchObject({ style: 'medium' });
    const c = texts(PrintService.formatCancelTicket(order, { product_name: 'Chicken', quantity: 1, takeaway: true }, 'Ali'));
    expect(c).toContain(T);
    expect(texts(PrintService.formatCancelTicket(order, { product_name: 'Chicken', quantity: 1 }, 'Ali'))).not.toContain(T);
  });
});
