import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));
import { PickupController } from './PickupController';

describe('PickupController.billChangedTotal', () => {
  it("reads the new total from pay_order's bill_changed answer", () => {
    expect(PickupController.billChangedTotal('bill_changed: The bill changed (now RM 31.80). Check it and try again.')).toBe('RM 31.80');
    expect(PickupController.billChangedTotal('Payment is not confirmed yet.')).toBeNull();
    expect(PickupController.billChangedTotal(undefined)).toBeNull();
  });
});
