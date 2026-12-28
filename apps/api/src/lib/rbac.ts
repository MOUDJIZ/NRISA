import type { AdminInternalRole } from '../types/env';

export type AppRole = 'visitor' | 'client' | 'seller' | 'courier' | 'admin';
export type UserAccountRole = 'client' | 'seller' | 'courier';

export type Capability =
  | 'catalog:browse_preview'
  | 'catalog:read_full'
  | 'orders:create'
  | 'orders:track_own'
  | 'wallet:use'
  | 'subscriptions:manage_own'
  | 'digital:read'
  | 'role_requests:submit'
  | 'seller:manage_documents'
  | 'seller:view_sales'
  | 'seller:withdraw'
  | 'courier:toggle_availability'
  | 'courier:accept_delivery'
  | 'courier:stream_gps'
  | 'courier:confirm_handoff'
  | 'courier:withdraw';

export type AdminPermission =
  | 'role_requests:review'
  | 'documents:moderate'
  | 'disputes:resolve'
  | 'users:view'
  | 'users:manage'
  | 'orders:view'
  | 'orders:manage'
  | 'deliveries:view'
  | 'subscriptions:view'
  | 'subscriptions:manage'
  | 'finance:withdrawals'
  | 'finance:refunds'
  | 'finance:reports'
  | 'notifications:broadcast'
  | 'settings:manage'
  | 'team:manage'
  | 'security_logs:view'
  | 'audit_logs:view';

const VALID_USER_ROLES = new Set<string>(['client', 'seller', 'courier', 'admin']);

export const ROLE_CAPABILITIES: Record<AppRole, readonly Capability[]> = {
  visitor: ['catalog:browse_preview'],
  client: [
    'catalog:browse_preview',
    'catalog:read_full',
    'orders:create',
    'orders:track_own',
    'wallet:use',
    'subscriptions:manage_own',
    'digital:read',
    'role_requests:submit',
  ],
  seller: [
    'seller:manage_documents',
    'seller:view_sales',
    'seller:withdraw',
  ],
  courier: [
    'courier:toggle_availability',
    'courier:accept_delivery',
    'courier:stream_gps',
    'courier:confirm_handoff',
    'courier:withdraw',
  ],
  admin: [],
};

export const ALL_ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  'role_requests:review',
  'documents:moderate',
  'disputes:resolve',
  'users:view',
  'users:manage',
  'orders:view',
  'orders:manage',
  'deliveries:view',
  'subscriptions:view',
  'subscriptions:manage',
  'finance:withdrawals',
  'finance:refunds',
  'finance:reports',
  'notifications:broadcast',
  'settings:manage',
  'team:manage',
  'security_logs:view',
  'audit_logs:view',
];

const VALID_ADMIN_PERMISSIONS_SET = new Set<string>(ALL_ADMIN_PERMISSIONS);

export const ADMIN_PERMISSION_METADATA: Record<
  AdminPermission,
  { label: string; domain: string }
> = {
  'role_requests:review': { label: 'Valider / refuser les demandes vendeur & livreur', domain: 'Modération' },
  'documents:moderate': { label: 'Modérer, valider et retirer les documents', domain: 'Modération' },
  'disputes:resolve': { label: 'Traiter les litiges et signalements', domain: 'Modération' },
  'users:view': { label: 'Consulter les comptes utilisateurs', domain: 'Utilisateurs' },
  'users:manage': { label: 'Suspendre, réactiver et modifier les rôles utilisateurs', domain: 'Utilisateurs' },
  'orders:view': { label: 'Consulter les commandes physiques', domain: 'Commandes & Livraisons' },
  'orders:manage': { label: 'Annuler commandes et relancer recherches livreurs', domain: 'Commandes & Livraisons' },
  'deliveries:view': { label: 'Suivre les livraisons en direct sur carte', domain: 'Commandes & Livraisons' },
  'subscriptions:view': { label: 'Consulter les formules et abonnés', domain: 'Abonnements' },
  'subscriptions:manage': { label: 'Gérer formules, prolongations et annulations abonnés', domain: 'Abonnements' },
  'finance:withdrawals': { label: 'Valider ou refuser les demandes de retrait', domain: 'Finances' },
  'finance:refunds': { label: 'Émettre des remboursements portefeuille', domain: 'Finances' },
  'finance:reports': { label: 'Consulter finances, commissions, stats et exports', domain: 'Finances' },
  'notifications:broadcast': { label: 'Envoyer des notifications à tous ou à un groupe', domain: 'Communication' },
  'settings:manage': { label: 'Modifier le centre de paramètres plateforme', domain: 'Administration' },
  'team:manage': { label: 'Gérer l’équipe admin, rôles internes et droits fins', domain: 'Administration' },
  'security_logs:view': { label: 'Consulter et exporter le journal de sécurité', domain: 'Sécurité & Audit' },
  'audit_logs:view': { label: 'Consulter et exporter le journal des actions admin', domain: 'Sécurité & Audit' },
};

