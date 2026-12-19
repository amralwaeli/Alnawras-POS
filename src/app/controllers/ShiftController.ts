import { supabase } from '../../lib/supabase';
import { fetchAll } from '../../lib/fetchAll';
import { DELIVERY_APPS, type DeliveryAmounts, type DeliveryShift } from '../models/deliverySales';

/** The delivery amounts are absent until migrations 0083 and 0085 are applied. */
export interface Shift extends DeliveryAmounts {
  id: string;
  user_id: string;
  user_name: string;
  branch_id: string;
  opened_at: string;
  closed_at?: string;
  closed_by_name?: string;
  opening_cash: number;
  closing_cash?: number;
  total_sales?: number;
  status: 'open' | 'closed';
}

/** Same wording as the server's refusal (migration 0078), which starts "Can't end the shift:". */
export const openOrdersMessage = (labels: string[]) =>
  `Can't end the shift: ${labels.length === 1 ? '1 order is' : `${labels.length} orders are`} still open — ${labels.join(', ')}. Pay or cancel them first.`;

export class ShiftController {
  /** Open bills staff can reach and still have to settle: the shift can't end while any exist.
   *  Same rule and labels as the server's close check (0078 open_order_labels). */
  static async getOpenOrderLabels(branchId: string): Promise<{ success: boolean; labels?: string[]; error?: string }> {
    const { data, error } = await supabase.rpc('open_order_labels', { p_branch_id: branchId });
    if (error) return { success: false, error: error.message };
    return { success: true, labels: (data ?? []) as string[] };
  }

  /** One shift for the whole restaurant: whoever opened it, everyone signed in continues it. */
  static async getCurrentShift(branchId: string): Promise<{ success: boolean; shift?: Shift; error?: string }> {
    try {
      const { data, error } = await supabase
        .from('shifts')
        .select('*')
        .eq('branch_id', branchId)
        .eq('status', 'open')
        .maybeSingle();
      
      if (error) throw error;
      return { success: true, shift: data };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  static async openShift(params: { userId: string; userName: string; branchId: string; openingCash: number }) {
    try {
      const { data, error } = await supabase
        .from('shifts')
        .insert([{
          user_id: params.userId,
          user_name: params.userName,
          branch_id: params.branchId,
          opening_cash: params.openingCash,
          status: 'open'
        }])
        .select()
        .single();

      // shifts_one_open_per_branch: someone else already opened the shift.
      if (error?.code === '23505') return { success: false, error: 'A shift is already open for the restaurant — refresh the page' };
      if (error) throw error;
      return { success: true, shift: data };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Grab / foodpanda / Shopee amounts of one shift. whileOpen: refused once the shift has ended (the cashier's
   *  screen); Reports also corrects ended shifts. */
  static async saveDelivery(shiftId: string, amounts: DeliveryAmounts, whileOpen = false): Promise<{ success: boolean; shift?: Shift; error?: string; code?: string }> {
    const q = supabase.from('shifts').update(amounts).eq('id', shiftId);
    const { data, error } = await (whileOpen ? q.eq('status', 'open') : q).select().maybeSingle();
    if (error) return { success: false, error: error.message, code: error.code };
    if (!data) return { success: false, error: whileOpen ? 'This shift was already ended on another device' : 'This shift was not found' };
    return { success: true, shift: data };
  }

  /** Shifts OPENED in [from, to) with their delivery amounts; null when the columns don't exist yet (before 0083 / 0085). */
  static async getDeliverySales(branchId: string, from: Date, to: Date): Promise<{ success: boolean; data?: DeliveryShift[] | null; error?: string }> {
    try {
      const data = await fetchAll<DeliveryShift>(() => supabase.from('shifts').select(['id, opened_at, user_name', ...DELIVERY_APPS.map(a => a.key)].join(', '))
        .eq('branch_id', branchId).gte('opened_at', from.toISOString()).lt('opened_at', to.toISOString())
        .order('opened_at').order('id'));
      return { success: true, data };
    } catch (err: any) {
      if (err?.code === '42703') return { success: true, data: null };   // undefined column
      return { success: false, error: err?.message };
    }
  }

  /** The server replaces closed_at with its own time (0078). `delivery`: only amounts typed but not saved yet. */
  static async endShift(shiftId: string, closingCash: number, totalSales: number, closedByName: string, delivery: DeliveryAmounts = {}) {
    try {
      const { data, error } = await supabase
        .from('shifts')
        .update({
          closed_at: new Date().toISOString(),
          closing_cash: closingCash,
          total_sales: totalSales,
          closed_by_name: closedByName,
          ...delivery,
          status: 'closed'
        })
        .eq('id', shiftId)
        .eq('status', 'open')
        .select()
        .maybeSingle();

      // code kept so friendlyError shows the server's own wording (P0001, 0078) as it is.
      if (error) return { success: false, error: error.message, code: error.code };
      if (!data) return { success: false, alreadyEnded: true, error: 'This shift was already ended on another device' };
      return { success: true, shift: data };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
