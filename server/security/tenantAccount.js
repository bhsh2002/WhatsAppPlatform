// Tenant registration and admin-created tenant logins store the 'user' role.
export const isTenantAccountPrincipal = principal => Number.isSafeInteger(principal?.tenantId)
    && principal.tenantId > 0
    && (principal.role === 'user' || principal.role === 'tenant');
