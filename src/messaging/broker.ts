import amqplib, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { Logger, errorCode } from '../observability/logging';

/** This service's exchange; routing key = event type (001 events.md, *Routing*). */
export const BILLING_EXCHANGE = 'virtue.billing';

/**
 * Publishes only. `start()` never throws: the service starts and serves with the
 * broker down, and events wait in the outbox (FR-041). A drop schedules a
 * reconnect. A publish resolves only on the broker's confirm.
 */
export class Broker {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('broker');

  constructor(
    private readonly url: string,
    private readonly reconnectDelayMs = 2000,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      const connection = await amqplib.connect(this.url);
      connection.on('close', () => this.drop('connection closed'));
      connection.on('error', () => undefined);
      const channel = await connection.createConfirmChannel();
      channel.on('error', () => undefined);
      await channel.assertExchange(BILLING_EXCHANGE, 'topic', { durable: true });
      this.connection = connection;
      this.channel = channel;
      this.log.info('connected to broker');
    } catch (err) {
      this.drop(`connect failed: ${errorCode(err)}`);
    }
  }

  private drop(reason: string): void {
    this.channel = undefined;
    this.connection = undefined;
    if (this.stopped) return;
    this.log.warn('broker unavailable, will retry', { detail: reason });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), this.reconnectDelayMs);
    this.timer.unref?.();
  }

  publish(routingKey: string, body: unknown, messageId: string): Promise<void> {
    const channel = this.channel;
    if (!channel) return Promise.reject(new Error('broker not connected'));
    return new Promise((resolve, reject) => {
      try {
        channel.publish(
          BILLING_EXCHANGE,
          routingKey,
          Buffer.from(JSON.stringify(body)),
          { persistent: true, contentType: 'application/json', messageId },
          (err) => (err ? reject(new Error('broker refused the message')) : resolve()),
        );
      } catch {
        reject(new Error('broker channel closed'));
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // Closing a broken connection is not worth reporting.
    }
    this.channel = undefined;
    this.connection = undefined;
  }
}
