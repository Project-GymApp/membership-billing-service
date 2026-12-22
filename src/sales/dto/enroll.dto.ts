import { IsUUID } from 'class-validator';
import { PaymentPartDto } from './payment-part.dto';

export class EnrollDto extends PaymentPartDto {
  @IsUUID() quoteId!: string;
}
