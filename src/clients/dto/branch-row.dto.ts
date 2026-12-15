import { IsString, IsUUID } from 'class-validator';

/** A branch in Organization's internal list: only what a client is shown. */
export class BranchRowDto {
  @IsUUID('loose') branchId!: string;
  @IsString() name!: string;
}
