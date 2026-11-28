import * as React from 'react';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { scaleFont } from '../theme/responsive';
import { useTheme } from '../theme/ThemeContext';

export interface FacturaImporteControlProps {
  testID: string;
  /** Short persistent label shown above the amount. */
  label: string;
  /** Read-only text, already formatted (or masked) by the caller. */
  valor?: string;
  /** Editable USD amount: the caller owns the text, its validation and its storage. The testID goes on the input. */
  entrada?: {
    value: string;
    onChangeText: (texto: string) => void;
    placeholder: string;
    accessibilityLabel: string;
    accessibilityHint?: string;
  };
  /** One short caption under the amount. */
  nota?: string;
}

/** One labelled amount of an invoice line: presentation only, no parsing, rounding or calculation. */
export default function FacturaImporteControl({ testID, label, valor, entrada, nota }: FacturaImporteControlProps): React.JSX.Element {
  const { colors } = useTheme();
  const [enfocado, setEnfocado] = useState(false);
  const etiqueta = <Text style={[styles.etiqueta, { color: colors.textMuted }]}>{label}</Text>;
  const caption = nota ? <Text testID={`${testID}-nota`} style={[styles.nota, { color: colors.textMuted }]}>{nota}</Text> : null;

  if (!entrada) {
    return (
      <View testID={testID} style={styles.celda}>
        {etiqueta}
        <Text style={[styles.valor, { color: colors.text }]}>{valor}</Text>
        {caption}
      </View>
    );
  }

  return (
    <View style={[styles.celda, styles.celdaEntrada]}>
      {etiqueta}
      <View testID={`${testID}-marco`} style={[styles.marco, { borderColor: enfocado ? colors.primary : colors.border, backgroundColor: colors.bg }]}>
        {/* An empty field shows its placeholder (already a "$" amount or an instruction) without a second "$". */}
        {entrada.value === '' ? null : <Text style={[styles.prefijo, { color: colors.textMuted }]}>$</Text>}
        <TextInput
          testID={testID}
          accessibilityLabel={entrada.accessibilityLabel}
          accessibilityHint={entrada.accessibilityHint}
          placeholder={entrada.placeholder}
          placeholderTextColor={colors.textMuted}
          value={entrada.value}
          onChangeText={entrada.onChangeText}
          onFocus={() => setEnfocado(true)}
          onBlur={() => setEnfocado(false)}
          keyboardType="decimal-pad"
          autoCorrect={false}
          style={[styles.entrada, { color: colors.text }]}
        />
      </View>
      {caption}
    </View>
  );
}

const styles = StyleSheet.create({
  celda: { flexGrow: 1, flexBasis: 120, minWidth: 120, gap: 4 },
  celdaEntrada: { flexBasis: 200, minWidth: 180 },
  etiqueta: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_500Medium' },
  valor: { fontSize: scaleFont(15), fontFamily: 'JetBrainsMono_500Medium' },
  nota: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_400Regular', lineHeight: scaleFont(16) },
  marco: { flexDirection: 'row', alignItems: 'center', minHeight: 48, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, gap: 6 },
  prefijo: { fontSize: scaleFont(16), fontFamily: 'JetBrainsMono_500Medium' },
  // minWidth 0: a web <input> otherwise keeps its intrinsic width and overflows a narrower frame.
  entrada: { flex: 1, minWidth: 0, alignSelf: 'stretch', fontSize: scaleFont(16), fontFamily: 'JetBrainsMono_500Medium', paddingVertical: 0 },
});
