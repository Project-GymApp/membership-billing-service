import type { Request } from 'express';

export interface ServiceRequest extends Request {
  tenantId?: string;
}
