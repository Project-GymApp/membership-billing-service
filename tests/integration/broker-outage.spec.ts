import { Gym } from '../support/gym';
import { EventListener } from '../support/listener';
import { Proxy } from '../support/proxy';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/** US9 AS-2, FR-041, SC-008: sales never wait for the broker; their events follow it back, once. */
describe('broker outage (US9)', () => {
  it('sells with the broker down and publishes when it returns', async () => {
    const mq = Proxy.for(process.env.TEST_AMQP_URL!);
    await mq.up();
    const service = await RunningService.start({ BROKER_URL: mq.rewrite(process.env.TEST_AMQP_URL!) });
    const listener = await EventListener.open();
    try {
      const gym = await Gym.ready(service);
      await mq.down();
      const sold = await gym.enrolled();
      expect(sold.receiptNumber).toBe(1);

      await mq.up();
      // Each drain takes only what arrived since the last: keep them all.
      const got: Awaited<ReturnType<EventListener['drain']>> = [];
      const mine = await waitFor(async () => {
        got.push(...(await listener.drain()).filter((e) => e.body.tenantId === gym.tenantId));
        return got.length >= 7 ? got : undefined;
      }, 90_000, 500);
      expect(mine!.map((e) => e.routingKey).sort()).toEqual([
        'billing.charge.created', 'billing.charge.created', 'billing.charge.settled', 'billing.charge.settled',
        'billing.enrollment.completed', 'billing.membership.created', 'billing.payment.registered',
      ]);
      expect(new Set(mine!.map((e) => e.body.eventId)).size).toBe(7);
    } finally {
      await listener.close();
      await service.stop();
      await mq.down();
    }
  });
});
