import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { useHouseData } from './lib/useHouseData';
import { HouseHomeView } from './pages/HouseHomeView';
import { TenantView } from './pages/TenantView';
import { AdminView } from './pages/AdminView';

type ParsedRoute =
  | { kind: 'home' }
  | { kind: 'tenant'; token: string }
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

  const tenantMatch = /^\/t\/([^/]+)$/.exec(normalized);
  if (tenantMatch && tenantMatch[1]) {
    try {
      return { kind: 'tenant', token: decodeURIComponent(tenantMatch[1]) };
    } catch {
      return { kind: 'tenant', token: tenantMatch[1] };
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

  const showErrorBanner = Boolean(data.error && data.error !== dismissedError);

  return (
    <div className="min-h-dvh bg-[#FAFAFA] text-zinc-900">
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

      {route.kind === 'tenant' && <TenantView token={route.token} data={data} />}

      {route.kind === 'admin' && (
        <AdminView data={data} subPath={route.subPath} onNavigate={navigate} />
      )}

      {route.kind === 'not_found' && (
        <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center">
          <div className="w-full rounded-2xl border border-zinc-200 bg-white p-8">
            <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">404</p>
            <h1 className="mt-2 text-lg font-semibold text-zinc-900">Page not found</h1>
            <p className="mt-1.5 text-sm text-zinc-500">
              The link you opened does not match a house page or personal tenant link.
            </p>
            <button
              type="button"
              onClick={() => navigate('/', true)}
              className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800"
            >
              Back to House Overview
            </button>
          </div>
        </main>
      )}
    </div>
  );
}
