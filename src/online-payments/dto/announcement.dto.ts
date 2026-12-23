import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Money } from '../../common/validators/money';
import { Trim } from '../../common/validators/trim';

export class AnnouncementDto {
  @IsIn(['STARTED', 'APPROVED', 'ENDED']) state!: 'STARTED' | 'APPROVED' | 'ENDED';
  @Money() amount!: number;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @Trim() @IsString() @MaxLength(40) means?: string;
}
