import 'reflect-metadata';
import { Type } from 'class-transformer';
import { IsString, IsUUID, ValidateNested } from 'class-validator';
import { ValidationFailed, parseAs } from '../../src/common/validation/parse-as';

class Inner {
  @IsString() name!: string;
}
class Outer {
  @IsUUID() id!: string;
  @ValidateNested() @Type(() => Inner) inner!: Inner;
}

const fields = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationFailed);
    return (e as ValidationFailed).fields;
  }
  throw new Error('did not throw');
};

describe('parseAs', () => {
  const id = '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';

  it('returns a typed instance and strips unknown fields', () => {
    const out = parseAs(Outer, { id, inner: { name: 'x' }, extra: 1 });
    expect(out).toBeInstanceOf(Outer);
    expect(out).toEqual({ id, inner: { name: 'x' } });
  });

  it('names nested failing properties, never values', () => {
    const f = fields(() => parseAs(Outer, { id: 'secret-value', inner: { name: 7 } }));
    expect(f).toEqual(['id', 'inner.name']);
    expect(JSON.stringify(f)).not.toContain('secret-value');
  });

  it('refuses unknown fields when asked', () => {
    expect(fields(() => parseAs(Outer, { id, inner: { name: 'x' }, extra: 1 }, { forbidUnknown: true }))).toEqual(['extra']);
  });

  it('refuses a non-object', () => {
    expect(fields(() => parseAs(Outer, null))).toEqual(['(body)']);
    expect(fields(() => parseAs(Outer, [1]))).toEqual(['(body)']);
  });
});
