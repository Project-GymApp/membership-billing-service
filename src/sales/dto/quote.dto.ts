import { IsIn } from 'class-validator';
import { SaleDto } from './sale.dto';

export class QuoteDto extends SaleDto {
  @IsIn(['ENROLLMENT', 'RENEWAL']) kind!: 'ENROLLMENT' | 'RENEWAL';
}
