import { IsOptional, IsString } from 'class-validator';

/** The part of Organization's branch answer this service reads. Any status but ACTIVE means not open. */
export class BranchDto {
  @IsOptional() @IsString() status?: string;
}
