/**
 * ModifierController.ts
 *
 * CRUD for shared Modifier Groups and their options, plus the product links
 * that decide which products offer which groups. See migration 0009_modifiers.
 *
 * A group owns its options (modifier_options) and is linked to many products
 * (product_modifier_groups). Ordering surfaces call `getGroupsForProducts` to
 * find, for a set of products, which option groups to offer the customer.
 */
import { supabase } from '../../lib/supabase';
import type { ModifierGroup } from '../models/types';
import { mapModifierGroup } from '../models/mappers';

export interface ModifierOptionInput {
  name: string;
  addOnPrice: number;
  isDefault: boolean;
  /** Prints at this station instead of with the item (migration 0053); null = with the item. */
  station?: string | null;
  /** After this choice, also ask these groups (migration 0066). */
  followUpGroupIds?: string[];
  /** After this choice, ask for a note (migration 0069). */
  askNote?: boolean;
}

export interface ModifierGroupInput {
  name: string;
  type: 'single' | 'multiple';
  branchId: string;
  /** false = the default choice is not printed on tickets (migration 0066). */
  printDefault?: boolean;
  options: ModifierOptionInput[];
  /** Product ids to link this group to. */
  productIds: string[];
}

const uid = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export class ModifierController {
  /** List all groups for a branch, with their options and linked product ids. */
  static async getGroups(branchId: string): Promise<{ success: boolean; groups?: ModifierGroup[]; error?: string }> {
    try {
      const { data, error } = await supabase
        .from('modifier_groups')
        .select('*, modifier_options(*), product_modifier_groups(product_id)')
        .eq('branch_id', branchId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      const groups = (data ?? []).map((row: any) => {
        const g = mapModifierGroup(row);
        g.linkedProductCount = row.product_modifier_groups?.length ?? 0;
        return g;
      });
      return { success: true, groups };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Create a group, its options, and product links in one go. */
  static async createGroup(input: ModifierGroupInput): Promise<{ success: boolean; group?: ModifierGroup; error?: string }> {
    try {
      const groupId = uid('mg');
      const { error: gErr } = await supabase.from('modifier_groups').insert({
        id: groupId,
        name: input.name.trim(),
        type: input.type,
        branch_id: input.branchId,
        is_active: true,
        print_default: input.printDefault ?? true,
      });
      if (gErr) throw gErr;

      await ModifierController.replaceOptions(groupId, input.options);
      await ModifierController.replaceLinks(groupId, input.productIds);

      return ModifierController.getGroup(groupId);
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Update a group's name/type and fully replace its options + product links. `keepOptionIds`: see replaceOptions. */
  static async updateGroup(groupId: string, input: ModifierGroupInput, keepOptionIds = false): Promise<{ success: boolean; group?: ModifierGroup; error?: string }> {
    try {
      const { error: gErr } = await supabase
        .from('modifier_groups')
        .update({ name: input.name.trim(), type: input.type, print_default: input.printDefault ?? true })
        .eq('id', groupId);
      if (gErr) throw gErr;

      await ModifierController.replaceOptions(groupId, input.options, keepOptionIds);
      await ModifierController.replaceLinks(groupId, input.productIds);

      return ModifierController.getGroup(groupId);
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  static async deleteGroup(groupId: string): Promise<{ success: boolean; error?: string }> {
    try {
      // options + links cascade-delete via FK ON DELETE CASCADE.
      const { error } = await supabase.from('modifier_groups').delete().eq('id', groupId);
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Fetch a single group with options + links. */
  static async getGroup(groupId: string): Promise<{ success: boolean; group?: ModifierGroup; error?: string }> {
    try {
      const { data, error } = await supabase
        .from('modifier_groups')
        .select('*, modifier_options(*), product_modifier_groups(product_id)')
        .eq('id', groupId)
        .single();
      if (error) throw error;
      const g = mapModifierGroup(data);
      g.linkedProductCount = data.product_modifier_groups?.length ?? 0;
      return { success: true, group: g };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * For a set of product ids, return a map of productId → the modifier groups
   * (with options) that apply to it. Used by every ordering surface.
   */
  static async getGroupsForProducts(productIds: string[]): Promise<Record<string, ModifierGroup[]>> {
    const result: Record<string, ModifierGroup[]> = {};
    if (!productIds.length) return result;
    try {
      const { data, error } = await supabase
        .from('product_modifier_groups')
        .select('product_id, display_order, modifier_groups(*, modifier_options(*))')
        .in('product_id', productIds);
      if (error) throw error;
      for (const link of data ?? []) {
        const raw = (link as any).modifier_groups;
        if (!raw || raw.is_active === false) continue;
        const group = mapModifierGroup(raw);
        const pid = (link as any).product_id;
        (result[pid] ||= []).push(group);
      }
      await ModifierController.attachFollowUps(Object.values(result).flat());
    } catch (err) {
      console.warn('[ModifierController] getGroupsForProducts failed', err);
    }
    return result;
  }

  /** Loads the groups each option asks after it (e.g. Ice, Sugar after a free drink) onto option.followUpGroups. */
  private static async attachFollowUps(groups: ModifierGroup[]) {
    const ids = [...new Set(groups.flatMap(g => g.options.flatMap(o => o.followUpGroupIds ?? [])))];
    if (!ids.length) return;
    const { data, error } = await supabase.from('modifier_groups').select('*, modifier_options(*)').in('id', ids);
    if (error) throw error;
    const byId = new Map((data ?? []).filter((r: any) => r.is_active !== false).map((r: any) => [r.id, mapModifierGroup(r)]));
    for (const o of groups.flatMap(g => g.options)) {
      o.followUpGroups = (o.followUpGroupIds ?? []).map(id => byId.get(id)).filter((g): g is ModifierGroup => !!g && g.options.length > 0);
    }
  }

  // ── internals ──────────────────────────────────────────────────────────────
  /**
   * keepIds: an option with the same name as before keeps its id, because tills that already loaded the menu
   * order by it. By name only: a renamed option is a new one, so such a till can never order something else.
   */
  private static async replaceOptions(groupId: string, options: ModifierOptionInput[], keepIds = false) {
    const clean = options.filter(o => o.name.trim());
    const keep = keepIds && clean.length > 0;
    let old: { id: string; name: string }[] = [];
    if (keep) {
      const { data, error } = await supabase.from('modifier_options').select('id, name').eq('group_id', groupId).order('display_order');
      if (error) throw error;
      old = data ?? [];
    } else {
      const { error } = await supabase.from('modifier_options').delete().eq('group_id', groupId);
      if (keepIds && error) throw error;
    }
    if (!clean.length) return;
    /** The id of an old option with this name, given out once. */
    const oldId = (name: string) => {
      const i = old.findIndex(o => o.name.trim() === name);
      return i < 0 ? undefined : old.splice(i, 1)[0].id;
    };
    const rows = clean.map((o, i) => ({
      id: oldId(o.name.trim()) ?? uid('mo'),
      group_id: groupId,
      name: o.name.trim(),
      add_on_price: Number.isFinite(o.addOnPrice) ? o.addOnPrice : 0,
      is_default: !!o.isDefault,
      station: o.station || null,
      follow_up_group_ids: o.followUpGroupIds ?? [],
      ask_note: !!o.askNote,
      display_order: i,
    }));
    const { error } = await (keep ? supabase.from('modifier_options').upsert(rows) : supabase.from('modifier_options').insert(rows));
    if (error) throw error;
    if (keep) {
      const { error: delErr } = await supabase.from('modifier_options').delete()
        .eq('group_id', groupId).not('id', 'in', `(${rows.map(r => `"${r.id}"`).join(',')})`);
      if (delErr) throw delErr;
    }
  }

  private static async replaceLinks(groupId: string, productIds: string[]) {
    await supabase.from('product_modifier_groups').delete().eq('group_id', groupId);
    const unique = Array.from(new Set(productIds));
    if (!unique.length) return;
    const rows = unique.map((pid, i) => ({ product_id: pid, group_id: groupId, display_order: i }));
    const { error } = await supabase.from('product_modifier_groups').insert(rows);
    if (error) throw error;
  }
}
