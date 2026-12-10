import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Money } from '../../common/validators/money';
import { Trim } from '../../common/validators/trim';

/** How it is paid: the amount the receptionist took, the quote's total. */
export class PaymentPartDto {
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
