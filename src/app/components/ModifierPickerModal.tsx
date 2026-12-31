import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { fmt } from '../../lib/currency';
import type { ModifierGroup, ModifierOption, SelectedModifier } from '../models/types';

/** Per chosen option with follow-ups: the option id picked in each follow-up group. */
export type FollowUps = Record<string, Record<string, string>>;

const followGroups = (o: ModifierOption) => o.followUpGroups ?? [];
/** Choosing this opens a second step: follow-up groups and/or a note (migrations 0066, 0069). */
const asksMore = (o: ModifierOption) => followGroups(o).length > 0 || !!o.askNote;
const entry = (g: ModifierGroup, o: ModifierOption): SelectedModifier => ({
  groupId: g.id, groupName: g.name, optionId: o.id, optionName: o.name, price: o.addOnPrice,
  // "Don't print the default choice" groups (migration 0066): Normal ice stays off tickets.
  ...(g.printDefault === false && o.isDefault ? { hideOnTicket: true } : {}),
});

/** What a pick-one group starts on: its default, else its first option. Empty when options differ in price or ask more, so nobody is charged for a choice they did not make. */
export const startingPick = (g: ModifierGroup): ModifierOption | undefined =>
  g.options.find(o => o.isDefault) ?? (g.options.some(o => asksMore(o) || o.addOnPrice !== g.options[0].addOnPrice) ? undefined : g.options[0]);

/** Each follow-up group starts on its default (else its first) option. */
export const defaultFollowUps = (o: ModifierOption): Record<string, string> =>
  Object.fromEntries(followGroups(o).flatMap(g => {
    const pick = g.options.find(x => x.isDefault) ?? g.options[0];
    return pick ? [[g.id, pick.id]] : [];
  }));

/** The line's choices (each chosen option followed by its follow-ups) and their add-on total. */
export function buildChoices(groups: ModifierGroup[], selected: Record<string, Set<string>>, follow: FollowUps, notes: Record<string, string>) {
  const chosen: SelectedModifier[] = [];
  for (const g of groups) for (const o of g.options) {
    if (!selected[g.id]?.has(o.id)) continue;
    const note = notes[o.id]?.trim().slice(0, 60);
    chosen.push({ ...entry(g, o), ...(note ? { note } : {}) });
    for (const fg of followGroups(o)) {
      const fo = fg.options.find(x => x.id === follow[o.id]?.[fg.id]);
      if (fo) chosen.push({ ...entry(fg, fo), parentOptionId: o.id });
    }
  }
  return { chosen, extra: chosen.reduce((s, m) => s + m.price, 0) };
}

/**
 * Self-contained modal (plain overlay, no app providers) so it can be used
 * from both customer-facing ordering pages and the staff POS. Presents the
 * modifier groups linked to a product and returns the chosen options plus the
 * total add-on price. Single-choice groups are required (radio); multiple are
 * optional (checkbox). Defaults are pre-selected. An option with follow-up
 * groups or ask-note (a set meal's free drink) opens a second step for it.
 */
