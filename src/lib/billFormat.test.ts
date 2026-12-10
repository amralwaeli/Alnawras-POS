import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
});

async function load() {
  vi.resetModules();   // the module caches what it read
  return (await import('./billFormat')).loadBillFormatSettings();
}

describe('loadBillFormatSettings', () => {
  beforeEach(() => store.clear());

  it('has no template name or tagline on a new device', async () => {
    const s: any = await load();
    expect(s.branchTagline).toBe('');
    expect(s.restaurantName).toBeUndefined();
    expect(s.logoUrl).toBeUndefined();
  });

  it('keeps a device\'s custom labels but drops the old saved name, logo and template tagline', async () => {
    store.set('billFormatSettings', JSON.stringify({
      restaurantName: 'Your Restaurant', logoUrl: 'x', branchTagline: 'Fresh • Fast • Friendly', thankYouMessage: 'Shukran!',
    }));
    const s: any = await load();
    expect(s.thankYouMessage).toBe('Shukran!');
    expect(s.branchTagline).toBe('');
    expect(s.restaurantName).toBeUndefined();
    expect(s.logoUrl).toBeUndefined();
  });

  it('keeps a tagline the restaurant typed', async () => {
    store.set('billFormatSettings', JSON.stringify({ branchTagline: 'Since 1998' }));
    expect((await load()).branchTagline).toBe('Since 1998');
  });
});
