import { supabase } from '../../lib/supabase';
import { BranchSettings, DEFAULT_BRANCH_SETTINGS } from '../models/types';
import { mapBranchSettings } from '../models/mappers';
import { mergeReceiptFormat } from '../../lib/billFormat';

/**
 * Per-branch business settings (tax + quick-discount presets) that the tenant's
 * own admin controls. Stored in `branch_settings` (migration 0020).
 */
export class SettingsController {
  /** Load a branch's settings for editing (defaults if it has no row yet). Throws when the
   *  lookup fails: defaults shown then would be saved over the real settings. */
  static async loadSettings(branchId: string): Promise<BranchSettings> {
    const { data, error } = await supabase
      .from('branch_settings')
      .select('*')
      .eq('branch_id', branchId)
      .maybeSingle();
    if (error) throw error;
    return mapBranchSettings(data);
  }

  /** Load a branch's settings for running the app. Falls back to safe defaults (tax off, no
   *  presets) if the lookup fails, so the app keeps working. */
  static async getSettings(branchId: string): Promise<BranchSettings> {
    try {
      return await this.loadSettings(branchId);
    } catch (err: any) {
      console.warn('[SettingsController] getSettings error — using defaults', err?.message);
      return { ...DEFAULT_BRANCH_SETTINGS };
    }
  }

  /** Save the Workforce settings: these two columns only. Business Settings saves the rest of the row and never sends them. */
  static async saveWorkforceSettings(branchId: string, s: Pick<BranchSettings, 'daysOffPerMonth' | 'payDay'>): Promise<{ success: boolean; error?: string }> {
    const { error } = await supabase.from('branch_settings').upsert(
      { branch_id: branchId, days_off_per_month: s.daysOffPerMonth, pay_day: s.payDay }, { onConflict: 'branch_id' });
    return error ? { success: false, error: error.message } : { success: true };
  }

  /** Upsert a branch's settings (tenant admin only surface calls this). */
  static async saveSettings(branchId: string, s: BranchSettings): Promise<{ success: boolean; error?: string }> {
    try {
      const { error } = await supabase.from('branch_settings').upsert({
        branch_id: branchId,
        tax_enabled: s.taxEnabled,
        tax_rate: s.taxRate,
        tax_label: s.taxLabel.trim() || 'Tax',
        tax_inclusive: s.taxInclusive,
        discount_presets: s.discountPresets,
        loyalty: s.loyalty,
        receipt_format: mergeReceiptFormat(s.receiptFormat),
        business_name: s.businessName.trim() || null,
        currency: s.currency.trim() || 'RM',
        kitchen_whatsapp: s.kitchenWhatsapp.replace(/\D/g, '') || null,
        pay_to: s.payTo.trim() || null,
        invoice_from: s.invoiceFrom.trim() || null,
        invoice_address: s.invoiceAddress.trim() || null,
        logo_url: s.logoUrl.trim() || null,
        opens_at: s.opensAt,
        closes_at: s.closesAt,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'branch_id' });
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
