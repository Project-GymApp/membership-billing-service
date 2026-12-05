import { IsDateString, IsOptional } from 'class-validator';

export class OnAccountDto {
  @IsOptional() @IsDateString({ strict: true }) dueAt?: string;
}
