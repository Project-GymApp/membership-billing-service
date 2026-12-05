import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { PermissionGuard } from '../guards/permission.guard';
import { SessionGuard } from '../guards/session.guard';

export const PERMISSION = 'virtue:permission';

/**
 * A session holding any of `codes` (a seller must see payment methods to
 * choose one). One decorator applies both guards, so neither can be forgotten.
 */
export function RequiresPermission(...codes: string[]): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(PERMISSION, codes), UseGuards(SessionGuard, PermissionGuard));
}
