import { IsOptional, IsString } from 'class-validator';

export class PersonSummaryDto {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() displayName?: string | null;
}
