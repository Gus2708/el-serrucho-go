import { codigoHybrid, textoHybrid } from './textoHybrid';

describe('textoHybrid', () => {
  it('uppercases, removes accents and keeps Ñ', () => {
    expect(textoHybrid('Alicate pinza 6" exxel', true)).toBe('ALICATE PINZA 6" EXXEL');
    expect(textoHybrid('Cañería eléctrica ½', true)).toBe('CAÑERIA ELECTRICA');
  });

  it('drops characters Hybrid does not accept and keeps hardware punctuation', () => {
    expect(textoHybrid('Broca Hss 1/4-1-1/4" (EXXEL) #2 + 10% @ ™ 😀', true)).toBe('BROCA HSS 1/4-1-1/4" (EXXEL) #2 + 10%');
    expect(textoHybrid('línea\tuno\nDos', true)).toBe('LINEAUNODOS');
  });

  it('keeps spaces while typing and collapses them only in the final form', () => {
    expect(textoHybrid('pego  ')).toBe('PEGO  ');
    expect(textoHybrid('  pego   mx  ', true)).toBe('PEGO MX');
  });
});

describe('codigoHybrid', () => {
  it('uppercases and keeps only letters, digits, dot, slash and dash', () => {
    expect(codigoHybrid('05-007-153 a')).toBe('05-007-153A');
    expect(codigoHybrid('ab.12/c_ñ')).toBe('AB.12/C');
  });
});
