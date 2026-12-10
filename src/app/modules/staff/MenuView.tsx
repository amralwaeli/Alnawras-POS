import { useSearchParams } from 'react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { ProductManagementView } from './ProductManagementView';
import { CategoryManagementView } from './CategoryManagementView';
import { ModifierManagementView } from './ModifierManagementView';
import { MENU_TABS, menuTabFromParam } from './menuTab';

/** The one Menu page: Products | Categories & order | Modifiers. */
export function MenuView() {
  const [params, setParams] = useSearchParams();
  const tab = menuTabFromParam(params.get('tab'));
  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Menu</h1>
        <p className="text-gray-600">Products, categories and the order waiters see them in, and modifier groups</p>
      </div>
      <Tabs value={tab} onValueChange={v => setParams({ tab: v }, { replace: true })}>
        <div className="overflow-x-auto no-scrollbar -mx-1 px-1">
          <TabsList className="inline-flex w-max">
            {MENU_TABS.map(t => <TabsTrigger key={t.id} value={t.id}>{t.label}</TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="products" className="mt-4"><ProductManagementView /></TabsContent>
        <TabsContent value="categories" className="mt-4"><CategoryManagementView /></TabsContent>
        <TabsContent value="modifiers" className="mt-4"><ModifierManagementView /></TabsContent>
      </Tabs>
    </div>
  );
}
