/**
 * Authentication Routes
 * Handles login, logout, and user info
 */
const express = require('express');
const router = express.Router();
const { asyncHandler, AppError } = require('../middleware/errorHandler');
const authService = require('../services/authService');

// In-memory brute-force protection for login
const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function getLoginRateKey(req, username) {
    const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    return `${ip}:${String(username || '').toLowerCase()}`;
}

function checkLoginRateLimit(key) {
    const entry = loginAttempts.get(key);
    if (!entry) return;
    if (Date.now() > entry.resetAt) {
        loginAttempts.delete(key);
        return;
    }
    if (entry.count >= MAX_LOGIN_ATTEMPTS) {
        throw new AppError('Demasiados intentos fallidos. Intenta nuevamente en 15 minutos.', 429);
    }
}

function recordFailedLogin(key) {
    const now = Date.now();
    const entry = loginAttempts.get(key);
    if (!entry || now > entry.resetAt) {
        loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    } else {
        entry.count += 1;
    }
}

function requireBearerUser(req) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new AppError('Token no proporcionado', 401);
    }
    const decoded = authService.verifyToken(authHeader.substring(7));
    if (!decoded) {
        throw new AppError('Token inválido o expirado', 401);
    }
    return decoded;
}

/**
 * POST /api/auth/login
 * Login with username and password
 */
router.post('/login', asyncHandler(async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        throw new AppError('Usuario y contraseña son requeridos', 400);
    }

    const rateKey = getLoginRateKey(req, username);
    checkLoginRateLimit(rateKey);

    const result = await authService.login(username, password);

    if (!result.success) {
        recordFailedLogin(rateKey);
        throw new AppError(result.error, 401);
    }

    loginAttempts.delete(rateKey);
    console.log(`✅ Agent logged in: ${username}`);

    res.json({
        success: true,
        token: result.token,
        user: result.user
    });
}));

/**
 * POST /api/auth/register
 * Register new agent (admin only)
 */
router.post('/register', asyncHandler(async (req, res) => {
    const caller = requireBearerUser(req);
    if (!['SUPER_ADMIN', 'SEDE_ADMIN'].includes(caller.role)) {
        throw new AppError('Sin permisos para registrar usuarios', 403);
    }

    const { username, password, name, email } = req.body;

    if (!username || !password || !name) {
        throw new AppError('Usuario, contraseña y nombre son requeridos', 400);
    }

    const result = await authService.register(username, password, name, email);

    if (!result.success) {
        throw new AppError(result.error, 400);
    }

    res.status(201).json({
        success: true,
        message: 'Usuario creado exitosamente',
        user: result.user
    });
}));

/**
 * GET /api/auth/me
 * Get current user info (requires token in header)
 */
router.get('/me', asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new AppError('Token no proporcionado', 401);
    }

    const token = authHeader.substring(7);
    const decoded = authService.verifyToken(token);

    if (!decoded) {
        throw new AppError('Token inválido o expirado', 401);
    }

    const agent = await authService.getAgentById(decoded.id);

    if (!agent) {
        throw new AppError('Usuario no encontrado', 404);
    }

    res.json({
        success: true,
        user: agent
    });
}));

/**
 * GET /api/auth/agents
 * Get all agents (for admin purposes)
 */
router.get('/agents', asyncHandler(async (req, res) => {
    requireBearerUser(req);
    const agents = await authService.getAllAgents();
    res.json(agents);
}));

/**
 * POST /api/auth/logout
 * Logout (client-side token removal, this is just for logging)
 */
router.post('/logout', asyncHandler(async (req, res) => {
    // JWT is stateless, so logout is handled client-side
    // This endpoint is for logging purposes
    console.log('👋 Agent logged out');
    res.json({ success: true, message: 'Sesión cerrada' });
}));

/**
 * PUT /api/auth/profile
 * Update current user profile / password
 */
router.put('/profile', asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new AppError('Token no proporcionado', 401);
    }

    const token = authHeader.substring(7);
    const decoded = authService.verifyToken(token);

    if (!decoded) {
        throw new AppError('Token inválido o expirado', 401);
    }

    const { name, email, password, currentPassword } = req.body;
    const result = await authService.updateAgent(decoded.id, { name, email, password, currentPassword });

    if (!result.success) {
        throw new AppError(result.error || 'Error al actualizar perfil', 400);
    }

    const updatedAgent = await authService.getAgentById(decoded.id);

    res.json({ success: true, message: 'Perfil actualizado exitosamente', user: updatedAgent });
}));

module.exports = router;
