import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, ValidateNested } from 'class-validator';
import type { PurchasableTerms } from '../interfaces/purchasable-terms.interface';
import { TermsPromotionDto } from './terms-promotion.dto';

export class PurchasableTermsDto implements PurchasableTerms {
  @IsUUID() planId!: string;
  @IsString() name!: string;
  @IsOptional() @IsString() description!: string | null;
  @IsInt() durationValue!: number;
  @IsIn(['DAY', 'WEEK', 'MONTH', 'YEAR']) durationUnit!: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  @IsNumber() basePrice!: number;
  @IsArray() @IsUUID('all', { each: true }) offeredBranchIds!: string[];
  @IsArray() @IsUUID('all', { each: true }) includedActivityIds!: string[];
  @IsOptional() @IsBoolean() shownOnPage?: boolean;
  @IsOptional() @ValidateNested() @Type(() => TermsPromotionDto) promotion!: TermsPromotionDto | null;
}
