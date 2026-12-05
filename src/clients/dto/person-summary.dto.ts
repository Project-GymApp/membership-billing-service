import { IsOptional, IsString } from 'class-validator';

/** The part of People's client or staff summary this service reads. */
export class PersonSummaryDto {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() displayName?: string | null;
}
