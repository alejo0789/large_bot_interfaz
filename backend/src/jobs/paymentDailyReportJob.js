const { dbManager } = require('../config/database');
const {
    ensureDailyReportTable,
    getColombiaDateAndTime,
    sendDailyReportForTenant
} = require('../services/paymentDailyReportService');

const CHECK_INTERVAL_MS = parseInt(process.env.PAYMENT_DAILY_REPORT_CHECK_MS || String(60 * 1000), 10);

async function runPaymentDailyReports() {
    try {
        await ensureDailyReportTable();
        const { dateStr, hhmm } = getColombiaDateAndTime();

        const { rows } = await dbManager.masterPool.query(
            `SELECT c.*, t.id as tenant_id, t.slug, t.name, t.db_connection_string,
                    t.whatsapp_provider, t.wa_phone_number_id, t.wa_access_token, t.wa_business_account_id,
                    t.evolution_instance, t.evolution_api_key
             FROM payment_daily_report_configs c
             JOIN tenants t ON t.slug = c.tenant_slug
             WHERE t.is_active = TRUE
               AND c.enabled = TRUE
               AND COALESCE(c.recipient_phone, '') <> ''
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
                db_connection_string: row.db_connection_string,
                whatsapp_provider: row.whatsapp_provider,
                wa_phone_number_id: row.wa_phone_number_id,
                wa_access_token: row.wa_access_token,
                wa_business_account_id: row.wa_business_account_id,
                evolution_instance: row.evolution_instance,
                evolution_api_key: row.evolution_api_key
            };
            try {
                await sendDailyReportForTenant(tenant, row, { isTest: false });
                console.log(`📊 [DailyReportJob] Resumen diario enviado para ${row.slug} -> ${row.recipient_phone} (${dateStr} ${hhmm})`);
            } catch (err) {
                console.error(`❌ [DailyReportJob] Error enviando resumen diario para ${row.slug}:`, err.message);
                await dbManager.masterPool.query(
                    `UPDATE payment_daily_report_configs
                     SET last_error = $1, last_sent_date = $2, updated_at = NOW()
                     WHERE tenant_slug = $3`,
                    [String(err.message || 'Error').slice(0, 500), dateStr, row.slug]
                ).catch(() => {});
            }
        }
    } catch (err) {
        console.warn('⚠️ [DailyReportJob] Error general:', err.message);
    }
}

function startPaymentDailyReportJob() {
    console.log(`📊 Starting Payment Daily Report Job (Checks every ${Math.round(CHECK_INTERVAL_MS / 1000)}s, TZ America/Bogota)`);
    setTimeout(runPaymentDailyReports, 25000);
    setInterval(runPaymentDailyReports, CHECK_INTERVAL_MS);
}

module.exports = { startPaymentDailyReportJob, runPaymentDailyReports };
