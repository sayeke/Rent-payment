import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { useHouseData } from './lib/useHouseData';
import { HouseHomeView } from './pages/HouseHomeView';
import { TenantView } from './pages/TenantView';
import { AdminView } from './pages/AdminView';

type ParsedRoute =
  | { kind: 'home' }
  | { kind: 'tenant_id'; tenantId: string }
  | { kind: 'tenant_legacy'; token: string }
  | { kind: 'admin'; subPath: string }
  | { kind: 'not_found'; path: string };

function parsePathname(pathname: string): ParsedRoute {
  const normalized = pathname.replace(/\/+$/, '') || '/';

  if (normalized === '/') {
    return { kind: 'home' };
  }

  if (normalized === '/admin' || normalized.startsWith('/admin/')) {
    const subPath = normalized.slice('/admin'.length).replace(/^\/+/, '');
    return { kind: 'admin', subPath };
  }

  const tenantIdMatch = /^\/tenant\/([^/]+)$/.exec(normalized);
  if (tenantIdMatch && tenantIdMatch[1]) {
    try {
      return { kind: 'tenant_id', tenantId: decodeURIComponent(tenantIdMatch[1]) };
    } catch {
      return { kind: 'tenant_id', tenantId: tenantIdMatch[1] };
    }
  }

  const tenantMatch = /^\/t\/([^/]+)$/.exec(normalized);
  if (tenantMatch && tenantMatch[1]) {
    try {
      return { kind: 'tenant_legacy', token: decodeURIComponent(tenantMatch[1]) };
    } catch {
      return { kind: 'tenant_legacy', token: tenantMatch[1] };
    }
  }

  return { kind: 'not_found', path: normalized };
}

export function navigateTo(path: string, replace = false): void {
  const target = path.startsWith('/') ? path : `/${path}`;
  if (window.location.pathname === target && !replace) {
    return;
  }
  if (replace) {
    window.history.replaceState({}, '', target);
  } else {
    window.history.pushState({}, '', target);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0, behavior: 'instant' });
}

export default function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const data = useHouseData();

  useEffect(() => {
    const handlePopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback((path: string, replace = false) => {
    navigateTo(path, replace);
  }, []);

  const route = useMemo(() => parsePathname(pathname), [pathname]);

  useEffect(() => {
    const label = data.settings?.houseName || 'C-20-24';
    document.title = `${label} · Rent & Bills`;
  }, [data.settings?.houseName]);

  const showErrorBanner = Boolean(data.error && data.error !== dismissedError);

  return (
    <div className="min-h-dvh bg-[#F9FAFB] text-[#111111]">
      {showErrorBanner && data.error && (
        <div
          role="alert"
          className="border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span className="truncate">
                Unable to sync latest house ledger updates. Check your connection and refresh.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100/60"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload
              </button>
              <button
                type="button"
                onClick={() => setDismissedError(data.error)}
                className="rounded-lg px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100/60"
                aria-label="Dismiss alert"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {route.kind === 'home' && <HouseHomeView data={data} onNavigate={navigate} />}

      {route.kind === 'tenant_id' && (
        <TenantView tenantId={route.tenantId} data={data} onNavigate={navigate} />
      )}

      {route.kind === 'tenant_legacy' && (
        <TenantView legacyToken={route.token} data={data} onNavigate={navigate} />
      )}

      {route.kind === 'admin' && (
        <AdminView data={data} subPath={route.subPath} onNavigate={navigate} />
      )}

      {route.kind === 'not_found' && (
        <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center">
          <div className="w-full rounded-lg border border-[#E8E8E8] bg-white p-8">
            <p className="text-xs font-medium text-[#5F6368]">404</p>
            <h1 className="mt-2 text-lg font-semibold text-[#111111]">Page not found</h1>
            <p className="mt-1.5 text-sm text-[#5F6368]">
              This link does not match a house page or housemate view.
            </p>
            <button
              type="button"
              onClick={() => navigate('/', true)}
              className="mt-6 inline-flex min-h-[42px] w-full items-center justify-center rounded-md bg-[#111111] px-4 py-2 text-sm font-medium text-white hover:bg-[#27272A]"
            >
              Back to House Overview
            </button>
          </div>
        </main>
      )}
    </div>
  );
}
