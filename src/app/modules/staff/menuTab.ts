/** Tabs of the one Menu page (?tab=). Old pages redirect to their tab. */
export const MENU_TABS = [
  { id: 'products',   label: 'Products' },
  { id: 'categories', label: 'Categories & order' },
  { id: 'modifiers',  label: 'Modifiers' },
] as const;
export type MenuTab = typeof MENU_TABS[number]['id'];

export function menuTabFromParam(p: string | null): MenuTab {
  return MENU_TABS.some(t => t.id === p) ? p as MenuTab : 'products';
}
export const menuPath = (tab: MenuTab) => `/menu?tab=${tab}`;
