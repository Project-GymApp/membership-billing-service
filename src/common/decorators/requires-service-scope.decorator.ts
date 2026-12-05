import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { ServiceTokenGuard } from '../guards/service-token.guard';

export const SCOPE = 'virtue:scope';

/** A service token for this service carrying `scope`. */
export function RequiresServiceScope(scope: string): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(SCOPE, scope), UseGuards(ServiceTokenGuard));
}
