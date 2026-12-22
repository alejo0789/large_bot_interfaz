/**
 * User Permissions Configuration
 * Defines module-level permissions with safe role defaults.
 */
const PERMISSION_KEYS = [
    'ai',
    'dashboard',
    'lizto_reports',
    'inventory_relevo',
    'inventory_bodega',
    'bulk',
    'wa_templates',
    'payments_dashboard',
    'reminders',
    'specialists'
];

const DEFAULT_OPERATOR_PERMISSIONS = {
    ai: true,
    dashboard: true,
    lizto_reports: true,
    inventory_relevo: true,
    inventory_bodega: false,
    bulk: true,
    wa_templates: true,
    payments_dashboard: false,
    reminders: false,
    specialists: true
};

function getEffectivePermissions(user) {
    const role = user?.role || 'OPERATOR';
    if (role === 'SUPER_ADMIN' || role === 'SEDE_ADMIN') {
        const all = {};
        for (const k of PERMISSION_KEYS) all[k] = true;
        return all;
    }
    const custom = (user?.permissions && typeof user.permissions === 'object') ? user.permissions : {};
    const merged = { ...DEFAULT_OPERATOR_PERMISSIONS };
    for (const k of PERMISSION_KEYS) {
        if (typeof custom[k] === 'boolean') {
            merged[k] = custom[k];
        }
    }
    return merged;
}

function hasPermission(user, key) {
    const perms = getEffectivePermissions(user);
    return Boolean(perms[key]);
}

module.exports = {
    PERMISSION_KEYS,
    DEFAULT_OPERATOR_PERMISSIONS,
    getEffectivePermissions,
    hasPermission
};
