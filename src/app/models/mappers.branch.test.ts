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
  it('an existing branch row without the dynamicQr key keeps the generated payment QR on', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { kitchen: false } }).features.dynamicQr).toBe(true);
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { dynamicQr: false } }).features.dynamicQr).toBe(false);
  });
  it('an existing branch row without the cardPayments and bankPayments keys keeps Card and Bank on', () => {
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { kitchen: false } }).features).toMatchObject({ cardPayments: true, bankPayments: true });
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { cardPayments: false } }).features.cardPayments).toBe(false);
    expect(mapBranch({ id: 'b', org_id: 'o', name: 'B', enabled_features: { bankPayments: false } }).features.bankPayments).toBe(false);
  });
});
