/**
 * How a line's choices read on tickets, the kitchen screen and receipts (migration 0066):
 * hidden defaults ("Normal ice" of a "don't print the default" group) are left out, and
 * each choice is followed by its follow-ups (the Ice/Sugar of a free drink) and its note.
 * Works on snapshots from old apps too (no parentOptionId/note/hideOnTicket = as before).
 */
export interface ShownChoice { name: string; note?: string; followUps: string[] }

const nameOf = (m: any): string => m.optionName || m.option_name || '';

/** "Less" in group "Ice" reads "Ice: Less"; "Less ice" stays as it is. */
export const followUpName = (m: any): string => {
  const n = nameOf(m), g: string = m.groupName || m.group_name || '';
  return !g || n.toLowerCase().includes(g.toLowerCase()) ? n : `${g}: ${n}`;
};

export function shownChoices(mods: unknown): ShownChoice[] {
  const list: any[] = Array.isArray(mods) ? mods.filter(m => m && !m.hideOnTicket) : [];
  const isTop = (m: any) => !m.parentOptionId || !list.some(p => !p.parentOptionId && p.optionId === m.parentOptionId);
  return list.filter(isTop).map(t => ({
    name: nameOf(t),
    ...(t.note ? { note: String(t.note) } : {}),
    followUps: t.parentOptionId ? [] : list.filter(f => f.parentOptionId && f.parentOptionId === t.optionId).map(followUpName),
  }));
}

/** One line of text: "Mojito (Ice: Less, Sugar: No, "no mint"), Extra cheese". */
export const choicesText = (mods: unknown): string =>
  shownChoices(mods).map(c => {
    const extra = [...c.followUps, ...(c.note ? [`"${c.note}"`] : [])];
    return extra.length ? `${c.name} (${extra.join(', ')})` : c.name;
  }).join(', ');

/** A line's choices as submit_order_items takes them (0066); old lines send option_ids only. */
export function rpcChoices(mods: { optionId: string; parentOptionId?: string; note?: string }[] | undefined) {
  const list = (mods ?? []).filter(m => m.optionId);
  const follow_ups = list.filter(m => m.parentOptionId).map(m => ({ option_id: m.optionId, parent_id: m.parentOptionId }));
  const notes = list.filter(m => !m.parentOptionId && m.note?.trim());
  return {
    option_ids: list.filter(m => !m.parentOptionId).map(m => m.optionId),
    ...(follow_ups.length ? { follow_ups } : {}),
    ...(notes.length ? { option_notes: Object.fromEntries(notes.map(m => [m.optionId, m.note!.trim().slice(0, 60)])) } : {}),
  };
}
