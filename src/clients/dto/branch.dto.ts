import { IsOptional, IsString } from 'class-validator';

export class BranchDto {
  @IsOptional() @IsString() status?: string;
}
