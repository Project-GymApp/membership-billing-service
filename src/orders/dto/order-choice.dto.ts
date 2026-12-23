import { IsUUID } from 'class-validator';

export class OrderChoiceDto {
  @IsUUID() planId!: string;
  @IsUUID() branchId!: string;
}
