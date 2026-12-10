import { describe, it, expect } from 'vitest';
import { visibleNavGroups, adminNavGroups } from './adminNav';
import { ROLE_PERMISSIONS } from '../models/types';

const all = () => true;
const shape = (gs: ReturnType<typeof visibleNavGroups>) =>
  Object.fromEntries(gs.map(g => [g.label, g.items.map(i => i.label)]));

describe('sidebar groups', () => {
  it('admin with every module on sees the five groups in order', () => {
    const gs = visibleNavGroups('admin', ROLE_PERMISSIONS.admin, all, true);
    expect(gs.map(g => g.label)).toEqual(['Sell', 'Menu', 'Money', 'People', 'Setup']);
    expect(shape(gs).Money).toContain('Quotes & Invoices');
    expect(shape(gs).Sell).not.toContain('Pickup');   // pickups are managed on Tables
    expect(gs.find(g => g.label === 'People')?.workforce).toBe(true);
  });

  it('no two items share an icon', () => {
    const items = adminNavGroups('manager').flatMap(g => g.items);
    expect(new Set(items.map(i => i.icon)).size).toBe(items.length);
  });

  it('drops modules that are off and groups left empty', () => {
    const gs = visibleNavGroups('admin', ROLE_PERMISSIONS.admin, f => f !== 'loyalty', false);
    expect(gs.map(g => g.label)).not.toContain('People');
    expect(shape(gs).Setup).toEqual(['Business Settings', 'Printers & Devices', 'Manage Tables']);
  });

  it('keeps admin-only items from managers (Loyalty) but not the manager-too ones', () => {
    const s = shape(visibleNavGroups('manager', ROLE_PERMISSIONS.manager, all, false));
    expect(s.People).toBeUndefined();
    expect(s.Menu).toEqual(['Menu']);
    expect(s.Sell).toContain('Take Order');
  });

  it('roles with few pages get one group, so no labels are shown', () => {
    expect(visibleNavGroups('staff', ROLE_PERMISSIONS.staff, all, false).map(g => g.label)).toEqual(['Money']);
    expect(visibleNavGroups('hr', ROLE_PERMISSIONS.hr, all, true).map(g => g.label)).toEqual(['People']);
  });
});
