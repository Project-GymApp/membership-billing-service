import { IsUUID, Matches } from 'class-validator';

export class AnnouncedPaymentParams {
  @IsUUID() orderId!: string;
  @Matches(/^[A-Za-z0-9._-]{1,60}$/) reference!: string;
}
