import { applyDecorators } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsNumber, Max, Min } from 'class-validator';

/** Exact to the cent, non-negative, within numeric(12,2). */
export const Money = () => applyDecorators(Type(() => Number), IsNumber({ maxDecimalPlaces: 2 }), Min(0), Max(9_999_999_999.99));
