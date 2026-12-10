import { supabase } from '../../lib/supabase';

export interface Shift {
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

  /** The server replaces closed_at with its own time (0078). */
  static async endShift(shiftId: string, closingCash: number, totalSales: number, closedByName: string) {
    try {
      const { data, error } = await supabase
        .from('shifts')
        .update({
          closed_at: new Date().toISOString(),
          closing_cash: closingCash,
          total_sales: totalSales,
          closed_by_name: closedByName,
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
