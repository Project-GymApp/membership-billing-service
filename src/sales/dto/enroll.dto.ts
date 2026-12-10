import { IsUUID } from 'class-validator';
import { PaymentPartDto } from './payment-part.dto';

/** The quote it sells and how it is paid: the amount must be the quote's total. */
export class EnrollDto extends PaymentPartDto {
  @IsUUID() quoteId!: string;
}
