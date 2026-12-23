/**
 * Message Routes
 * OPTIMIZED: Uses Socket.IO rooms for targeted delivery
 */
const express = require('express');
const router = express.Router();
const { asyncHandler, AppError } = require('../middleware/errorHandler');
const { upload, getMediaType, getUploadUrl, getUploadUrlFromFile } = require('../middleware/upload');
const messageService = require('../services/messageService');
const optimizeMedia = require('../middleware/optimizeMedia');
const conversationService = require('../services/conversationService');

const n8nService = require('../services/n8nService');
const evolutionService = require('../services/whatsappFactory');
const tiktokService = require('../services/tiktokService');
const instagramService = require('../services/instagramService');
const { normalizePhone, getPureDigits } = require('../utils/phoneUtils');
const { config } = require('../config/app');

const { requireApiKey } = require('../middleware/apiKeyAuth');

const { tenantContext } = require('../utils/tenantContext');

/**
 * Multer (stream-based) can lose AsyncLocalStorage context during multipart parsing.
 * This middleware re-establishes the tenant context after Multer runs,
 * using req.tenant and req.db set by tenantMiddleware (which survive on the request object).
 */
const restoreTenantContext = (req, res, next) => {
    const existing = tenantContext.getStore();
    if (!existing && req.tenant && req.db) {
        console.log(`🔄 [TenantContext] Restoring lost context for tenant: ${req.tenant.slug}`);
        tenantContext.run({ tenant: req.tenant, db: req.db }, next);
    } else {
        next();
    }
};

// Socket.IO instance (will be set from app.js)
let io = null;
const setSocketIO = (socketIO) => { io = socketIO; };

/**
 * Emit message to specific conversation room
 * Optimized for 2000+ conversations
 * MT-AWARE: Uses tenant-scoped rooms
 */
const emitToConversation = (phone, event, data) => {
    if (!io) return;

    // Get tenant from context
    const context = tenantContext.getStore();
    const tenantSlug = context?.tenant?.slug;

    if (!tenantSlug) {
        console.warn('⚠️ emitToConversation called without tenant context');
        return;
    }

    // Normalize phone to ensure delivery to both formats
    const dbPhone = normalizePhone(phone);
    const purePhone = getPureDigits(phone);

    // Emit to specific conversation room (tenant-scoped)
    io.to(`tenant:${tenantSlug}:conversation:${purePhone}`).emit(event, data);

    const isAgent = (data.sender_type || data.sender) === 'agent';

    // Emit to tenant-specific conversations list room
    io.to(`tenant:${tenantSlug}:conversations:list`).emit('conversation-updated', {
        phone: dbPhone,
        lastMessage: data.message,
        timestamp: data.timestamp || new Date().toISOString(),
        contact_name: data.contact_name,
        unread: isAgent ? 0 : 1,
        sender_type: data.sender_type || 'agent'
    });
};

