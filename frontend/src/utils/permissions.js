export const PERMISSION_MODULES = [
    { key: 'inventory_relevo', label: 'Inventario — Relevo e Historial de Relevos', description: 'Permite contar vitrina, registrar relevos y confirmar recepción' },
    { key: 'inventory_bodega', label: 'Inventario — Stock Bodega, Traspasos y Ajustes', description: 'Permite ver bodega, inicializar, pasar a vitrina y ajustar stock' },
    { key: 'ai', label: 'Cerebro IA', description: 'Configuración de productos, servicios y conocimiento de IA' },
    { key: 'dashboard', label: 'Dashboard', description: 'Panel de métricas y estadísticas' },
    { key: 'lizto_reports', label: 'Reportes Lizto', description: 'Consulta de citas, clientes e ingresos en Lizto' },
    { key: 'bulk', label: 'Envío Masivo / Plantillas', description: 'Envíos masivos y plantillas de WhatsApp' },
    { key: 'wa_templates', label: 'Plantillas Oficiales WhatsApp', description: 'Gestión de plantillas en API Oficial' },
    { key: 'payments_dashboard', label: 'Dashboard Pagos', description: 'Control de pagos y conciliación' },
    { key: 'reminders', label: 'Recordatorios', description: 'Gestión de recordatorios de citas' },
    { key: 'specialists', label: 'Especialistas', description: 'Directorio, documentos y enlace de registro de especialistas' }
];

export const DEFAULT_OPERATOR_PERMISSIONS = {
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

export function getEffectivePermissions(user) {
    const role = user?.role || 'OPERATOR';
    if (role === 'SUPER_ADMIN' || role === 'SEDE_ADMIN') {
        const all = {};
        for (const m of PERMISSION_MODULES) all[m.key] = true;
        return all;
    }
    const custom = (user?.permissions && typeof user.permissions === 'object') ? user.permissions : {};
    const merged = { ...DEFAULT_OPERATOR_PERMISSIONS };
    for (const m of PERMISSION_MODULES) {
        if (typeof custom[m.key] === 'boolean') {
            merged[m.key] = custom[m.key];
        }
    }
    return merged;
}

export function hasPermission(user, key) {
    const perms = getEffectivePermissions(user);
    return Boolean(perms[key]);
}
