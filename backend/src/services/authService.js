const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { dbManager } = require('../config/database');
const { PERMISSION_KEYS, getEffectivePermissions } = require('../config/permissions');

let permissionsColReady = false;
async function ensurePermissionsColumn() {
    if (permissionsColReady) return;
    try {
        await dbManager.masterPool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb`);
        permissionsColReady = true;
    } catch (e) {
        console.warn('⚠️ Could not ensure users.permissions column:', e.message);
    }
}

const JWT_SECRET = process.env.JWT_SECRET || 'chatbot_secret_key_change_in_production';
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    console.error('🚨 CRITICAL SECURITY WARNING: JWT_SECRET is not configured in production!');
}
const JWT_EXPIRES_IN = '12h';
const SALT_ROUNDS = 12;
const WEAK_PASSWORDS = new Set(['admin1234', 'admin123', '12345678', '123456789', 'password', 'password123', 'qwerty123']);

function validatePasswordStrength(password, username = '') {
    if (typeof password !== 'string' || password.length < 8) {
        return { valid: false, error: 'La contraseña debe tener al menos 8 caracteres' };
    }
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
        return { valid: false, error: 'La contraseña debe incluir mayúsculas, minúsculas y números' };
    }
    if (username && password.toLowerCase() === String(username).trim().toLowerCase()) {
        return { valid: false, error: 'La contraseña no puede ser igual al nombre de usuario' };
    }
    if (WEAK_PASSWORDS.has(password.toLowerCase())) {
        return { valid: false, error: 'La contraseña elegida es demasiado común o débil' };
    }
    return { valid: true };
}

class AuthService {
    /**
     * Login with username and password against Master DB
     */
    async login(username, password) {
        try {
            const masterPool = dbManager.masterPool;
            await ensurePermissionsColumn();

            const { rows } = await masterPool.query(
                `SELECT u.id, u.username, u.password_hash, u.full_name, u.email, u.role, u.is_active, u.permissions 
                 FROM users u WHERE u.username = $1`,
                [username]
            );

            if (rows.length === 0) return { success: false, error: 'Usuario o contraseña incorrectos' };

            const user = rows[0];
            if (!user.is_active) return { success: false, error: 'Usuario desactivado' };

            const validPassword = await bcrypt.compare(password, user.password_hash);
            if (!validPassword) return { success: false, error: 'Usuario o contraseña incorrectos' };

            // Get associated tenants (prioritize 'cali' and main sedes before marketing)
            const tenantsResult = await masterPool.query(
                `SELECT t.id, t.name, t.slug, t.whatsapp_provider 
                 FROM tenants t
                 JOIN user_tenants ut ON t.id = ut.tenant_id
                 WHERE ut.user_id = $1 AND t.is_active = TRUE
                 ORDER BY CASE WHEN t.slug = 'cali' THEN 0 WHEN t.slug NOT LIKE '%marketing%' THEN 1 ELSE 2 END, t.name`,
                [user.id]
            );

            let allowedTenants = tenantsResult.rows;
            if (user.role === 'SUPER_ADMIN') {
                const allTenants = await masterPool.query(
                    `SELECT id, name, slug, whatsapp_provider FROM tenants 
                     WHERE is_active = TRUE 
                     ORDER BY CASE WHEN slug = 'cali' THEN 0 WHEN slug NOT LIKE '%marketing%' THEN 1 ELSE 2 END, name`
                );
                allowedTenants = allTenants.rows;
            }

            await masterPool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);

            const token = jwt.sign(
                { id: user.id, username: user.username, role: user.role, tenants: allowedTenants.map(t => t.slug) },
                JWT_SECRET,
                { expiresIn: JWT_EXPIRES_IN }
            );

            return {
                success: true,
                token,
                user: {
                    id: user.id,
                    username: user.username,
                    name: user.full_name,
                    email: user.email,
                    role: user.role,
                    permissions: getEffectivePermissions(user),
                    tenants: allowedTenants
                }
            };
        } catch (error) {
            console.error('❌ Login error:', error);
            return { success: false, error: 'Error en el servidor' };
        }
    }

    async register(username, password, name, email = null, role = 'OPERATOR') {
        try {
            const strength = validatePasswordStrength(password, username);
            if (!strength.valid) return { success: false, error: strength.error };

            const masterPool = dbManager.masterPool;
            const existing = await masterPool.query('SELECT id FROM users WHERE username = $1', [username]);
            if (existing.rows.length > 0) return { success: false, error: 'El usuario ya existe' };

            const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
            const { rows } = await masterPool.query(
                `INSERT INTO users (username, password_hash, full_name, email, role) 
                 VALUES ($1, $2, $3, $4, $5) 
                 RETURNING id, username, full_name, email, role`,
                [username, passwordHash, name, email, role]
            );
            return { success: true, user: rows[0] };
        } catch (error) {
            console.error('❌ Register error:', error);
            return { success: false, error: 'Error al registrar usuario' };
        }
    }

    verifyToken(token) {
        try {
            return jwt.verify(token, JWT_SECRET);
        } catch (error) {
            return null;
        }
    }

    async getAgentById(id) {
        const masterPool = dbManager.masterPool;
        await ensurePermissionsColumn();
        const { rows } = await masterPool.query(
            'SELECT id, username, full_name as name, email, role, is_active, permissions FROM users WHERE id = $1',
            [id]
        );
        const user = rows[0];
        if (!user) return null;
        user.permissions = getEffectivePermissions(user);

        let allowedTenants = [];
        if (user.role === 'SUPER_ADMIN') {
            const { rows: allTenants } = await masterPool.query(
                `SELECT id, name, slug, whatsapp_provider FROM tenants 
                 WHERE is_active = TRUE 
                 ORDER BY CASE WHEN slug = 'cali' THEN 0 WHEN slug NOT LIKE '%marketing%' THEN 1 ELSE 2 END, name`
            );
            allowedTenants = allTenants;
        } else {
            const { rows: tenantRows } = await masterPool.query(
                `SELECT t.id, t.name, t.slug, t.whatsapp_provider FROM tenants t
                 JOIN user_tenants ut ON t.id = ut.tenant_id
                 WHERE ut.user_id = $1 AND t.is_active = TRUE
                 ORDER BY CASE WHEN t.slug = 'cali' THEN 0 WHEN t.slug NOT LIKE '%marketing%' THEN 1 ELSE 2 END, t.name`,
                [user.id]
            );
            allowedTenants = tenantRows;
        }
        return { ...user, tenants: allowedTenants };
    }

    async getAllAgents() {
        const masterPool = dbManager.masterPool;
        const { rows } = await masterPool.query(
            'SELECT id, username, full_name as name, email, role, is_active FROM users ORDER BY full_name'
        );
        return rows;
    }

    async updateAgent(id, { name, email, password, currentPassword }) {
        const masterPool = dbManager.masterPool;
        const updates = [];
        const params = [];
        let paramIndex = 1;

        if (name) { updates.push(`full_name = $${paramIndex++}`); params.push(name); }
        if (email !== undefined) { updates.push(`email = $${paramIndex++}`); params.push(email || null); }
        if (password) {
            const { rows: userRows } = await masterPool.query(
                'SELECT username, password_hash FROM users WHERE id = $1',
                [id]
            );
            if (userRows.length === 0) return { success: false, error: 'Usuario no encontrado' };
            if (!currentPassword) {
                return { success: false, error: 'Debes ingresar tu contraseña actual para cambiarla' };
            }
            const validCurrent = await bcrypt.compare(currentPassword, userRows[0].password_hash);
            if (!validCurrent) {
                return { success: false, error: 'La contraseña actual es incorrecta' };
            }
            const strength = validatePasswordStrength(password, userRows[0].username);
            if (!strength.valid) return { success: false, error: strength.error };

            const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
            updates.push(`password_hash = $${paramIndex++}`);
            params.push(passwordHash);
        }

        if (updates.length === 0) return { success: false, error: 'No hay campos para actualizar' };

        params.push(id);
        await masterPool.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex}`, params);
        return { success: true };
    }

    async deactivateAgent(id) {
        const masterPool = dbManager.masterPool;
        await masterPool.query('UPDATE users SET is_active = false WHERE id = $1', [id]);
        return { success: true };
    }

    // ─────────────────────────────────────────────
    // ADMIN USER MANAGEMENT METHODS
    // ─────────────────────────────────────────────

    /** Get all users with sedes (SUPER_ADMIN) */
    async getAllUsersWithSedes() {
        const masterPool = dbManager.masterPool;
        await ensurePermissionsColumn();
        const { rows } = await masterPool.query(`
            SELECT 
                u.id, u.username, u.full_name as name, u.email, u.role, u.is_active, u.permissions,
                u.created_at, u.last_login,
                COALESCE(
                    json_agg(json_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'whatsapp_provider', t.whatsapp_provider))
                    FILTER (WHERE t.id IS NOT NULL), '[]'
                ) as tenants
            FROM users u
            LEFT JOIN user_tenants ut ON u.id = ut.user_id
            LEFT JOIN tenants t ON ut.tenant_id = t.id AND t.is_active = TRUE
            GROUP BY u.id
            ORDER BY u.full_name
        `);
        return rows.map((u) => ({ ...u, permissions: getEffectivePermissions(u) }));
    }

    /** Get users by sede (slug). SEDE_ADMIN restricted to their own sede. */
    async getUsersBySede(sedeSlug, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;
        await ensurePermissionsColumn();

        const { rows: tenantRows } = await masterPool.query(
            'SELECT id, name, slug, whatsapp_provider FROM tenants WHERE slug = $1 AND is_active = TRUE', [sedeSlug]
        );
        if (tenantRows.length === 0) return { success: false, error: 'Sede no encontrada' };
        const tenant = tenantRows[0];

        if (callerRole === 'SEDE_ADMIN') {
            const { rows: m } = await masterPool.query(
                'SELECT 1 FROM user_tenants WHERE user_id = $1 AND tenant_id = $2', [callerUserId, tenant.id]
            );
            if (m.length === 0) return { success: false, error: 'No tienes permiso para ver esta sede', code: 403 };
        }

        const { rows } = await masterPool.query(`
            SELECT u.id, u.username, u.full_name as name, u.email, u.role, u.is_active, u.permissions, u.created_at, u.last_login
            FROM users u
            JOIN user_tenants ut ON u.id = ut.user_id
            WHERE ut.tenant_id = $1
            ORDER BY u.full_name
        `, [tenant.id]);

        return { success: true, users: rows.map((u) => ({ ...u, permissions: getEffectivePermissions(u) })), sede: tenant };
    }

    /** Create user and assign to sede */
    async createUserForSede(userData, sedeSlugs, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;
        const { username, password, name, email, role = 'OPERATOR' } = userData;

        // Ensure sedeSlugs is an array
        const slugs = Array.isArray(sedeSlugs) ? sedeSlugs : [sedeSlugs];

        if (slugs.length === 0) {
            return { success: false, error: 'Debes seleccionar al menos una sede' };
        }

        const allowedRoles = callerRole === 'SUPER_ADMIN'
            ? ['OPERATOR', 'SEDE_ADMIN', 'SUPER_ADMIN']
            : ['OPERATOR', 'SEDE_ADMIN'];

        if (!allowedRoles.includes(role)) {
            return { success: false, error: 'No tienes permiso para asignar este rol' };
        }

        // Get all requested tenants
        const { rows: tenantRows } = await masterPool.query(
            'SELECT id, name, slug, whatsapp_provider FROM tenants WHERE slug = ANY($1) AND is_active = TRUE', [slugs]
        );
        
        if (tenantRows.length === 0) return { success: false, error: 'Sede(s) no encontrada(s)' };

        // Verify permissions for each tenant if SEDE_ADMIN
        if (callerRole === 'SEDE_ADMIN') {
            const { rows: allowedAssociations } = await masterPool.query(
                'SELECT tenant_id FROM user_tenants WHERE user_id = $1', [callerUserId]
            );
            const allowedTenantIds = new Set(allowedAssociations.map(a => a.tenant_id));
            
            for (const tenant of tenantRows) {
                if (!allowedTenantIds.has(tenant.id)) {
                    return { success: false, error: `No tienes permiso para crear usuarios en la sede: ${tenant.name}`, code: 403 };
                }
            }
        }

        const { rows: existing } = await masterPool.query('SELECT id FROM users WHERE username = $1', [username]);
        if (existing.length > 0) return { success: false, error: 'El nombre de usuario ya existe' };

        const strength = validatePasswordStrength(password, username);
        if (!strength.valid) {
            return { success: false, error: strength.error };
        }

        const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
        const client = await masterPool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `INSERT INTO users (username, password_hash, full_name, email, role) 
                 VALUES ($1, $2, $3, $4, $5) 
                 RETURNING id, username, full_name as name, email, role, is_active`,
                [username, passwordHash, name, email || null, role]
            );
            const newUser = rows[0];

            // Assign to all selected tenants
            for (const tenant of tenantRows) {
                await client.query('INSERT INTO user_tenants (user_id, tenant_id) VALUES ($1, $2)', [newUser.id, tenant.id]);
            }

            await client.query('COMMIT');
            return { success: true, user: { ...newUser, sedes: tenantRows } };
        } catch (err) {
            await client.query('ROLLBACK');
            console.error('❌ createUserForSede error:', err);
            return { success: false, error: 'Error al crear usuario' };
        } finally {
            client.release();
        }
    }

    /** Reset password for a user (admin action) */
    async resetUserPassword(userId, newPassword, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;
        const { rows: targetRows } = await masterPool.query(
            'SELECT id, username, role FROM users WHERE id = $1',
            [userId]
        );
        if (targetRows.length === 0) {
            return { success: false, error: 'Usuario no encontrado', code: 404 };
        }
        const target = targetRows[0];

        if (callerRole === 'SEDE_ADMIN') {
            if (target.role === 'SUPER_ADMIN') {
                return { success: false, error: 'No tienes permiso para cambiar la clave de un SUPER_ADMIN', code: 403 };
            }
            if (parseInt(userId) !== parseInt(callerUserId)) {
                const { rows } = await masterPool.query(`
                    SELECT 1 FROM user_tenants ut1
                    JOIN user_tenants ut2 ON ut1.tenant_id = ut2.tenant_id
                    WHERE ut1.user_id = $1 AND ut2.user_id = $2
                `, [callerUserId, userId]);
                if (rows.length === 0) {
                    return { success: false, error: 'Sin permiso para modificar este usuario', code: 403 };
                }
            }
        }

        const strength = validatePasswordStrength(newPassword, target.username);
        if (!strength.valid) {
            return { success: false, error: strength.error, code: 400 };
        }

        const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
        await masterPool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
        return { success: true };
    }

    /** Toggle active status */
    async updateUserStatus(userId, isActive, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;

        if (parseInt(userId) === parseInt(callerUserId)) {
            return { success: false, error: 'No puedes desactivarte a ti mismo' };
        }

        if (callerRole === 'SEDE_ADMIN') {
            const { rows: targetRows } = await masterPool.query('SELECT role FROM users WHERE id = $1', [userId]);
            if (targetRows[0]?.role === 'SUPER_ADMIN') {
                return { success: false, error: 'Sin permiso para modificar un SUPER_ADMIN', code: 403 };
            }
            const { rows } = await masterPool.query(`
                SELECT 1 FROM user_tenants ut1
                JOIN user_tenants ut2 ON ut1.tenant_id = ut2.tenant_id
                WHERE ut1.user_id = $1 AND ut2.user_id = $2
            `, [callerUserId, userId]);
            if (rows.length === 0) return { success: false, error: 'Sin permiso para modificar este usuario', code: 403 };
        }

        await masterPool.query('UPDATE users SET is_active = $1 WHERE id = $2', [isActive, userId]);
        return { success: true };
    }

    /** Hard delete user */
    async deleteUser(userId, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;

        if (parseInt(userId) === parseInt(callerUserId)) {
            return { success: false, error: 'No puedes eliminarte a ti mismo' };
        }

        if (callerRole === 'SEDE_ADMIN') {
            const { rows: targetRows } = await masterPool.query('SELECT role FROM users WHERE id = $1', [userId]);
            if (targetRows[0]?.role === 'SUPER_ADMIN') {
                return { success: false, error: 'Sin permiso para eliminar un SUPER_ADMIN', code: 403 };
            }
            const { rows } = await masterPool.query(`
                SELECT 1 FROM user_tenants ut1
                JOIN user_tenants ut2 ON ut1.tenant_id = ut2.tenant_id
                WHERE ut1.user_id = $1 AND ut2.user_id = $2
            `, [callerUserId, userId]);
            if (rows.length === 0) return { success: false, error: 'Sin permiso para eliminar este usuario', code: 403 };
        }

        const client = await masterPool.connect();
        try {
            await client.query('BEGIN');
            await client.query('DELETE FROM user_tenants WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM users WHERE id = $1', [userId]);
            await client.query('COMMIT');
            return { success: true };
        } catch (err) {
            await client.query('ROLLBACK');
            console.error('❌ deleteUser error:', err);
            return { success: false, error: 'Error al eliminar usuario' };
        } finally {
            client.release();
        }
    }

    /** Update granular module permissions for a user */
    async updateUserPermissions(userId, permissions, callerRole, callerUserId) {
        const masterPool = dbManager.masterPool;
        await ensurePermissionsColumn();

        if (callerRole === 'SEDE_ADMIN') {
            const { rows: targetRows } = await masterPool.query('SELECT role FROM users WHERE id = $1', [userId]);
            if (targetRows[0]?.role === 'SUPER_ADMIN') {
                return { success: false, error: 'Sin permiso para modificar a un SUPER_ADMIN', code: 403 };
            }
            const { rows } = await masterPool.query(`
                SELECT 1 FROM user_tenants ut1
                JOIN user_tenants ut2 ON ut1.tenant_id = ut2.tenant_id
                WHERE ut1.user_id = $1 AND ut2.user_id = $2
            `, [callerUserId, userId]);
            if (rows.length === 0) return { success: false, error: 'Sin permiso para modificar este usuario', code: 403 };
        }

        const sanitized = {};
        for (const k of PERMISSION_KEYS) {
            if (typeof permissions?.[k] === 'boolean') {
                sanitized[k] = permissions[k];
            }
        }

        const { rows } = await masterPool.query(
            `UPDATE users SET permissions = $1::jsonb WHERE id = $2 RETURNING id, username, full_name as name, role, permissions`,
            [JSON.stringify(sanitized), userId]
        );
        if (!rows[0]) return { success: false, error: 'Usuario no encontrado', code: 404 };
        return { success: true, user: { ...rows[0], permissions: getEffectivePermissions(rows[0]) } };
    }

    /** Get all active tenants (for admin dropdowns) */
    async getAllTenants() {
        const masterPool = dbManager.masterPool;
        const { rows } = await masterPool.query(
            `SELECT id, name, slug, whatsapp_provider, evolution_instance, is_active FROM tenants 
             ORDER BY CASE WHEN slug = 'cali' THEN 0 WHEN slug NOT LIKE '%marketing%' THEN 1 ELSE 2 END, name`
        );
        return rows;
    }
}

module.exports = new AuthService();
