import { describe, it, expect, vi, beforeEach } from 'vitest';

let answer: { data: any; error: any };
const upsert = vi.fn(async (_row: any, _o: any) => ({ error: null }));
vi.mock('../../lib/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => answer }) }), upsert: (r: any, o: any) => upsert(r, o) }) },
}));

import { SettingsController } from './SettingsController';
import { DEFAULT_BRANCH_SETTINGS } from '../models/types';

beforeEach(() => { upsert.mockClear(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('SettingsController opening hours', () => {
  it('loads HH:MM:SS as HH:MM and saves the same hours back with another setting changed', async () => {
    answer = { data: { opens_at: '17:30:00', closes_at: '02:15:00' }, error: null };
    const s = await SettingsController.loadSettings('b1');
    expect(s).toMatchObject({ opensAt: '17:30', closesAt: '02:15' });
    expect(await SettingsController.saveSettings('b1', { ...s, taxRate: 6 })).toEqual({ success: true });
    expect(upsert.mock.calls[0][0]).toMatchObject({ branch_id: 'b1', tax_rate: 6, opens_at: '17:30', closes_at: '02:15' });
  });

  it('a branch with no row gets 10:00 and 00:00', async () => {
    answer = { data: null, error: null };
    expect(await SettingsController.loadSettings('b1')).toMatchObject({ opensAt: '10:00', closesAt: '00:00' });
  });

  it('a failed lookup throws for the settings page (no defaults to save) and gives the running app the defaults', async () => {
    answer = { data: null, error: { message: 'Failed to fetch' } };
    await expect(SettingsController.loadSettings('b1')).rejects.toMatchObject({ message: 'Failed to fetch' });
    expect(await SettingsController.getSettings('b1')).toEqual(DEFAULT_BRANCH_SETTINGS);
  });

  it('settings without hours leave the stored ones alone: the columns are not sent', async () => {
    const { opensAt: _o, closesAt: _c, ...old } = DEFAULT_BRANCH_SETTINGS;
    await SettingsController.saveSettings('b1', old as any);
    const sent = JSON.parse(JSON.stringify(upsert.mock.calls[0][0]));
    expect(sent).not.toHaveProperty('opens_at');
    expect(sent).not.toHaveProperty('closes_at');
  });
});

it('the invoice address keeps its line breaks when loaded and saved; before 0092 it is empty', async () => {
  answer = { data: { invoice_from: 'Receipt St.', invoice_address: 'Cafe (1234)\nStreet 1\nPhone: 1' }, error: null };
  const s = await SettingsController.loadSettings('b1');
  await SettingsController.saveSettings('b1', s);
  expect(upsert.mock.calls[0][0]).toMatchObject({ invoice_from: 'Receipt St.', invoice_address: 'Cafe (1234)\nStreet 1\nPhone: 1' });
  answer = { data: { invoice_from: 'Receipt St.' }, error: null };
  expect((await SettingsController.loadSettings('b1')).invoiceAddress).toBe('');
});

describe('SettingsController workforce settings', () => {
  it('loads them, 0 days off included; a row without the columns yet gives 2 and 7', async () => {
    answer = { data: { days_off_per_month: 0, pay_day: 5 }, error: null };
    expect(await SettingsController.loadSettings('b1')).toMatchObject({ daysOffPerMonth: 0, payDay: 5 });
    answer = { data: { tax_rate: 6 }, error: null };
    expect(await SettingsController.loadSettings('b1')).toMatchObject({ daysOffPerMonth: 2, payDay: 7 });
  });

  it('saving them sends these two columns only', async () => {
    expect(await SettingsController.saveWorkforceSettings('b1', { daysOffPerMonth: 4, payDay: 5 })).toEqual({ success: true });
    expect(upsert).toHaveBeenCalledExactlyOnceWith({ branch_id: 'b1', days_off_per_month: 4, pay_day: 5 }, { onConflict: 'branch_id' });
  });

  it('Business Settings never sends them, so it cannot reset them', async () => {
    await SettingsController.saveSettings('b1', { ...DEFAULT_BRANCH_SETTINGS, daysOffPerMonth: 9, payDay: 9 });
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('days_off_per_month');
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('pay_day');
  });
});
