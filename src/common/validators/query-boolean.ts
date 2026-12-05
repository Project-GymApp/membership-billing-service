import { Transform } from 'class-transformer';

/** A query parameter's `true` or `false` as a boolean; anything else is left for `@IsBoolean` to refuse. */
export const QueryBoolean = () => Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value));