export function ModifierPickerModal({
  productName,
  groups,
  onConfirm,
  onClose,
}: {
  productName: string;
  groups: ModifierGroup[];
  onConfirm: (selected: SelectedModifier[], extraPrice: number) => void;
  onClose: () => void;
}) {
  // selected option ids, keyed by group id
  const [selected, setSelected] = useState<Record<string, Set<string>>>(() => {
    const init: Record<string, Set<string>> = {};
    for (const g of groups) {
      const set = new Set<string>();
      const defaults = g.options.filter(o => o.isDefault);
      if (g.type === 'single') {
        // A drink choice (options with follow-ups or a note) starts empty: tapping a drink opens its second step.
        const pick = startingPick(g);
        if (pick) set.add(pick.id);
      } else {
        for (const o of defaults) set.add(o.id);
      }
      init[g.id] = set;
    }
    return init;
  });
  // Follow-ups and a note per chosen option; pre-selected options start on the follow-ups' defaults.
  const [follow, setFollow] = useState<FollowUps>(() => Object.fromEntries(groups.flatMap(g =>
    g.options.filter(o => followGroups(o).length && selected[g.id]?.has(o.id)).map(o => [o.id, defaultFollowUps(o)]))));
  const [notes, setNotes] = useState<Record<string, string>>({});
  // The option whose second step is open.
  const [asking, setAsking] = useState<ModifierOption | null>(null);

  const ask = (o: ModifierOption) => {
    if (!asksMore(o)) return;
    setFollow(prev => ({ ...prev, [o.id]: prev[o.id] ?? defaultFollowUps(o) }));
    setAsking(o);
  };
  // A drink changed or deselected loses its follow-ups and note.
  const drop = (ids: string[]) => {
    setFollow(prev => { const n = { ...prev }; ids.forEach(id => delete n[id]); return n; });
    setNotes(prev => { const n = { ...prev }; ids.forEach(id => delete n[id]); return n; });
  };

  const pickSingle = (g: ModifierGroup, o: ModifierOption) => {
    drop([...(selected[g.id] ?? [])].filter(id => id !== o.id));
    setSelected(prev => ({ ...prev, [g.id]: new Set([o.id]) }));
    ask(o);
  };

  const toggleMulti = (g: ModifierGroup, o: ModifierOption) => {
    const on = !selected[g.id]?.has(o.id);
    setSelected(prev => {
      const next = new Set(prev[g.id] ?? []);
      on ? next.add(o.id) : next.delete(o.id);
      return { ...prev, [g.id]: next };
    });
    if (on) ask(o); else drop([o.id]);
  };

  const { chosen, extra } = useMemo(() => buildChoices(groups, selected, follow, notes), [groups, selected, follow, notes]);

  // single-choice groups must have a selection
  const missing = groups.filter(g => g.type === 'single' && g.options.length > 0 && !(selected[g.id]?.size));
  const canConfirm = missing.length === 0;

  const summary = (o: ModifierOption) => [
    ...chosen.filter(m => m.parentOptionId === o.id).map(m => m.optionName),
    ...(notes[o.id]?.trim() ? [`"${notes[o.id].trim()}"`] : []),
  ].join(' · ');

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl shadow-2xl max-h-[90dvh] flex flex-col"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-b shrink-0">
          <h3 dir="auto" className="font-black text-lg text-gray-900 truncate min-w-0">{asking ? asking.name : productName}</h3>
          <button onClick={onClose} aria-label="Close" className="size-11 shrink-0 flex items-center justify-center rounded-full hover:bg-gray-100"><X className="size-5 text-gray-500" /></button>
        </div>

        {asking ? (
          <>
            <div className="overflow-y-auto overscroll-contain px-5 py-4 space-y-5 flex-1 min-h-0">
              {followGroups(asking).map(g => (
                <div key={g.id} role="radiogroup" aria-label={g.name}>
                  <span dir="auto" className="block font-bold text-gray-800 mb-2 break-words">{g.name}</span>
                  <div className="flex flex-wrap gap-2">
                    {g.options.map(o => {
                      const isOn = follow[asking.id]?.[g.id] === o.id;
                      return (
                        <button key={o.id} type="button" role="radio" aria-checked={isOn}
                          onClick={() => setFollow(prev => ({ ...prev, [asking.id]: { ...prev[asking.id], [g.id]: o.id } }))}
                          className={`min-h-11 px-4 rounded-xl border text-sm font-semibold ${isOn ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-gray-200 text-gray-700'}`}>
                          <span dir="auto">{o.name}</span>
                          {o.addOnPrice > 0 && <span className="ml-1 text-xs text-gray-500 whitespace-nowrap">+{fmt(o.addOnPrice)}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <label className="block">
                <span className="block font-bold text-gray-800 mb-2">Note for the drink <span className="text-xs font-semibold text-gray-500">(optional)</span></span>
                <input dir="auto" value={notes[asking.id] ?? ''} maxLength={60}
                  onChange={e => setNotes(prev => ({ ...prev, [asking.id]: e.target.value }))}
                  className="w-full min-h-11 rounded-xl border border-input px-3 text-sm" />
              </label>
            </div>
            <div className="px-5 pt-4 pb-safe border-t shrink-0">
              <button onClick={() => setAsking(null)}
                className="w-full bg-orange-700 hover:bg-orange-800 text-white font-bold rounded-xl min-h-12 py-3">Done</button>
            </div>
          </>
        ) : (
          <>
            <div className="overflow-y-auto overscroll-contain px-5 py-4 space-y-5 flex-1 min-h-0">
              {groups.map(g => (
                <div key={g.id}>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span dir="auto" className="font-bold text-gray-800 min-w-0 break-words">{g.name}</span>
                    <span className="text-xs font-semibold text-gray-500 whitespace-nowrap shrink-0">
                      {g.type === 'single' ? 'Pick one' : 'Pick any'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {g.options.map(o => {
                      const isOn = !!selected[g.id]?.has(o.id);
                      return (
                        <div key={o.id}>
                          <label
                            className={`flex items-center gap-3 min-h-11 rounded-xl border px-3 py-2.5 cursor-pointer ${isOn ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>
                            <input
                              type={g.type === 'single' ? 'radio' : 'checkbox'}
                              name={`grp-${g.id}`}
                              checked={isOn}
                              onChange={() => g.type === 'single' ? pickSingle(g, o) : toggleMulti(g, o)}
                              className="size-4 shrink-0 accent-orange-500"
                            />
                            <span dir="auto" className="flex-1 min-w-0 break-words text-sm text-gray-800">{o.name}</span>
                            {o.addOnPrice > 0 && (
                              <span className="text-sm font-semibold text-gray-600 whitespace-nowrap shrink-0">+{fmt(o.addOnPrice)}</span>
                            )}
                          </label>
                          {isOn && asksMore(o) && (
                            <button type="button" onClick={() => ask(o)}
                              className="w-full text-left min-h-11 px-3 text-xs font-semibold text-orange-600">
                              {summary(o) && <><span dir="auto">{summary(o)}</span> · </>}Change
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="px-5 pt-4 pb-safe border-t shrink-0">
              {!canConfirm && (
                <p dir="auto" className="text-xs text-red-500 mb-2 break-words">Please choose: {missing.map(g => g.name).join(', ')}</p>
              )}
              <button
                disabled={!canConfirm}
                onClick={() => onConfirm(chosen, extra)}
                className="w-full bg-orange-700 hover:bg-orange-800 disabled:opacity-50 disabled:bg-gray-400 text-white font-bold rounded-xl min-h-12 py-3"
              >
                Add{extra > 0 ? ` · +${fmt(extra)}` : ''}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