// Send text message
router.post('/send-message', requireApiKey, asyncHandler(async (req, res) => {
    const { phone, name, message, temp_id, agentId, agentName, agent_id, agent_name, reply_to } = req.body;

    // Normalize agent params (frontend might send agentId or agent_id)
    const finalAgentId = agentId || agent_id;
    const finalAgentName = agentName || agent_name;

    console.log('📥 RAW BODY received:', JSON.stringify(req.body, null, 2));

    let normalizedPhone = normalizePhone(phone);
    if (String(normalizedPhone).includes('@lid')) {
        try {
            const resolved = await evolutionService.checkNumber(normalizedPhone);
            if (resolved && resolved.exists && resolved.jid && resolved.jid.includes('@s.whatsapp.net')) {
                const realPhone = normalizePhone(resolved.jid);
                if (realPhone && realPhone !== normalizedPhone) {
                    console.log(`🔄 [MESSAGES] Resolviendo y fusionando LID ${normalizedPhone} -> ${realPhone}`);
                    const context = tenantContext.getStore();
                    const tenantDb = context?.db;
                    if (tenantDb) {
                        await tenantDb.query(`
                            INSERT INTO conversations (phone, contact_name, status, conversation_state, ai_enabled, updated_at)
                            SELECT $1, contact_name, status, conversation_state, ai_enabled, NOW()
                            FROM conversations WHERE phone = $2
                            ON CONFLICT (phone) DO UPDATE SET updated_at = NOW()
                        `, [realPhone, normalizedPhone]).catch(() => {});

                        await tenantDb.query('UPDATE messages SET conversation_phone = $1 WHERE conversation_phone = $2', [realPhone, normalizedPhone]).catch(() => {});
                        await tenantDb.query('DELETE FROM conversations WHERE phone = $1', [normalizedPhone]).catch(() => {});
                    }
                    normalizedPhone = realPhone;
                }
            }
        } catch (lidErr) {
            console.warn('⚠️ Error resolviendo LID en send-message:', lidErr.message);
        }
    }


    console.log(`📤 Processed phone for sending: ${normalizedPhone} (was: ${phone})`);

    // Ensure conversation exists to avoid FK error
    await conversationService.upsert(normalizedPhone, name, normalizedPhone.startsWith('instagram_') ? 'instagram' : undefined);

    // Fetch quoted message data if reply_to is present
    let replyToData = null;
    if (reply_to) {
        const quotedMsg = await messageService.getById(reply_to);
        if (quotedMsg) {
            replyToData = {
                id: quotedMsg.whatsapp_id || quotedMsg.id,
                text: quotedMsg.text_content,
                sender: quotedMsg.sender_name || (quotedMsg.sender === 'agent' ? finalAgentName : 'Cliente')
            };
        }
    }

    // Save message to database using normalized phone
    const savedMessage = await messageService.create({
        phone: normalizedPhone,
        sender: 'agent',
        text: message,
        status: 'sending',
        // Use ISO string for consistent parsing
        timestamp: new Date().toISOString(),
        agentId: finalAgentId,
        agentName: finalAgentName,
        senderName: finalAgentName,
        replyToId: replyToData?.id,
        replyToText: replyToData?.text,
        replyToSender: replyToData?.sender,
        tempId: temp_id
    });

    // Update conversation
    await conversationService.updateLastMessage(normalizedPhone, message, true);
    await conversationService.markAsRead(normalizedPhone);

    // Send Message Logic — routes through whatsappFactory (auto-selects Evolution or Official API per tenant)
    let sendResult;
    const context = tenantContext.getStore();
    const tenant = context?.tenant;
    const isOfficialProvider = tenant?.whatsapp_provider === 'official';
    const hasEvolutionUrl = !!config.evolutionApiUrl;
    
    console.log(`📤 [SEND MESSAGE] Route called. Phone: ${normalizedPhone}, Sede: ${tenant?.slug}, Provider: ${tenant?.whatsapp_provider}, Evolution Instance: ${tenant?.evolution_instance}`);

    if (normalizedPhone.startsWith('tiktok_')) {
        const ttResult = await tiktokService.sendMessage(normalizedPhone, message);
        sendResult = { sent: ttResult.success, platform: 'tiktok', ...ttResult };
    } else if (normalizedPhone.startsWith('instagram_')) {
        const igResult = await instagramService.sendMessage(normalizedPhone, message);
        sendResult = { sent: igResult.success, platform: 'instagram', ...igResult };
    } else if (isOfficialProvider || hasEvolutionUrl) {
        // Factory auto-routes to the correct provider
        const result = await evolutionService.sendText(normalizedPhone, message, replyToData?.id || null);
        sendResult = { sent: result.success, platform: isOfficialProvider ? 'official' : 'evolution', ...result };
    } else {
        const result = await n8nService.sendMessage({
            phone: normalizedPhone,
            name,
            message,
            tempId: temp_id,
            agentId: finalAgentId,
            agentName: finalAgentName
        });
        sendResult = { sent: result.sent, platform: 'n8n', ...result };
    }


    // UPDATE STATUS IN DB after successful send
    if (sendResult.sent) {
        // Extract WhatsApp ID if available (Evolution v2 or Meta Official API)
        let whatsappId = null;
        if (sendResult.platform === 'tiktok') {
            whatsappId = sendResult.messageId || `tt_${Date.now()}`;
        } else if (sendResult.platform === 'instagram') {
            whatsappId = sendResult.messageId || `ig_${Date.now()}`;
        } else if (sendResult.platform === 'evolution' && sendResult.data) {
            if (sendResult.data.key && sendResult.data.key.id) {
                whatsappId = sendResult.data.key.id;
            }
        } else if (sendResult.platform === 'official' && sendResult.data) {
            if (sendResult.data.messages && sendResult.data.messages[0] && sendResult.data.messages[0].id) {
                whatsappId = sendResult.data.messages[0].id;
            }
        }

        const initialStatus = 'sent';

        if (whatsappId) {
            console.log(`✅ Updating message ${savedMessage.id} with WhatsApp ID: ${whatsappId}`);
            await messageService.updateWhatsappId(savedMessage.id, whatsappId, initialStatus);
            savedMessage.whatsapp_id = whatsappId;
            savedMessage.status = initialStatus;
        } else {
            await messageService.updateStatus(savedMessage.id, initialStatus);
            savedMessage.status = initialStatus;
        }
    } else {
        await messageService.updateStatus(savedMessage.id, 'failed');
        savedMessage.status = 'failed';
    }

    emitToConversation(normalizedPhone, 'agent-message', {
        whatsapp_id: savedMessage.whatsapp_id || savedMessage.id, // Use actual WA ID if available
        phone: normalizedPhone,
        message,
        sender: 'agent', // Added for consistency
        sender_type: 'agent',
        timestamp: savedMessage.timestamp,
        agent_id: finalAgentId,
        agent_name: finalAgentName,
        sender_name: finalAgentName,
        status: savedMessage.status,
        replyTo: replyToData,
        temp_id: temp_id
    });

    res.json({
        success: true,
        message: 'Mensaje enviado',
        result: sendResult,
        newMessage: {
            ...savedMessage,
            replyTo: replyToData || null
        }
    });
}));



