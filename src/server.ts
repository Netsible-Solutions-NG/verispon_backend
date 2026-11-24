import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { runWorkers } from './services/outbox-worker.js';

const app = createApp();
app.listen(config.PORT, () => {
  console.log(`Verispon API listening on port ${config.PORT}`);
});

// One Render web service is cheaper than a web service plus a background
// worker. With ENABLE_WORKERS=true the API process also runs the outbox
// (checkout creation, notifications), auto-release and payment
// reconciliation. Run only one such process; `npm run worker` is the
// separate-process option for when the API scales out.
if (config.ENABLE_WORKERS && pool) {
  runWorkers(pool).catch((error: unknown) => console.error('Background workers failed to start', error));
}
