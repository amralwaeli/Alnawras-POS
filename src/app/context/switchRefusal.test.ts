import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ station: 'unassigned' }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../services/DeviceService', () => ({ DeviceService: { getStationType: () => h.station } }));

import { stationRefusal, switchRefusal } from './AuthContext';
import type { User, UserRole } from '../models/types';

const person = (...allRoles: UserRole[]) => ({ id: 'u', name: 'U', role: allRoles[0], allRoles, branchId: 'b1' }) as User;

describe('switching roles on a device locked to a station', () => {
  it.each(['waiter', 'cashier'] as const)('a %s with Stock switches to Stock and back, and can sign in again', station => {
    h.station = station;
    const u = person(station, 'stock');
    expect(switchRefusal(u, 'stock')).toBeNull();
    const onStock = { ...u, role: 'stock' as UserRole };
    expect(switchRefusal(onStock, station)).toBeNull();
    expect(stationRefusal(onStock)).toBeNull();
  });

  it('other jobs, and signing in with Stock alone, stay refused there', () => {
    h.station = 'waiter';
    expect(switchRefusal(person('waiter', 'cashier', 'stock'), 'cashier')).toMatch(/Waiters only/);
    expect(stationRefusal(person('stock'))).toMatch(/Waiters only/);
    h.station = 'cashier';
    expect(switchRefusal(person('cashier', 'waiter'), 'waiter')).toMatch(/Cashiers only/);
  });
});