// Send file
router.post('/send-file', requireApiKey, upload.single('file'), restoreTenantContext, optimizeMedia, asyncHandler(async (req, res) => {
    const { phone, name, caption, agent_id, agent_name, temp_id, reply_to } = req.body;
    const file = req.file;

    if (!file) {
        throw new AppError('No se recibió ningún archivo', 400);
    }

    if (!phone) {
        throw new AppError('Falta el número de teléfono', 400);
    }

    console.log(`📎 File received: ${file.originalname} for ${phone} by ${agent_name}`);

    // Final URL — derived from actual path where Multer saved the file (reliable for multi-tenant)
    const fileUrl = getUploadUrlFromFile(file) || getUploadUrl(file.filename, req);
    const mediaType = getMediaType(file.mimetype);

    // Ensure conversation exists to avoid FK error
    const normalizedPhone = normalizePhone(phone);
    await conversationService.upsert(normalizedPhone, name, normalizedPhone.startsWith('instagram_') ? 'instagram' : undefined);


    // Fetch quoted message data if reply_to is present
    let replyToData = null;
    if (reply_to) {
        const quotedMsg = await messageService.getById(reply_to);
        if (quotedMsg) {
            replyToData = {
                id: quotedMsg.whatsapp_id || quotedMsg.id,
                text: quotedMsg.text_content,
                sender: quotedMsg.sender_name || (quotedMsg.sender === 'agent' ? agent_name : 'Cliente')
            };
        }
    }

    // Save message to database
    const savedMessage = await messageService.create({
        phone,
        sender: 'agent',
        text: (mediaType === 'image' || mediaType === 'video' || mediaType === 'audio') ? (caption || null) : (caption || file.originalname),
        mediaType,
        mediaUrl: fileUrl,
        status: 'sending',
        agentId: agent_id,     // Note: FormData sends strings
        agentName: agent_name,
        senderName: agent_name,
        timestamp: new Date().toISOString(),
        replyToId: replyToData?.id,
        replyToText: replyToData?.text,
        replyToSender: replyToData?.sender,
        tempId: temp_id
    });

    // create() returns only database identifiers; include media in the response
    // and socket payload, then clear it below if Instagram rejects the image.
    savedMessage.media_type = mediaType;
    savedMessage.media_url = fileUrl;

    // Update conversation
    await conversationService.updateLastMessage(phone, caption || `📎 ${file.originalname}`, true);
    await conversationService.markAsRead(phone);

    // Send Media Logic — routes through whatsappFactory (auto-selects Evolution or Official API per tenant)
    let sendResult = { sent: false };

    const mediaContext = tenantContext.getStore();
    const mediaTenant = mediaContext?.tenant;
    const isOfficialMediaProvider = mediaTenant?.whatsapp_provider === 'official';
    const hasEvolutionUrlMedia = !!config.evolutionApiUrl;

    if (normalizedPhone.startsWith('instagram_')) {
        let textResult = null;
        let imageResult = null;
        let imageError = null;

        // Instagram quick replies may include both text and an image. Send the
        // text independently so the reply is still delivered if media fails.
        if (caption?.trim()) {
            try {
                textResult = await instagramService.sendMessage(normalizedPhone, caption.trim());
            } catch (error) {
                await messageService.updateStatus(savedMessage.id, 'failed');
                throw new AppError(error.response?.data?.error?.message || 'No se pudo enviar la respuesta a Instagram.', 502);
            }
        }
        if (mediaType === 'image') {
            try {
                imageResult = await instagramService.sendImage(normalizedPhone, fileUrl);
            } catch (error) {
                imageError = error;
                console.warn(`[Instagram] Image send failed for ${normalizedPhone}: ${error.message}`);
            }
        } else {
            imageError = new Error('Instagram solo admite imágenes desde este envío rápido.');
        }

        sendResult = {
            sent: Boolean(textResult?.success || imageResult?.success),
            platform: 'instagram',
            messageId: imageResult?.messageId || textResult?.messageId || null,
            imageSent: Boolean(imageResult?.success),
            imageError: imageError?.message || null
        };

        // If the image failed but its caption was delivered, keep the local
        // conversation consistent with what Instagram actually received.
        if (textResult?.success && !imageResult?.success && mediaContext?.db) {
            try {
                await mediaContext.db.query('UPDATE messages SET media_url = NULL, media_type = NULL WHERE id = $1', [savedMessage.id]);
                savedMessage.media_url = null;
                savedMessage.media_type = null;
            } catch (dbError) {
                console.warn(`[Instagram] Could not clear failed image from local message ${savedMessage.id}: ${dbError.message}`);
            }
        }
    } else if (isOfficialMediaProvider || hasEvolutionUrlMedia) {
        // Factory auto-routes to the correct provider
        const result = await evolutionService.sendMedia(normalizedPhone, fileUrl, mediaType, caption || '', file.originalname, replyToData?.id || null);
        sendResult = { sent: result && result.success, platform: isOfficialMediaProvider ? 'official' : 'evolution', ...result };
    } else {
        const result = await n8nService.sendMessage({
            phone,
            name,
            message: caption || '',
            mediaType,
            mediaUrl: fileUrl,
            fileName: file.originalname
        });
        sendResult = { sent: result && result.sent, platform: 'n8n', ...result };
    }

    // UPDATE STATUS IN DB after successful send
    if (sendResult.sent) {
        // Extract WhatsApp ID if available (Evolution v2 or Meta Official API)
        let whatsappId = null;
        if (sendResult.platform === 'evolution' && sendResult.data) {
            if (sendResult.data.key && sendResult.data.key.id) {
                whatsappId = sendResult.data.key.id;
            }
        } else if (sendResult.platform === 'official' && sendResult.data) {
            if (sendResult.data.messages && sendResult.data.messages[0] && sendResult.data.messages[0].id) {
                whatsappId = sendResult.data.messages[0].id;
            }
        } else if (sendResult.platform === 'instagram') {
            whatsappId = sendResult.messageId || null;
        }

        const initialStatus = 'sent';

        if (whatsappId) {
            console.log(`✅ Updating message ${savedMessage.id} with WhatsApp ID: ${whatsappId}`);
            await messageService.updateWhatsappId(savedMessage.id, whatsappId, initialStatus);
            savedMessage.whatsapp_id = whatsappId;
            savedMessage.status = initialStatus;
        } else {
            await messageService.updateStatus(savedMessage.id, initialStatus);
            savedMessage.status = initialStatus;
        }
    } else {
        await messageService.updateStatus(savedMessage.id, 'failed');
        savedMessage.status = 'failed';
    }

    if (sendResult.platform === 'instagram' && !sendResult.sent) {
        throw new AppError(sendResult.imageError || 'No se pudo enviar el archivo a Instagram.', 502);
    }

    // Emit to frontend (OPTIMIZED: uses rooms)
    emitToConversation(normalizedPhone, 'agent-message', {
        whatsapp_id: savedMessage.whatsapp_id || savedMessage.id,
        phone: normalizedPhone,

        message: (mediaType === 'image' || mediaType === 'video' || mediaType === 'audio') ? (caption || null) : (caption || file.originalname),
        media_type: savedMessage.media_type,
        media_url: savedMessage.media_url,
        sender: 'agent', // Added for consistency
        sender_type: 'agent',
        timestamp: savedMessage.timestamp,
        agent_id,
        agent_name,
        sender_name: agent_name,
        status: savedMessage.status,
        temp_id: temp_id, // Emitting back the temp_id so frontend can match
        replyTo: replyToData
    });

    res.json({
        success: true,
        message: 'Archivo enviado',
        result: sendResult,
        file: {
            name: file.originalname,
            url: fileUrl,
            type: mediaType,
            size: file.size
        },
        newMessage: savedMessage
    });
}));

