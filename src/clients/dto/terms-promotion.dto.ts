import { IsIn, IsNumber, IsOptional, IsString, IsUUID } from 'class-validator';

export class TermsPromotionDto {
  @IsUUID() promotionId!: string;
  @IsString() name!: string;
  @IsString() code!: string;
  @IsOptional() @IsString() requirement!: string | null;
  @IsIn(['PERCENTAGE', 'FIXED']) discountType!: 'PERCENTAGE' | 'FIXED';
  @IsNumber() discountValue!: number;
}
