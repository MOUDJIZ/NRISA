import { createApp } from './app';
import { processExpiredDeliveryOffers } from './lib/courier';
import { Logger } from './lib/logger';
import { runSubscriptionsLifecycleJob } from './lib/subscription-lifecycle';
import type { EnvBindings } from './types/env';
export { DeliveryTracker } from './durable-objects/delivery-tracker';

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled(controller: ScheduledController, env: EnvBindings, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        const logger = new Logger(
          env.APP_NAME || 'NRISA',
          env.ENVIRONMENT || 'development',
          undefined,
          env.ALERT_WEBHOOK_URL,
        );
        try {
          const report = await runSubscriptionsLifecycleJob(env);
          logger.info('Cron cycle de vie abonnements terminé', {
            cron: controller.cron,
            processed: report.processed,
            remindersSent: report.remindersSent,
            renewed: report.renewed,
            movedToGrace: report.movedToGrace,
            expired: report.expired,
          });
        } catch (err) {
          logger.error('Échec du Cron cycle de vie abonnements', {
            cron: controller.cron,
            reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
          });
        }
        try {
          const deliveryDispatchReport = await processExpiredDeliveryOffers(env);
          logger.info('Cron attribution courses terminé', {
            cron: controller.cron,
            expandedCount: deliveryDispatchReport.expandedCount,
            expiredNoCourierCount: deliveryDispatchReport.expiredNoCourierCount,
          });
        } catch (err) {
          logger.error('Échec du Cron attribution courses', {
            cron: controller.cron,
            reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
          });
        }
      })(),
    );
  },
};