// Basic upload endpoint (just saves file and returns URL)
router.post('/upload', upload.single('file'), restoreTenantContext, optimizeMedia, asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) throw new AppError('No se recibió ningún archivo', 400);

    let fileUrl = getUploadUrl(file.filename, req);

    // Si se especifica un folder en el query (ej: folder=bulk)
    if (req.query.folder === 'bulk') {
        const { tenantContext: ctx } = require('../utils/tenantContext');
        const context = ctx.getStore();
        const tenantSlug = context?.tenant?.slug;

        // Use an absolute path for bulk within the current upload directory
        const currentDir = path.dirname(file.path);
        const bulkDir = path.join(currentDir, 'bulk');

        if (!fs.existsSync(bulkDir)) {
            fs.mkdirSync(bulkDir, { recursive: true });
        }

        const newPath = path.join(bulkDir, file.filename);
        try {
            fs.renameSync(file.path, newPath);
            fileUrl = tenantSlug
                ? `${config.publicUrl}/uploads/${tenantSlug}/bulk/${file.filename}`
                : `${config.publicUrl}/uploads/bulk/${file.filename}`;
        } catch (renameErr) {
            console.error('â Œ Error renaming to bulk:', renameErr.message);
            // Fallback to original URL if rename fails
        }
    }

    const mediaType = getMediaType(file.mimetype);

    res.json({
        success: true,
        file: {
            name: file.originalname,
            url: fileUrl,
            type: mediaType,
            size: file.size
        }
    });
}));

const fs = require('fs');
const path = require('path');