export interface AdminPermissionsOverride {
  grant: AdminPermission[];
  revoke: AdminPermission[];
}

export function isValidAdminPermission(value: string): value is AdminPermission {
  return VALID_ADMIN_PERMISSIONS_SET.has(value);
}

export function parseAdminPermissionsOverride(
  rawJson: string | null | undefined,
): AdminPermissionsOverride {
  if (!rawJson) {
    return { grant: [], revoke: [] };
  }
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const grant = Array.isArray(obj.grant)
        ? Array.from(
            new Set(
              obj.grant.filter((p): p is AdminPermission => typeof p === 'string' && isValidAdminPermission(p)),
            ),
          )
        : [];
      const revoke = Array.isArray(obj.revoke)
        ? Array.from(
            new Set(
              obj.revoke.filter(
                (p): p is AdminPermission =>
                  typeof p === 'string' && isValidAdminPermission(p) && !grant.includes(p),
              ),
            ),
          )
        : [];
      return { grant, revoke };
    }
  } catch {
    // Repli sécurisé : aucune surcharge
  }
  return { grant: [], revoke: [] };
}

export function resolveEffectiveAdminPermissions(
  internalRole: AdminInternalRole,
  override?: AdminPermissionsOverride | null,
): AdminPermission[] {
  const effective = new Set<AdminPermission>(ADMIN_ROLE_PERMISSIONS[internalRole]);
  if (override) {
    for (const perm of override.revoke) {
      // Garde-fou anti-verrouillage : un super_admin conserve toujours team:manage
      if (internalRole === 'super_admin' && perm === 'team:manage') continue;
      effective.delete(perm);
    }
    for (const perm of override.grant) {
      effective.add(perm);
    }
  }
  return Array.from(effective);
}

export const ADMIN_ROLE_PERMISSIONS: Record<AdminInternalRole, readonly AdminPermission[]> = {
  super_admin: ALL_ADMIN_PERMISSIONS,
  moderator: [
    'role_requests:review',
    'documents:moderate',
    'disputes:resolve',
    'users:view',
    'orders:view',
    'deliveries:view',
    'notifications:broadcast',
  ],
  finance: [
    'finance:withdrawals',
    'finance:refunds',
    'finance:reports',
    'orders:view',
    'subscriptions:view',
  ],
};

export function parseUserRoles(rolesJson: string): string[] {
  try {
    const parsed = JSON.parse(rolesJson);
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(
        (r): r is string => typeof r === 'string' && VALID_USER_ROLES.has(r),
      );
      return valid.length > 0 ? Array.from(new Set(valid)) : ['client'];
    }
  } catch {
    // Fallback sécurisé vers le rôle client minimal
  }
  return ['client'];
}

export function resolveCapabilitiesForRoles(roles: readonly string[]): Capability[] {
  const set = new Set<Capability>();
  for (const role of roles) {
    if (role in ROLE_CAPABILITIES) {
      for (const cap of ROLE_CAPABILITIES[role as AppRole]) {
        set.add(cap);
      }
    }
  }
  return Array.from(set);
}

export function hasAnyUserRole(
  userRoles: readonly string[],
  allowedRoles: readonly UserAccountRole[],
): boolean {
  return allowedRoles.some((role) => userRoles.includes(role));
}

export function hasAdminPermission(
  internalRole: AdminInternalRole,
  permission: AdminPermission,
): boolean {
  return ADMIN_ROLE_PERMISSIONS[internalRole].includes(permission);
}

export type RouteAccessPolicy =
  | 'public_or_visitor'
  | 'user_authenticated'
  | 'user_role_client'
  | 'user_role_seller'
  | 'user_role_courier'
  | 'user_role_seller_or_courier'
  | 'admin_public_auth'
  | 'admin_authenticated'
  | `admin_permission:${AdminPermission}`;

export interface RoutePolicyEntry {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  policy: RouteAccessPolicy;
}

/**
 * Registre exhaustif des politiques d'accès de chaque route API (Étape 2.1).
 * Vérifié automatiquement par les tests RBAC contre l'arbre de routes Hono.
 */
