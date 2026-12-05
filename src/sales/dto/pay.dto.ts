import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Money } from '../../common/validators/money';
import { Trim } from '../../common/validators/trim';

export class PayDto {
  @IsUUID() clientId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique() @IsUUID('all', { each: true }) chargeIds!: string[];
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
