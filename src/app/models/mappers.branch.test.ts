import { describe, it, expect } from 'vitest';
import { mapBranch } from './mappers';

describe('mapBranch features', () => {
  it('an existing branch row without the kitchen key keeps the kitchen tickets tab on', () => {
    const b = mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { loyalty: false } });
    expect(b.features.kitchen).toBe(true);
    expect(b.features.loyalty).toBe(false);
  });
  it('the super admin can turn it off', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { kitchen: false } }).features.kitchen).toBe(false);
  });
  it('without the dynamicQr key the uploaded payment QR picture is used; the super admin can switch the generated one on', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: {} }).features.dynamicQr).toBe(false);
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { dynamicQr: true } }).features.dynamicQr).toBe(true);
  });
  it('without the pilot key a branch works as released; the super admin can switch it on', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: {} }).features.pilot).toBe(false);
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { pilot: true } }).features.pilot).toBe(true);
  });
  it('an existing branch row without the cardPayments and bankPayments keys keeps Card and Bank on', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { kitchen: false } }).features).toMatchObject({ cardPayments: true, bankPayments: true });
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { cardPayments: false } }).features.cardPayments).toBe(false);
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { bankPayments: false } }).features.bankPayments).toBe(false);
  });
});
