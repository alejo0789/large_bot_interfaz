const { dbManager } = require('../config/database');
const { ensureEmailAccountsTable, syncTenantMailbox } = require('../services/paymentEmailService');

const SYNC_INTERVAL_MS = parseInt(process.env.PAYMENT_EMAIL_SYNC_INTERVAL_MS || String(60 * 1000), 10);

async function runPaymentEmailSync() {
    try {
        await ensureEmailAccountsTable();
        const { rows } = await dbManager.masterPool.query(`
            SELECT a.tenant_slug, t.id as tenant_id, t.db_connection_string
            FROM payment_email_accounts a
            JOIN tenants t ON t.slug = a.tenant_slug
            WHERE COALESCE(t.is_active, TRUE) = TRUE
              AND (a.gmail_refresh_token_enc IS NOT NULL OR a.outlook_refresh_token_enc IS NOT NULL)
        `);
        if (rows.length === 0) return;

        for (const row of rows) {
            try {
                const tenantPool = await dbManager.getPool(row.tenant_id, row.db_connection_string);
                const result = await syncTenantMailbox(row.tenant_slug, tenantPool);
                if (result.synced > 0 || result.errors?.length) {
                    console.log(`📧 [PaymentEmailJob] ${row.tenant_slug}: synced=${result.synced}, skipped=${result.skipped}`, result.errors || '');
                }
            } catch (tenantErr) {
                console.warn(`⚠️ [PaymentEmailJob] Error syncing ${row.tenant_slug}:`, tenantErr.message);
            }
        }
    } catch (err) {
        console.warn('⚠️ [PaymentEmailJob] Error general:', err.message);
    }
}

function startPaymentEmailJob() {
    console.log(`📧 Starting Payment Email Sync Job (Runs every ${Math.round(SYNC_INTERVAL_MS / 1000)}s)`);
    setTimeout(runPaymentEmailSync, 20000);
    setInterval(runPaymentEmailSync, SYNC_INTERVAL_MS);
}

module.exports = { startPaymentEmailJob, runPaymentEmailSync };