// Get all uploaded files
router.get('/upload/files', requireApiKey, asyncHandler(async (req, res) => {
    let uploadDir = config.uploadDir;

    if (req.query.folder === 'bulk') {
        uploadDir = path.join(config.uploadDir, 'bulk');
    }

    if (!fs.existsSync(uploadDir)) {
        return res.json({ success: true, files: [] });
    }

    const files = fs.readdirSync(uploadDir);
    const fileList = files.map(filename => {
        const filePath = path.join(uploadDir, filename);
        const stats = fs.statSync(filePath);

        // Skip directories
        if (stats.isDirectory()) return null;

        let fileType = 'document';
        const ext = path.extname(filename).toLowerCase();
        if (['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext)) fileType = 'image';
        else if (['.mp4', '.webm', '.ogg'].includes(ext)) fileType = 'video';
        else if (['.mp3', '.wav', '.ogg'].includes(ext)) fileType = 'audio';

        const fileUrlPath = req.query.folder === 'bulk' ? `uploads/bulk/${filename}` : `uploads/${filename}`;

        return {
            name: filename,
            url: `${config.publicUrl}/${fileUrlPath}`,
            type: fileType,
            size: stats.size,
            createdAt: stats.birthtime
        };
    }).filter(f => f !== null).sort((a, b) => b.createdAt - a.createdAt); // Newest first

    res.json({ success: true, files: fileList });
}));

// Delete an uploaded file
router.delete('/upload/files/:filename', requireApiKey, asyncHandler(async (req, res) => {
    const filename = req.params.filename;
    // Basic security to avoid directory traversal
    if (filename.includes('..') || filename.includes('/')) {
        throw new AppError('Nombre de archivo inválido', 400);
    }

    let filePath = path.join(config.uploadDir, filename);
    if (req.query.folder === 'bulk') {
        filePath = path.join(config.uploadDir, 'bulk', filename);
    }

    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        res.json({ success: true, message: 'Archivo eliminado' });
    } else {
        throw new AppError('Archivo no encontrado', 404);
    }
}));


// ==========================================
// BULK MESSAGE ENDPOINT - SCALABLE
// ==========================================
const bulkMessageService = require('../services/bulkMessageService');

/**
 * Send bulk messages with progress tracking
 * POST /api/bulk-send
 * Body: { recipients: [{phone, name}], message, mediaUrl?, mediaType? }
 */
router.post('/bulk-send', requireApiKey, asyncHandler(async (req, res) => {
    const { recipients, message, mediaUrl, mediaType, agentId, agentName, agent_id, agent_name } = req.body;

    // Normalize agent params
    const finalAgentId = agentId || agent_id;
    const finalAgentName = agentName || agent_name;

    if ((!recipients || !Array.isArray(recipients) || recipients.length === 0) && !req.body.filters) {
        throw new AppError('Se requiere un array de destinatarios o filtros de búsqueda', 400);
    }

    if (!message && (!mediaUrl || (Array.isArray(mediaUrl) && mediaUrl.length === 0))) {
        throw new AppError('Se requiere un mensaje o archivo multimedia', 400);
    }

    // Generate unique batch ID
    const batchId = `bulk_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Determine final recipients
    let finalRecipients = recipients || [];

    // If filters are provided and no explicit recipients (or mixed), fetch from DB
    if (req.body.filters && (!recipients || recipients.length === 0)) {
        console.log('🔍 Fetching recipients from DB with filters:', req.body.filters);
        const dbRecipients = await conversationService.getRecipients(req.body.filters);
        finalRecipients = dbRecipients;
        console.log(`✅ Found ${finalRecipients.length} recipients from DB`);
    }

    if (finalRecipients.length === 0) {
        throw new AppError('No se encontraron destinatarios para los filtros seleccionados', 404);
    }

    console.log(`📤 Starting bulk send ${batchId}: ${finalRecipients.length} recipients by ${finalAgentName || 'unknown'}`);
    const context = tenantContext.getStore();

    // Send function for each recipient
    const sendFn = async ({ phone, name, message: msg, mediaUrl: media, mediaType: mType }) => {
        return tenantContext.run(context, async () => {
            // Normalize phone to match webhook logic (evolution.js)
            const normalizedPhone = normalizePhone(phone);

            // Normalize media and mType into an array of {url, type}
            const mediaItems = [];
            if (media) {
                if (Array.isArray(media)) {
                    media.forEach((url, index) => {
                        const type = Array.isArray(mType) ? (mType[index] || 'image') : (mType || 'image');
                        mediaItems.push({ url, type });
                    });
                } else if (typeof media === 'string') {
                    if (media.includes(',')) {
                        const urls = media.split(',').map(u => u.trim());
                        urls.forEach((url, index) => {
                            const type = Array.isArray(mType) ? (mType[index] || 'image') : (mType || 'image');
                            mediaItems.push({ url, type });
                        });
                    } else {
                        mediaItems.push({ url: media, type: mType || 'image' });
                    }
                }
            }

            // Determinar los mensajes a enviar
            const messagesToSend = [];
            if (mediaItems.length === 0) {
                messagesToSend.push({ text: msg || '', mediaUrl: null, mediaType: null, isMedia: false });
            } else {
                if (msg) {
                    messagesToSend.push({ text: msg, mediaUrl: null, mediaType: null, isMedia: false });
                }
                for (const item of mediaItems) {
                    messagesToSend.push({ text: '', mediaUrl: item.url, mediaType: item.type, isMedia: true });
                }
            }

            // Ensure conversation exists
            await conversationService.upsert(normalizedPhone, name);

            const savedMessages = [];

            // Save messages to database
            for (const m of messagesToSend) {
                const savedMessage = await messageService.create({
                    phone: normalizedPhone,
                    sender: 'agent',
                    text: m.text,
                    mediaType: m.mediaType,
                    mediaUrl: m.mediaUrl,
                    status: 'sending',
                    agentId: finalAgentId,
                    agentName: finalAgentName,
                    senderName: finalAgentName
                });
                savedMessages.push(savedMessage);
            }

            // Update conversation
            const hasMedia = mediaItems.length > 0;
            const lastMsgText = msg ? msg : (hasMedia ? '📎 Media' : '');
            await conversationService.updateLastMessage(normalizedPhone, lastMsgText, true);
            await conversationService.markAsRead(normalizedPhone);

            // Send Logic (Evolution > N8N)
            if (config.evolutionApiUrl) {
                for (let i = 0; i < messagesToSend.length; i++) {
                    const m = messagesToSend[i];
                    let result;
                    if (m.isMedia) {
                        result = await evolutionService.sendMedia(normalizedPhone, m.mediaUrl, m.mediaType, m.text, 'file');
                    } else {
                        result = await evolutionService.sendText(normalizedPhone, m.text);
                    }

                    if (!result.success) {
                        throw new Error(result.error?.message || 'Error en Evolution API');
                    }

                    // Add delay between multiple messages to maintain order
                    if (messagesToSend.length > 1 && i < messagesToSend.length - 1) {
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            } else {
                // Fallback to N8N
                for (let i = 0; i < messagesToSend.length; i++) {
                    const m = messagesToSend[i];
                    await n8nService.sendMessage({
                        phone: normalizedPhone,
                        name,
                        message: m.text,
                        mediaType: m.mediaType,
                        mediaUrl: m.mediaUrl,
                        agentId: finalAgentId,
                        agentName: finalAgentName
                    });

                    // Add delay between multiple messages to maintain order
                    if (messagesToSend.length > 1 && i < messagesToSend.length - 1) {
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }

            // Update status in DB after successful send
            for (const saved of savedMessages) {
                await messageService.updateStatus(saved.id, 'delivered');
            }

            // Emit to frontend (OPTIMIZED: uses rooms)
            // This ensures the sender sees the message immediately correctly
            if (io) {
                const tenantSlug = context?.tenant?.slug;
                
                for (let i = 0; i < messagesToSend.length; i++) {
                    const m = messagesToSend[i];
                    const saved = savedMessages[i];
                    const purePhone = getPureDigits(normalizedPhone);

                    if (tenantSlug) {
                        io.to(`tenant:${tenantSlug}:conversation:${purePhone}`).emit('agent-message', {
                            id: saved.id,
                            phone: normalizedPhone,
                            message: m.text || (m.isMedia ? 'Archivo enviado' : ''),
                            media_type: m.mediaType,
                            media_url: m.mediaUrl,
                            sender_type: 'agent',
                            timestamp: saved.timestamp,
                            agent_id: finalAgentId,
                            agent_name: finalAgentName,
                            sender_name: finalAgentName,
                            status: 'delivered'
                        });

                        // Also emit to global list
                        io.to(`tenant:${tenantSlug}`).emit('conversation-updated', {
                            phone: normalizedPhone,
                            lastMessage: lastMsgText,
                            timestamp: savedMessages[savedMessages.length - 1].timestamp,
                            unread: 0,
                            sender_type: 'agent'
                        });
                    }
                }
            }
        });
    };

    // Progress callback - emit via Socket.IO
    const onProgress = (progress) => {
        if (io) {
            io.emit('bulk-send-progress', progress);
        }
    };

    // Start processing in background (don't await)
    tenantContext.run(context, () => {
        bulkMessageService.processBulkSend({
            batchId,
            recipients: finalRecipients,
            message,
            mediaUrl,
            mediaType,
            sendFn,
            onProgress: (progress) => {
                tenantContext.run(context, () => {
                    onProgress(progress);
                });
            },
            onComplete: (result) => {
                tenantContext.run(context, () => {
                    if (io) {
                        io.emit('bulk-send-complete', result);
                    }
                    console.log(`✅ Bulk send complete: ${result.sent}/${result.total} sent`);
                });
            }
        }).catch(error => {
            tenantContext.run(context, () => {
                console.error('❌ Bulk send error:', error);
                if (io) {
                    io.emit('bulk-send-error', { batchId, error: error.message });
                }
            });
        });
    });

    // Respond immediately with batch ID
    res.json({
        success: true,
        batchId,
        message: `Iniciando envío masivo de ${finalRecipients.length} mensajes`,
        estimatedTime: Math.ceil(finalRecipients.length * 3.25) // Average of 1.5-5s per message
    });
}));

/**
 * Get active bulk sends
 * GET /api/bulk-send/active
 */
router.get('/bulk-send/active', requireApiKey, asyncHandler(async (req, res) => {
    const batches = bulkMessageService.getActiveBatches();
    res.json(batches);
}));

/**
 * Get bulk send status
 * GET /api/bulk-send/:batchId
 */
router.get('/bulk-send/:batchId', asyncHandler(async (req, res) => {
    const { batchId } = req.params;
    const status = bulkMessageService.getBatchStatus(batchId);

    if (!status) {
        throw new AppError('Batch no encontrado', 404);
    }

    res.json(status);
}));

/**
 * Cancel bulk send
 * POST /api/bulk-send/:batchId/cancel
 */
router.post('/bulk-send/:batchId/cancel', requireApiKey, asyncHandler(async (req, res) => {
    const { batchId } = req.params;
    const cancelled = bulkMessageService.cancelBatch(batchId);

    if (!cancelled) {
        throw new AppError('Batch no encontrado o ya finalizado', 404);
    }

    // Emit cancellation to frontend
    if (io) {
        io.emit('bulk-send-cancelled', { batchId });
    }

    res.json({ success: true, message: 'Envío masivo cancelado' });
}));


/**
 * Delete a message
 * DELETE /api/messages/:id
 */
/**
 * Add reaction to a message
 * POST /api/messages/:id/reaction
 */
router.post('/messages/:id/reaction', asyncHandler(async (req, res) => {
    console.log('🚀 [Reaction Route] Request Received');
    const { id } = req.params;
    const { reaction, phone } = req.body; // reaction: emoji or '', phone: conversation phone

    if (!phone) {
        throw new AppError('Phone is required', 400);
    }

    // Fetch the message to know who sent it
    const message = await messageService.getMessageById(id);
    let fromMe = false;
    let targetMessageId = id; // Default to provided ID

    if (message) {
        // If sender is 'agent', 'me', 'system', 'bot', or 'ai', then it is fromMe=true
        // If sender is 'user' or 'customer', then fromMe=false
        const outgoingSenders = ['agent', 'me', 'system', 'bot', 'ai'];
        fromMe = outgoingSenders.includes(message.sender);

        // CRITICAL FIX: Use the WhatsApp ID (key.id) for the API, not our local DB UUID
        if (message.whatsapp_id) {
            targetMessageId = message.whatsapp_id;
        }

        console.log(`🔍 Reaction context: Found msg. Sender: ${message.sender}, fromMe=${fromMe}, whatsapp_id=${targetMessageId}`);
    } else {
        console.warn(`⚠️ Reaction warning: Message ${id} not found in DB. Defaulting to fromMe=false`);
    }

    // 1. Send reaction — routes through whatsappFactory (auto-selects Evolution or Official API per tenant)
    let apiSuccess = false;
    const reactionCtx = tenantContext.getStore();
    const reactionTenant = reactionCtx?.tenant;
    const isOfficialReactionProvider = reactionTenant?.whatsapp_provider === 'official';
    const hasEvolutionUrlReaction = !!config.evolutionApiUrl;

    if (isOfficialReactionProvider || hasEvolutionUrlReaction) {
        console.log(`🔌 [Reaction] Using ${isOfficialReactionProvider ? 'Official API' : 'Evolution API'} for tenant ${reactionTenant?.slug}`);
        const result = await evolutionService.sendReaction(phone, targetMessageId, reaction, fromMe);
        apiSuccess = result.success;
    } else {
        console.warn('[Reaction] No WhatsApp provider configured for this tenant — skipping external reaction');
    }

    // 2. Persist in DB
    const persisted = await messageService.addReaction(id, reaction);

    // 3. Emit event
    if (io) {
        io.emit('message-reaction', {
            id,
            reaction,
            phone,
            by: 'me'
        });
    }

    res.json({
        success: true,
        persisted,
        apiSuccess,
        message: 'Reaction processed',
        debug: {
            originalId: id,
            targetMessageId,
            fromMe,
            sender: message ? message.sender : 'unknown',
            evolutionUrl: config.evolutionApiUrl,
            foundInDb: !!message
        }
    });
}));

router.delete('/messages/:id', asyncHandler(async (req, res) => {
    const { id } = req.params;

    // Check if message exists and get details
    const message = await messageService.getMessageById(id);

    if (!message) {
        throw new AppError('Mensaje no encontrado', 404);
    }

    // 1. Delete from WhatsApp (Evolution ID)
    let apiDeleted = false;
    if (config.evolutionApiUrl) {
        // Only attempt to delete from WA if we have a valid whatsapp_id
        if (message.whatsapp_id) {
            const outgoingSenders = ['agent', 'me', 'system', 'bot', 'ai'];
            const fromMe = outgoingSenders.includes(message.sender);

            // Phone is needed for JID construction
            const result = await evolutionService.deleteMessage(message.conversation_phone, message.whatsapp_id, fromMe);
            apiDeleted = result.success;
        } else {
            console.warn('⚠️ Cannot delete from WA: Missing whatsapp_id for message', id);
        }
    }

    // 2. Delete from DB
    const deleted = await messageService.deleteMessage(id);

    if (deleted) {
        // Emit deletion event to frontend
        if (io) {
            // Emit update instead of delete so frontend shows the "deleted" placeholder
            io.emit('message-updated', {
                id, // DB ID
                whatsapp_id: message.whatsapp_id, // WA ID (IMPORTANT for frontend matching)
                status: 'deleted',
                text: '🚫 Mensaje eliminado',
                media_url: null,
                media_type: null,
                phone: message.conversation_phone
            });
        }

        res.json({
            success: true,
            message: 'Mensaje eliminado',
            apiDeleted
        });
    } else {
        throw new AppError('Error al eliminar mensaje de la base de datos', 500);
    }
}));

// Edit message (only outgoing typically)
router.put('/messages/:id', asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { text } = req.body;

    if (!text) {
        throw new AppError('El texto es requerido para editar', 400);
    }

    // Check if message exists and get details
    const message = await messageService.getMessageById(id);

    if (!message) {
        throw new AppError('Mensaje no encontrado', 404);
    }

    const outgoingSenders = ['agent', 'me', 'system', 'bot', 'ai'];
    const fromMe = outgoingSenders.includes(message.sender);

    if (!fromMe) {
        throw new AppError('Solo puedes editar mensajes enviados por ti', 403);
    }

    // 1. Update in WhatsApp (Evolution ID)
    let apiEdited = false;
    if (config.evolutionApiUrl) {
        if (message.whatsapp_id) {
            console.log(`📝 [Edit] Attempting to edit WhatsApp message ${message.whatsapp_id} for ${message.conversation_phone}`);
            console.log(`   New text: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`);

            const result = await evolutionService.updateMessage(message.conversation_phone, message.whatsapp_id, text, fromMe);
            if (!result.success) {
                const errorMsg = result.error?.response?.message || result.error?.message || 'Error desconocido';
                console.error(`❌ [Edit] Evolution API update failed:`, result.error);
                throw new AppError('No se pudo editar el mensaje en WhatsApp: ' + errorMsg, 400);
            }
            console.log(`✅ [Edit] WhatsApp message ${message.whatsapp_id} updated successfully`);
            apiEdited = true;
        } else {
            console.warn('⚠️ [Edit] Cannot edit in WA: Missing whatsapp_id for message', id);
        }
    }

    // 2. Update in DB
    const edited = await messageService.updateMessageText(id, text);

    if (edited) {
        // Emit update event to frontend
        if (io) {
            io.emit('message-updated', {
                id, // DB ID
                whatsapp_id: message.whatsapp_id, // WA ID
                status: message.status,
                text: text,
                media_url: message.media_url,
                media_type: message.media_type,
                phone: message.conversation_phone,
                edited: true
            });
        }

        res.json({
            success: true,
            message: 'Mensaje editado correctamente',
            apiEdited
        });
    } else {
        throw new AppError('Error al editar el mensaje en base de datos', 500);
    }
}));

// POST /api/messages/:id/transcribe - Transcribe an audio message on demand & cache in DB
router.post('/messages/:id/transcribe', asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { pool } = require('../config/database');
    const { config } = require('../config/app');
    const fs = require('fs');
    const path = require('path');
    const axios = require('axios');

    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS transcription TEXT');

    const { rows } = await pool.query(
        `SELECT id, media_type, media_url, transcription
         FROM messages
         WHERE whatsapp_id = $1 OR id::text = $1
         LIMIT 1`,
        [String(id)]
    );

    const msg = rows[0];
    if (!msg) {
        throw new AppError('Mensaje no encontrado', 404);
    }
    if (msg.media_type !== 'audio' || !msg.media_url) {
        throw new AppError('Este mensaje no contiene un audio para transcribir', 400);
    }
    if (msg.transcription && String(msg.transcription).trim()) {
        return res.json({ transcription: msg.transcription, cached: true });
    }

    const aiServiceUrl = (process.env.AI_AGENT_SERVICE_URL || 'http://127.0.0.1:8010').replace(/\/+$/, '');

    // If audio is stored locally in /uploads/, inline as data URL so AI service can read it reliably
    let mediaUrlForAi = String(msg.media_url);
    const uploadsMatch = mediaUrlForAi.match(/\/uploads\/(.+)$/i);
    if (uploadsMatch) {
        const relPath = decodeURIComponent(uploadsMatch[1].split('?')[0]);
        const fullPath = path.join(config.uploadDir, relPath);
        if (fs.existsSync(fullPath)) {
            const ext = path.extname(fullPath).toLowerCase();
            const mimeMap = {
                '.ogg': 'audio/ogg',
                '.opus': 'audio/ogg',
                '.mp3': 'audio/mpeg',
                '.wav': 'audio/wav',
                '.m4a': 'audio/mp4',
                '.webm': 'audio/webm'
            };
            const mime = mimeMap[ext] || 'audio/ogg';
            const b64 = fs.readFileSync(fullPath).toString('base64');
            mediaUrlForAi = `data:${mime};base64,${b64}`;
        }
    }

    const headers = { 'Content-Type': 'application/json' };
    if (process.env.AI_AGENT_INTERNAL_KEY) {
        headers['X-Internal-Key'] = process.env.AI_AGENT_INTERNAL_KEY;
    }

    const aiResp = await axios.post(
        `${aiServiceUrl}/internal/transcribe-audio`,
        { media_url: mediaUrlForAi },
        { headers, timeout: 45000 }
    );

    const transcript = String(aiResp.data?.transcript || '').trim();
    if (!transcript) {
        throw new AppError('No se pudo obtener la transcripción del audio', 502);
    }

    await pool.query(
        'UPDATE messages SET transcription = $1 WHERE id = $2',
        [transcript, msg.id]
    );

    return res.json({ transcription: transcript, cached: false });
}));

// PUT /api/messages/:id/transcription - Save browser-generated audio transcription in DB
router.put('/messages/:id/transcription', asyncHandler(async (req, res) => {
    const { id } = req.params;
    const transcript = String(req.body?.transcription || '').trim();
    if (!transcript) {
        throw new AppError('La transcripción no puede estar vacía', 400);
    }

    const { pool } = require('../config/database');
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS transcription TEXT');

    const { rows } = await pool.query(
        `UPDATE messages
         SET transcription = $1
         WHERE whatsapp_id = $2 OR id::text = $2
         RETURNING id, transcription`,
        [transcript, String(id)]
    );

    if (!rows[0]) {
        throw new AppError('Mensaje no encontrado', 404);
    }

    return res.json({ ok: true, transcription: rows[0].transcription });
}));

module.exports = { router, setSocketIO };
