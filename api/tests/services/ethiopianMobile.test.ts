import { normalizeEthiopianMobile } from '../../src/utils/ethiopianMobile';

describe('normalizeEthiopianMobile', () => {
  it.each([
    ['911234567', '+251911234567'],
    ['0911234567', '+251911234567'],
    ['+251 911 234 567', '+251911234567'],
    ['+251 (0)911-234-567', '+251911234567'],
    ['2510911234567', '+251911234567'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeEthiopianMobile(input)).toBe(expected);
  });

  it('rejects numbers outside the supported Ethiopian mobile formats', () => {
    expect(normalizeEthiopianMobile('+1 202 555 0100')).toBeNull();
    expect(normalizeEthiopianMobile('91123456')).toBeNull();
  });
});
