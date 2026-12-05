import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Money } from '../../common/validators/money';
import { Trim } from '../../common/validators/trim';
import { SaleDto } from './sale.dto';

export class EnrollDto extends SaleDto {
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