export const ROUTE_ACCESS_MANIFEST: readonly RoutePolicyEntry[] = [
  { method: 'GET', path: '/health', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/meta', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/branding/logo', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/branding/hero-image/:slideId', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/rbac/context', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/catalog/categories', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/catalog/documents', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/catalog/documents/:id', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/catalog/documents/:id/reviews', policy: 'public_or_visitor' },
  { method: 'PUT', path: '/v1/catalog/documents/:id/reviews/me', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/catalog/documents/:id/reviews/me', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/catalog/documents/:id/cover', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/catalog/documents/:id/report', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/favorites', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/favorites/:documentId', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/favorites/:documentId', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/cart', policy: 'user_role_client' },
  { method: 'PUT', path: '/v1/cart/items/:documentId', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/cart/items/:documentId', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/cart', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/cart/quote', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/cart/checkout', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/auth/register', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/verify-phone', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/verify-otp', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/resend-otp', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/login', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/device-integrity', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/refresh', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/logout', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/password/forgot', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/auth/password/reset', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/auth/me', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/auth/password/change', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/auth/devices', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/auth/devices/logout-others', policy: 'user_authenticated' },
  { method: 'DELETE', path: '/v1/auth/devices/:family', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/auth/alerts', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/notifications', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/notifications/read-all', policy: 'user_authenticated' },
  { method: 'PATCH', path: '/v1/notifications/:id/read', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/account/settings', policy: 'user_authenticated' },
  { method: 'PATCH', path: '/v1/account/profile', policy: 'user_authenticated' },
  { method: 'PATCH', path: '/v1/account/preferences', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/account/delete', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/role-requests/requirements', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/role-requests', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/role-requests/attachments', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/role-requests', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/delivery-addresses', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/delivery-addresses', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/delivery-addresses/resolve-pin', policy: 'user_role_client' },
  { method: 'PUT', path: '/v1/delivery-addresses/:id', policy: 'user_role_client' },
  { method: 'PATCH', path: '/v1/delivery-addresses/:id/default', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/delivery-addresses/:id', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/orders/quote', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/orders', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/orders', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/orders/payments/:txId', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/orders/:id', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/orders/:id/cancel', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/ledger', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/payment-methods', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/wallet/topups', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/topups', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/topups/:id', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/wallet/pin', policy: 'user_role_client' },
  { method: 'PUT', path: '/v1/wallet/pin', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/wallet/pin/verify', policy: 'user_role_client' },
  { method: 'PATCH', path: '/v1/wallet/limits', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/wallet/payments', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/alerts', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/operations', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/operations/:id/receipt', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/wallet/withdrawals', policy: 'user_role_seller_or_courier' },
  { method: 'POST', path: '/v1/wallet/withdrawals', policy: 'user_role_seller_or_courier' },
  { method: 'POST', path: '/v1/wallet/withdrawals/:id/cancel', policy: 'user_role_seller_or_courier' },
  { method: 'GET', path: '/v1/wallet/refunds', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/subscriptions/plans', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/subscriptions/me', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/subscriptions/access', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/subscriptions/subscribe', policy: 'user_role_client' },
  { method: 'PATCH', path: '/v1/subscriptions/:id/auto-renew', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/subscriptions/:id/renew-now', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/subscriptions/payments/:id', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/reader/documents/:id/session', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/reader/documents/:id/temporary-link', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/reader/documents/:id/reading-events', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/reader/links/:linkId/content', policy: 'user_role_client' },
  { method: 'DELETE', path: '/v1/reader/links/:linkId', policy: 'user_role_client' },
  { method: 'GET', path: '/v1/reader/documents/:id/content', policy: 'user_role_client' },
  { method: 'POST', path: '/v1/webhooks/payments', policy: 'public_or_visitor' },
  { method: 'POST', path: '/v1/webhooks/payments/:provider', policy: 'public_or_visitor' },
  { method: 'GET', path: '/v1/seller/documents/config', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/documents', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/documents/:id', policy: 'user_role_seller' },
  { method: 'POST', path: '/v1/seller/documents', policy: 'user_role_seller' },
  { method: 'PUT', path: '/v1/seller/documents/:id', policy: 'user_role_seller' },
  { method: 'POST', path: '/v1/seller/documents/:id/cover', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/documents/:id/cover', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/documents/:id/file', policy: 'user_role_seller' },
  { method: 'POST', path: '/v1/seller/documents/:id/file', policy: 'user_role_seller' },
  { method: 'DELETE', path: '/v1/seller/documents/:id/file', policy: 'user_role_seller' },
  { method: 'PATCH', path: '/v1/seller/documents/:id/stock', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/documents/:id/stock-movements', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/dashboard', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/dashboard/orders', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/dashboard/orders/:id', policy: 'user_role_seller' },
  { method: 'POST', path: '/v1/seller/dashboard/orders/:id/ready', policy: 'user_role_seller' },
  { method: 'POST', path: '/v1/seller/dashboard/orders/:id/cancel', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/dashboard/subscription-revenue', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/seller/settings', policy: 'user_role_seller' },
  { method: 'PATCH', path: '/v1/seller/settings', policy: 'user_role_seller' },
  { method: 'GET', path: '/v1/courier/status', policy: 'user_role_courier' },
  { method: 'GET', path: '/v1/courier/settings', policy: 'user_role_courier' },
  { method: 'PATCH', path: '/v1/courier/settings', policy: 'user_role_courier' },
  { method: 'GET', path: '/v1/courier/earnings', policy: 'user_role_courier' },
  { method: 'PATCH', path: '/v1/courier/availability', policy: 'user_role_courier' },
  { method: 'GET', path: '/v1/courier/deliveries/nearby', policy: 'user_role_courier' },
  { method: 'GET', path: '/v1/courier/deliveries/active', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/accept', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/decline', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/location', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/pickup', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/en-route', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/arrived', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/complete', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/client-absent', policy: 'user_role_courier' },
  { method: 'POST', path: '/v1/courier/deliveries/:id/cancel', policy: 'user_role_courier' },
  { method: 'GET', path: '/v1/deliveries/:id/tracking', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/deliveries/:id/tracking/ws', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/deliveries/:id/messages', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/deliveries/:id/messages', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/deliveries/:id/call', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/deliveries/:id/retry-search', policy: 'user_authenticated' },
  { method: 'GET', path: '/v1/deliveries/:id/disputes', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/deliveries/:id/disputes', policy: 'user_authenticated' },
  { method: 'POST', path: '/v1/admin/auth/login', policy: 'admin_public_auth' },
  { method: 'POST', path: '/v1/admin/auth/mfa/enroll', policy: 'admin_public_auth' },
  { method: 'POST', path: '/v1/admin/auth/mfa/verify', policy: 'admin_public_auth' },
  { method: 'GET', path: '/v1/admin/auth/me', policy: 'admin_authenticated' },
  { method: 'POST', path: '/v1/admin/auth/reauth', policy: 'admin_authenticated' },
  { method: 'POST', path: '/v1/admin/auth/password/change', policy: 'admin_authenticated' },
  { method: 'POST', path: '/v1/admin/auth/logout', policy: 'admin_authenticated' },
  {
    method: 'GET',
    path: '/v1/admin/security-logs',
    policy: 'admin_permission:security_logs:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/security-logs/export',
    policy: 'admin_permission:security_logs:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/security-alerts/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/security-alerts/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/security-alerts/test',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/security-alerts/deliveries',
    policy: 'admin_permission:security_logs:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/audit-logs',
    policy: 'admin_permission:audit_logs:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/audit-logs/export',
    policy: 'admin_permission:audit_logs:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/users',
    policy: 'admin_permission:users:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/users/:id',
    policy: 'admin_permission:users:view',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/:id/suspend',
    policy: 'admin_permission:users:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/:id/reactivate',
    policy: 'admin_permission:users:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/:id/roles',
    policy: 'admin_permission:users:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/role-requests',
    policy: 'admin_permission:role_requests:review',
  },
  {
    method: 'GET',
    path: '/v1/admin/role-requests/:id/attachments/:attachmentId',
    policy: 'admin_permission:role_requests:review',
  },
  {
    method: 'POST',
    path: '/v1/admin/role-requests/:id/approve',
    policy: 'admin_permission:role_requests:review',
  },
  {
    method: 'POST',
    path: '/v1/admin/role-requests/:id/reject',
    policy: 'admin_permission:role_requests:review',
  },
  {
    method: 'POST',
    path: '/v1/admin/role-requests/:id/suspend',
    policy: 'admin_permission:role_requests:review',
  },
  {
    method: 'GET',
    path: '/v1/admin/documents',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'GET',
    path: '/v1/admin/documents/:id',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'GET',
    path: '/v1/admin/documents/:id/cover',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'GET',
    path: '/v1/admin/documents/:id/file',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'POST',
    path: '/v1/admin/documents/:id/approve',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'POST',
    path: '/v1/admin/documents/:id/reject',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'POST',
    path: '/v1/admin/documents/:id/withdraw',
    policy: 'admin_permission:documents:moderate',
  },
  {
    method: 'GET',
    path: '/v1/admin/orders',
    policy: 'admin_permission:orders:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/orders/:id',
    policy: 'admin_permission:orders:view',
  },
  {
    method: 'POST',
    path: '/v1/admin/orders/:id/cancel',
    policy: 'admin_permission:orders:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/deliveries/live',
    policy: 'admin_permission:deliveries:view',
  },
  {
    method: 'GET',
    path: '/v1/admin/deliveries/:id/tracking',
    policy: 'admin_permission:deliveries:view',
  },
  {
    method: 'POST',
    path: '/v1/admin/deliveries/:id/retry-search',
    policy: 'admin_permission:orders:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/reports',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'POST',
    path: '/v1/admin/reports/:id/resolve',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'POST',
    path: '/v1/admin/reports/:id/dismiss',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'GET',
    path: '/v1/admin/disputes',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'GET',
    path: '/v1/admin/disputes/:id',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'POST',
    path: '/v1/admin/disputes/:id/review',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'POST',
    path: '/v1/admin/disputes/:id/notes',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'POST',
    path: '/v1/admin/disputes/:id/decide',
    policy: 'admin_permission:disputes:resolve',
  },
  {
    method: 'GET',
    path: '/v1/admin/notifications/audience-preview',
    policy: 'admin_permission:notifications:broadcast',
  },
  {
    method: 'GET',
    path: '/v1/admin/notifications/campaigns',
    policy: 'admin_permission:notifications:broadcast',
  },
  {
    method: 'POST',
    path: '/v1/admin/notifications/broadcast',
    policy: 'admin_permission:notifications:broadcast',
  },
  {
    method: 'GET',
    path: '/v1/admin/withdrawals',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'POST',
    path: '/v1/admin/withdrawals/:id/approve',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'POST',
    path: '/v1/admin/withdrawals/:id/reject',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'GET',
    path: '/v1/admin/refunds',
    policy: 'admin_permission:finance:refunds',
  },
  {
    method: 'POST',
    path: '/v1/admin/refunds',
    policy: 'admin_permission:finance:refunds',
  },
  {
    method: 'GET',
    path: '/v1/admin/reconciliation/ledger-health',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'POST',
    path: '/v1/admin/reconciliation/report',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/finance/summary',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/finance/transactions',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/finance/transactions/export',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/finance/payment-transactions',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/finance/commissions',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/payment-providers/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/payment-providers/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/payment-providers/config/test',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/payment-providers/pending-payments',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'POST',
    path: '/v1/admin/payment-providers/pending-payments/:id/approve',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'POST',
    path: '/v1/admin/payment-providers/pending-payments/:id/reject',
    policy: 'admin_permission:finance:withdrawals',
  },
  {
    method: 'GET',
    path: '/v1/admin/otp-providers/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/otp-providers/config',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/otp-providers/test',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/stats/overview',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/stats/export',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/team/permissions-matrix',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/team',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/team',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'PATCH',
    path: '/v1/admin/team/:id/role',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/team/:id/permissions',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/team/:id/status',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/team/:id/reset-mfa',
    policy: 'admin_permission:team:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/plans',
    policy: 'admin_permission:subscriptions:view',
  },
  {
    method: 'POST',
    path: '/v1/admin/plans',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/plans/:id',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'PATCH',
    path: '/v1/admin/plans/:id/status',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/subscriptions',
    policy: 'admin_permission:subscriptions:view',
  },
  {
    method: 'POST',
    path: '/v1/admin/subscriptions/lifecycle/run',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/subscriptions/:id/cancel',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/subscriptions/:id/extend',
    policy: 'admin_permission:subscriptions:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/subscriptions/revenue-share/preview',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/subscriptions/revenue-share/cycles',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'POST',
    path: '/v1/admin/subscriptions/revenue-share/distribute',
    policy: 'admin_permission:finance:reports',
  },
  {
    method: 'GET',
    path: '/v1/admin/branding',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/branding/options',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/branding',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/branding/logo',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'DELETE',
    path: '/v1/admin/branding/logo',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/branding/hero-slides/:slideId/image',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'DELETE',
    path: '/v1/admin/branding/hero-slides/:slideId/image',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/branding/reset',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/settings',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'GET',
    path: '/v1/admin/settings/:key',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'PUT',
    path: '/v1/admin/settings/:key',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/settings/:key/reset',
    policy: 'admin_permission:settings:manage',
  },
  {
    method: 'POST',
    path: '/v1/admin/settings/:key/rollback',
    policy: 'admin_permission:settings:manage',
  },
];
