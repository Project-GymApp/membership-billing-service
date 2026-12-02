import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
/** Exact to the cent, non-negative, within numeric(12,2). */
const Money = (): PropertyDecorator => (target, key) =>
  [Type(() => Number), IsNumber({ maxDecimalPlaces: 2 }), Min(0), Max(9_999_999_999.99)].forEach((d) => d(target, key));
/** As Catalog accepts it (007 FR-009); Catalog decides whether it is valid. */
const Code = (): PropertyDecorator => (target, key) =>
  [IsOptional(), Trim(), IsString(), Matches(/^[A-Za-z0-9-]{3,30}$/)].forEach((d) => d(target, key));

/** What the receptionist chose: client, branch, plan, and the client's code. */
class SaleDto {
  @IsUUID() clientId!: string;
  @IsUUID() branchId!: string;
  @IsUUID() planId!: string;
  @Code() code?: string;
}

export class QuoteDto extends SaleDto {
  @IsIn(['ENROLLMENT', 'RENEWAL']) kind!: 'ENROLLMENT' | 'RENEWAL';
}

/** How it is paid: the amount the receptionist confirmed (research R-415). */
export class PaymentPartDto {
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class EnrollDto extends SaleDto {
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class OnAccountDto {
  @IsOptional() @IsDateString({ strict: true }) dueAt?: string;
}

export class RenewDto extends SaleDto {
  @IsOptional() @ValidateNested() @Type(() => PaymentPartDto) payNow?: PaymentPartDto;
  @IsOptional() @ValidateNested() @Type(() => OnAccountDto) onAccount?: OnAccountDto;
}

export class PayDto {
  @IsUUID() clientId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique() @IsUUID('all', { each: true }) chargeIds!: string[];
  @IsUUID() paymentMethodId!: string;
  @Money() amount!: number;
  @IsOptional() @Trim() @IsString() @MaxLength(60) reference?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class BranchPlansQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_=-]{1,300}$/) cursor?: string;
}
