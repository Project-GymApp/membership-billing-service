import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';

@Injectable()
export class TenantTransaction {
  constructor(private readonly dataSource: DataSource) {}

  async run<T>(tenantId: string, work: (em: EntityManager) => Promise<T>): Promise<T> {
    if (!isUUID(tenantId, 'loose')) throw new Error('a tenant transaction requires a tenant id');
    return this.open(async (em) => {
      await em.query("SELECT set_config('virtue.tenant_id', $1, true)", [tenantId]);
      return work(em);
    });
  }

  async system<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return this.open(work);
  }

  private async open<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    if (!this.dataSource.isInitialized) throw new Error('database not available');
    return this.dataSource.transaction(work);
  }
}
