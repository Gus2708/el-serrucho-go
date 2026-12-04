import * as React from 'react';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { encode } from 'base64-arraybuffer';
import { scaleFont } from '../theme/responsive';
import { useTheme } from '../theme/ThemeContext';
import { pressScale } from '../theme/motion';
import { PressableScale } from './PressableScale';
import { facturaBorradoresQueryKey, facturaEditorService, facturasQueryKey } from '../hooks/useFacturasProveedor';
import { detectDocumentMime } from '../lib/facturaDocumento';
import { newUuid, pickFacturaImages } from '../lib/facturaDocumentoPicker';
import { agruparLote, crearLote } from '../lib/facturaLote';
import { combinarPaginasEnPdf, type PaginaDocumento } from '../lib/facturaPaginasPdf';
import { createDraft } from '../lib/facturaProveedor';

interface FacturaLoteSubidaProps {
  ownerId: string;
  proveedorCodigo?: string;
  proveedorNombre?: string;
  /** Returns to the invoice list. */
  onClose: () => void;
}

interface Foto {
  readonly id: string;
  readonly pagina: PaginaDocumento;
  readonly uri: string;
  readonly esFactura: boolean;
}

function toFoto(pagina: PaginaDocumento): Foto {
  const mime = detectDocumentMime(pagina.bytes) ?? 'image/jpeg';
  const buffer = pagina.bytes.slice().buffer as ArrayBuffer;
  return { id: newUuid(), pagina, uri: `data:${mime};base64,${encode(buffer)}`, esFactura: false };
}

export default function FacturaLoteSubida({
  ownerId,
  proveedorCodigo,
  proveedorNombre,
  onClose,
}: FacturaLoteSubidaProps): React.JSX.Element {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const [fotos, setFotos] = useState<Foto[]>([]);
  const [creando, setCreando] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const total = agruparLote(fotos).length;
  const textoCrear = total === 1 ? 'Crear 1 factura' : `Crear ${total} facturas`;

  async function elegirFotos(): Promise<void> {
    setError(null);
    try {
      const picked = await pickFacturaImages();
      if (picked === null) return;
      if (!picked.ok) {
        setError(picked.error);
        return;
      }
      setFotos(actuales => [...actuales, ...picked.paginas.map(toFoto)]);
    } catch {
      setError('No se pudieron leer las fotos. Inténtalo otra vez.');
    }
  }

  function alternarTipo(id: string): void {
    setFotos(actuales => actuales.map(foto => (foto.id === id ? { ...foto, esFactura: !foto.esFactura } : foto)));
  }

  function quitar(id: string): void {
    setFotos(actuales => actuales.filter(foto => foto.id !== id));
  }

  async function crear(): Promise<void> {
    setCreando(true);
    setError(null);
    const resultado = await crearLote(
      {
        newId: newUuid,
        combinar: combinarPaginasEnPdf,
        abrir: facturaId =>
          facturaEditorService.acquire({
            uid: ownerId,
            facturaId,
            draft: createDraft({ facturaId, proveedorCodigo, proveedorNombre }),
            savedDocumentPath: null,
          }),
      },
      agruparLote(fotos),
    );
    void queryClient.invalidateQueries({ queryKey: facturasQueryKey });
    void queryClient.invalidateQueries({ queryKey: facturaBorradoresQueryKey(ownerId) });
    if (resultado.fallidas.length === 0) {
      onClose();
      return;
    }
    // Only the failed photos stay, so retrying cannot create the saved ones twice.
    // Matched by identity: phones often give every photo the same file name.
    const pendientes = resultado.fallidas.flatMap(grupo => grupo.paginas);
    setFotos(actuales => actuales.filter(foto => pendientes.includes(foto.pagina)));
    setError(`Facturas creadas: ${resultado.creadas}. No se guardó: ${pendientes.map(pagina => pagina.nombre).join(', ')}. Revisa la lista antes de reintentar.`);
    setCreando(false);
  }

  return (
    <View style={styles.flex}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]}>Subir varias fotos</Text>
        <PressableScale onPress={onClose} disabled={creando} activeScale={pressScale.icon} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel="Volver">
          <Feather name="x" size={20} color={colors.textMuted} />
        </PressableScale>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        <Text style={[styles.hint, { color: colors.textMuted }]}>
          Una foto por documento u hoja. Marca las que son factura: cada una queda aparte. Las notas de entrega quedan juntas en una sola lista.
        </Text>
        <PressableScale onPress={() => void elegirFotos()} disabled={creando} dimmed={creando} style={[styles.btn, { borderColor: colors.primary }]} accessibilityRole="button">
          <Feather name="image" size={16} color={colors.primary} />
          <Text style={[styles.btnText, { color: colors.primary }]}>Elegir fotos</Text>
        </PressableScale>

        {fotos.map((foto, index) => (
          <View key={foto.id} style={[styles.card, { backgroundColor: colors.surface, borderColor: foto.esFactura ? colors.primary : colors.border }]}>
            <Image source={{ uri: foto.uri }} style={styles.preview} contentFit="contain" />
            <Text style={[styles.hint, { color: colors.text }]} numberOfLines={1}>{foto.pagina.nombre}</Text>
            <View style={styles.row}>
              <PressableScale
                onPress={() => alternarTipo(foto.id)}
                disabled={creando}
                testID={`lote-tipo-${index}`}
                style={[styles.btn, styles.grow, { borderColor: foto.esFactura ? colors.primary : colors.border, backgroundColor: foto.esFactura ? colors.primaryFaded : 'transparent' }]}
                accessibilityRole="switch"
                accessibilityState={{ checked: foto.esFactura }}
              >
                <Feather name={foto.esFactura ? 'check-square' : 'square'} size={16} color={colors.primary} />
                <Text style={[styles.btnText, { color: colors.text }]}>{foto.esFactura ? 'Es factura' : 'Nota de entrega'}</Text>
              </PressableScale>
              <PressableScale onPress={() => quitar(foto.id)} disabled={creando} testID={`lote-quitar-${index}`} activeScale={pressScale.icon} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={`Quitar ${foto.pagina.nombre}`}>
                <Feather name="trash-2" size={18} color={colors.danger} />
              </PressableScale>
            </View>
          </View>
        ))}

        {error ? <Text style={[styles.hint, { color: colors.danger }]} accessibilityLiveRegion="polite">{error}</Text> : null}

        {fotos.length > 0 ? (
          <PressableScale onPress={() => void crear()} disabled={creando} dimmed={creando} style={[styles.btn, { borderColor: colors.primary, backgroundColor: colors.primary }]} accessibilityRole="button">
            {creando ? <ActivityIndicator color={colors.onPrimary} /> : null}
            <Text style={[styles.btnText, { color: colors.onPrimary }]}>{textoCrear}</Text>
          </PressableScale>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 0.5 },
  title: { fontSize: scaleFont(16), fontFamily: 'JetBrainsMono_700Bold' },
  body: { padding: 16, gap: 12, width: '100%', maxWidth: 720, alignSelf: 'center' },
  hint: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_400Regular', lineHeight: scaleFont(17) },
  card: { borderWidth: 1, borderRadius: 12, padding: 10, gap: 8 },
  preview: { width: '100%', height: 150 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  btn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14 },
  btnText: { fontSize: scaleFont(13), fontFamily: 'JetBrainsMono_700Bold' },
  iconBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
