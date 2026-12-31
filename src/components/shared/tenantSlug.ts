import type { Tenant } from '../../../shared/types';

/**
 * Converts a tenant display name to a clean lowercase URL slug (e.g. "Danish" -> "danish").
 */
export function slugifyName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Returns a readable, collision-safe URL slug for a tenant.
 * Uses the plain slug when unique among `allTenants`, otherwise appends a short ID suffix.
 */
export function getTenantSlug(
  tenant: Pick<Tenant, 'id' | 'name'>,
  allTenants: readonly Pick<Tenant, 'id' | 'name'>[],
): string {
  const base = slugifyName(tenant.name);
  if (!base) return tenant.id;

  const matchingCount = allTenants.filter((t) => slugifyName(t.name) === base).length;
  if (matchingCount <= 1) {
    return base;
  }

  return `${base}-${tenant.id.slice(0, 4).toLowerCase()}`;
}

/**
 * Resolves a tenant from either a Firestore document ID or a readable name slug.
 */
export function findTenantByIdOrSlug<T extends Pick<Tenant, 'id' | 'name' | 'status'>>(
  tenants: readonly T[],
  idOrSlug: string,
): T | null {
  const needle = idOrSlug.trim();
  if (!needle) return null;

  // 1. Exact ID match
  const byId = tenants.find((t) => t.id === needle);
  if (byId) return byId;

  const lower = needle.toLowerCase();

  // 2. Collision-safe slug match (prefer active)
  const bySafeSlug = tenants.filter((t) => getTenantSlug(t, tenants).toLowerCase() === lower);
  if (bySafeSlug.length > 0) {
    return bySafeSlug.find((t) => t.status === 'active') ?? bySafeSlug[0];
  }

  // 3. Base name slug match (prefer active)
  const needleSlug = slugifyName(needle);
  if (!needleSlug) return null;
  const byBaseSlug = tenants.filter((t) => slugifyName(t.name) === needleSlug);
  if (byBaseSlug.length > 0) {
    return byBaseSlug.find((t) => t.status === 'active') ?? byBaseSlug[0];
  }

  return null;
}
