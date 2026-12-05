import { Transform } from 'class-transformer';

/** Trims a string before it is validated, as the contract's names are compared trimmed. */
export const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
