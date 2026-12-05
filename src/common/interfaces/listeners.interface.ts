import type { INestApplication } from '@nestjs/common';

export interface Listeners {
  readonly application: INestApplication;
  readonly management: INestApplication;
}
