import { fromCents, price, sqlMoney, toCents } from '../../src/pricing/pricing';

describe('pricing (FR-007)', () => {
  it('reads money exactly, from text and from numbers', () => {
    expect(toCents('120000.00')).toBe(12_000_000);
    expect(toCents('0.1')).toBe(10);
    expect(toCents(50000)).toBe(5_000_000);
    expect(toCents(0.29)).toBe(29);
    expect(sqlMoney(9_600_000)).toBe('96000.00');
    expect(fromCents(14_600_000)).toBe(146000);
  });

  it('applies a percentage rounded half up to the cent', () => {
    expect(price(120000, { discountType: 'PERCENTAGE', discountValue: 20 })).toEqual({
      baseCents: 12_000_000, discountCents: 2_400_000, finalCents: 9_600_000,
    });
    // 12.5% of 0.99 = 0.12375 -> 0.12
    expect(price(0.99, { discountType: 'PERCENTAGE', discountValue: 12.5 }).discountCents).toBe(12);
    // 10% of 0.05 = 0.005 -> 0.01 (half up)
    expect(price(0.05, { discountType: 'PERCENTAGE', discountValue: 10 }).discountCents).toBe(1);
  });

  it('applies a fixed amount and never goes below zero', () => {
    expect(price(120000, { discountType: 'FIXED', discountValue: 10000 }).finalCents).toBe(11_000_000);
    expect(price(5000, { discountType: 'FIXED', discountValue: 9000 }).finalCents).toBe(0);
    expect(price(5000, { discountType: 'PERCENTAGE', discountValue: 100 }).finalCents).toBe(0);
  });

  it('without a promotion the final price is the base price', () => {
    expect(price(99.99, null)).toEqual({ baseCents: 9999, discountCents: 0, finalCents: 9999 });
  });
});
