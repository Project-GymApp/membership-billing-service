import { Money } from '../../common/validators/money';
import { OrderChoiceDto } from './order-choice.dto';

export class PlaceOrderDto extends OrderChoiceDto {
  @Money() total!: number;
}
