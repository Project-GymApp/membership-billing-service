import { IsString, MaxLength, MinLength } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class VoidChargeDto {
  @Trim() @IsString() @MinLength(1) @MaxLength(500) reason!: string;
}
