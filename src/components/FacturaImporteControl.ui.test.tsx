import * as React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import FacturaImporteControl, { type FacturaImporteControlProps } from './FacturaImporteControl';
import { ThemeProvider } from '../theme/ThemeContext';
import { elSerrucho } from '../theme/brands/el-serrucho';

function draw(element: React.JSX.Element) {
  return render(<ThemeProvider>{element}</ThemeProvider>);
}

/** Visible strings of a subtree in document order. */
function textos(testID: string): string[] {
  return within(screen.getByTestId(testID)).queryAllByText(/./).map(el => [el.props.children].flat().join(''));
}

describe('read-only amount', () => {
  it('shows its persistent label above the value the caller already formatted', () => {
    draw(<FacturaImporteControl testID="costo" label="Costo factura" valor="$22.00" />);
    expect(textos('costo')).toEqual(['Costo factura', '$22.00']);
    expect(screen.queryByTestId('costo-marco')).toBeNull();
  });
});

describe('editable amount', () => {
  const entrada = (over: Partial<NonNullable<FacturaImporteControlProps['entrada']>> = {}) => ({
    value: '',
    onChangeText: jest.fn(),
    placeholder: '$25.00',
    accessibilityLabel: 'Precio de venta (USD)',
    accessibilityHint: 'Precio con IVA incluido.',
    ...over,
  });

  it('keeps a visible label, a USD prefix and a caption, with the caller accessibility label and hint on the input', () => {
    draw(<FacturaImporteControl testID="pvp" label="Venta USD" nota="Precio con IVA incluido." entrada={entrada({ value: '18' })} />);
    const input = screen.getByTestId('pvp');
    expect(input.props.value).toBe('18');
    expect(input.props.placeholder).toBe('$25.00');
    expect(input.props.placeholderTextColor).toBe(elSerrucho.colors.textMuted);
    expect(input.props.accessibilityLabel).toBe('Precio de venta (USD)');
    expect(input.props.accessibilityHint).toBe('Precio con IVA incluido.');
    expect(input.props.keyboardType).toBe('decimal-pad');
    expect(screen.getByText('Venta USD')).toBeTruthy();
    expect(screen.getByText('$')).toBeTruthy();
    expect(textos('pvp-nota')).toEqual(['Precio con IVA incluido.']);
  });

  it('passes every keystroke through untouched: no parsing, rounding or fallback', () => {
    const onChangeText = jest.fn();
    draw(<FacturaImporteControl testID="pvp" label="Venta USD" entrada={entrada({ onChangeText })} />);
    for (const texto of ['', '3', '37', '375', '12,5', '15.']) fireEvent.changeText(screen.getByTestId('pvp'), texto);
    expect(onChangeText.mock.calls.map(([t]) => t)).toEqual(['', '3', '37', '375', '12,5', '15.']);
    // Controlled: the caller decides the value, the control never keeps its own copy.
    expect(screen.getByTestId('pvp').props.value).toBe('');
    // The "$25.00" placeholder carries its own symbol: no second prefix while empty.
    expect(screen.queryByText('$')).toBeNull();
  });

  it('has a comfortable touch target and a gold border only while focused', () => {
    draw(<FacturaImporteControl testID="pvp" label="Venta USD" entrada={entrada()} />);
    const marco = () => StyleSheet.flatten(screen.getByTestId('pvp-marco').props.style);
    expect(marco().minHeight).toBeGreaterThanOrEqual(48);
    expect(marco().borderColor).toBe(elSerrucho.colors.border);
    fireEvent(screen.getByTestId('pvp'), 'focus');
    expect(marco().borderColor).toBe(elSerrucho.colors.primary);
    fireEvent(screen.getByTestId('pvp'), 'blur');
    expect(marco().borderColor).toBe(elSerrucho.colors.border);
  });

  it('lets the input shrink inside its frame instead of overflowing it at its intrinsic web width', () => {
    draw(<FacturaImporteControl testID="pvp" label="Venta USD" entrada={entrada({ value: '375' })} />);
    const estilo = StyleSheet.flatten(screen.getByTestId('pvp').props.style);
    expect(estilo).toMatchObject({ flex: 1, minWidth: 0, color: elSerrucho.colors.text });
    expect(estilo.opacity).toBeUndefined();
  });
});
