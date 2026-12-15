const { dbManager } = require('../config/database');
const {
    ensureReminderTables,
    getTodayColombiaDateAndTime,
    sendRemindersForTenant
} = require('../services/appointmentReminderService');

const CHECK_INTERVAL_MS = parseInt(process.env.APPOINTMENT_REMINDER_CHECK_MS || String(60 * 1000), 10);

async function runAppointmentReminders() {
    try {
        await ensureReminderTables();
        const { dateStr, hhmm } = getTodayColombiaDateAndTime();

        const { rows } = await dbManager.masterPool.query(
            `SELECT c.*, t.id as tenant_id, t.slug, t.name, t.db_url,
                    t.whatsapp_provider, t.wa_phone_number_id, t.wa_access_token, t.wa_business_account_id
             FROM appointment_reminder_configs c
             JOIN tenants t ON t.slug = c.tenant_slug
             WHERE COALESCE(t.is_active, TRUE) = TRUE
               AND c.enabled = TRUE
               AND COALESCE(c.template_name, '') <> ''
               AND (c.last_sent_date IS NULL OR c.last_sent_date <> $1)
               AND c.send_time <= $2`,
            [dateStr, hhmm]
        );

        if (rows.length === 0) return;

        for (const row of rows) {
            const tenant = {
                id: row.tenant_id,
                slug: row.slug,
                name: row.name,
                db_url: row.db_url,
                whatsapp_provider: row.whatsapp_provider,
                wa_phone_number_id: row.wa_phone_number_id,
                wa_access_token: row.wa_access_token,
                wa_business_account_id: row.wa_business_account_id
            };
            try {
                const res = await sendRemindersForTenant(tenant, row, { isTest: false });
                console.log(`🔔 [ReminderJob] ${row.slug}: sent=${res.sent}, failed=${res.failed}, skipped=${res.skipped_no_phone}`);
            } catch (err) {
                console.error(`❌ [ReminderJob] Error en ${row.slug}:`, err.message);
                await dbManager.masterPool.query(
                    `UPDATE appointment_reminder_configs
                     SET last_error = $1, last_sent_date = $2, updated_at = NOW()
                     WHERE tenant_slug = $3 AND reminder_type = $4`,
                    [String(err.message || 'Error').slice(0, 500), dateStr, row.slug, row.reminder_type || 'agenda']
                ).catch(() => {});
            }
        }
    } catch (err) {
        console.warn('⚠️ [ReminderJob] Error general:', err.message);
    }
}

function startAppointmentReminderJob() {
    console.log(`🔔 Starting Appointment Reminder Job (Checks every ${Math.round(CHECK_INTERVAL_MS / 1000)}s, TZ America/Bogota)`);
    setTimeout(runAppointmentReminders, 30000);
    setInterval(runAppointmentReminders, CHECK_INTERVAL_MS);
}

module.exports = { startAppointmentReminderJob, runAppointmentReminders };
