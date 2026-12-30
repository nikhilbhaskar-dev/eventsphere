// Failed refunds need a person to look at them first: Razorpay advises against automatic retries.
// npm run refunds -w @eventsphere/api -- list
// npm run refunds -w @eventsphere/api -- retry <refund ID>
import { createPool } from '../src/db.js';
import { loadSecrets } from '../src/secrets.js';
import { retryRefund } from '../src/modules/payments/service.js';

const [action, id] = process.argv.slice(2);
await loadSecrets(); // on the server
const pool = createPool(process.env.DATABASE_URL);
try {
  if (action === 'list') {
    const { rows } = await pool.query(
      "SELECT id, amount_paise, reason, try_number, last_error, created_at FROM refunds WHERE status = 'failed' ORDER BY created_at",
    );
    console.table(rows);
  } else if (action === 'retry' && id) {
    await retryRefund(pool, id);
    console.log('The refund will be sent again when the background job next runs.');
  } else {
    console.error('Usage: refunds.js list | retry <refund ID>');
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
