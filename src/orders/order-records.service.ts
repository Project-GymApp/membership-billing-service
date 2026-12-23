import { Injectable } from '@nestjs/common';
import { type EntityManager, MoreThan } from 'typeorm';
import { Charge } from '../charges/entities/charge.entity';
import { Enrollment } from '../memberships/entities/enrollment.entity';
import { Membership } from '../memberships/entities/membership.entity';
import { OnlinePayment } from '../online-payments/entities/online-payment.entity';
import { Order } from './entities/order.entity';
import type { Standing } from './interfaces/standing.interface';

@Injectable()
export class OrderRecords {
  lockOpen(em: EntityManager, clientId: string): Promise<Order | null> {
    return em.findOne(Order, { where: { clientId, state: 'OPEN' }, lock: { mode: 'pessimistic_write' } });
  }

  async close(em: EntityManager, id: string, closeReason: NonNullable<Order['closeReason']>): Promise<void> {
    await em.update(Order, { id, state: 'OPEN' }, { state: 'CLOSED', closeReason, settledAt: new Date() });
  }

  payments(em: EntityManager, orderId: string): Promise<OnlinePayment[]> {
    return em.find(OnlinePayment, { where: { orderId }, order: { createdAt: 'ASC', id: 'ASC' } });
  }

  async standing(em: EntityManager, clientId: string): Promise<Standing> {
    return {
      enrollment: await em.findOne(Enrollment, { select: { id: true, orderId: true }, where: { clientId } }),
      active: await em.findOne(Membership, {
        select: { id: true, endsAt: true, orderId: true },
        where: { clientId, status: 'ACTIVE', endsAt: MoreThan(new Date()) },
      }),
      pending: await em.findOne(Charge, {
        select: { id: true, amount: true, currency: true, dueAt: true },
        where: { clientId, status: 'PENDING' },
      }),
    };
  }
}
