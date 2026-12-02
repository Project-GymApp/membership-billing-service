import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import { randomUUID } from 'node:crypto';

/** Collects what this service publishes on `virtue.billing`, as any consumer would. */
export class EventListener {
  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: Channel,
    private readonly queue: string,
  ) {}

  static async open(): Promise<EventListener> {
    const connection = await amqplib.connect(process.env.TEST_AMQP_URL!);
    const channel = await connection.createChannel();
    await channel.assertExchange('virtue.billing', 'topic', { durable: true });
    const queue = `test.billing.${randomUUID()}`;
    await channel.assertQueue(queue, { exclusive: true, autoDelete: true });
    await channel.bindQueue(queue, 'virtue.billing', 'billing.#');
    return new EventListener(connection, channel, queue);
  }

  /** Every message received so far, parsed. */
  async drain(): Promise<Array<{ routingKey: string; body: Record<string, unknown> & { payload: Record<string, unknown> } }>> {
    const out = [];
    for (;;) {
      const msg = await this.channel.get(this.queue, { noAck: true });
      if (!msg) return out;
      out.push({ routingKey: msg.fields.routingKey, body: JSON.parse(msg.content.toString('utf8')) });
    }
  }

  async close(): Promise<void> {
    await this.channel.close().catch(() => undefined);
    await this.connection.close().catch(() => undefined);
  }
}
