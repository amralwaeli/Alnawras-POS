import { NavLink, Outlet } from 'react-router';
import { usePOS } from '../../context/POSContext';
import { useBranch } from '../../context/BranchContext';
import { permissionsFor } from '../../models/types';
import { visibleWorkforceNav } from './workforceNav';

export function WorkforceLayout() {
  const { currentUser } = usePOS();
  const { hasFeature } = useBranch();
  if (!currentUser) return null;

  const visibleNav = visibleWorkforceNav(permissionsFor(currentUser), hasFeature);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Sub-navigation bar */}
      <div className="bg-white border-b border-gray-200 shrink-0">
        <div className="px-2 sm:px-6">
          <nav className="flex overflow-x-auto overscroll-x-contain no-scrollbar -mb-px">
            {visibleNav.map(item => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) =>
                  `flex shrink-0 items-center gap-2 px-3 sm:px-4 py-3.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                    isActive
                      ? 'border-amber-500 text-amber-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`
                }
              >
                <item.icon className="size-4 shrink-0" />
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </div>

      {/* Page content */}
      <div className="flex-1 overflow-y-auto bg-gray-50">
        <Outlet />
      </div>
    </div>
  );
}
