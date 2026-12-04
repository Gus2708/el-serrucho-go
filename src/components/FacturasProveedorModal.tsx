import * as React from 'react';
import { useState } from 'react';
import { View, Text, Modal, StyleSheet, FlatList, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scaleFont } from '../theme/responsive';
import { useTheme } from '../theme/ThemeContext';
import { pressScale } from '../theme/motion';
import { useDeviceSize } from '../hooks/useDeviceSize';
import { PressableScale } from './PressableScale';
import FacturaProveedorEditor from './FacturaProveedorEditor';
import FacturaLoteSubida from './FacturaLoteSubida';
import { useUserRole } from '../hooks/useUserRole';
import { useEliminarFactura, useFacturaBorradores, useFacturaRecord, useFacturasList, type EliminarFacturaInput } from '../hooks/useFacturasProveedor';
import { confirm } from '../lib/notify';
import { newUuid } from '../lib/facturaDocumentoPicker';
import type { FacturaLocalRecord } from '../lib/facturaLocalStore';
import type { FacturaResumen } from '../lib/facturaProveedorRepository';

interface FacturasProveedorModalProps {
  visible: boolean;
  /** Supplier currently chosen in the purchase builder; prefills new invoices only. */
  proveedorCodigo?: string | null;
  proveedorNombre?: string | null;
  onClose: () => void;
}

/** `local` reopens a draft from this device: the editor restores it, so no server fetch is needed. */
type TargetSource = 'new' | 'server' | 'local';

interface EditorTarget {
  facturaId: string;
  source: TargetSource;
  reloadKey: number;
}

type ListRow =
  | { kind: 'header'; key: string; title: string }
  | { kind: 'borrador'; key: string; record: FacturaLocalRecord }
  | { kind: 'servidor'; key: string; item: FacturaResumen };

function summaryTitle(item: FacturaResumen): string {
  const numero = item.numero_documento?.trim();
  return numero ? `Factura ${numero}` : 'Factura sin número';
}

function summarySubtitle(item: FacturaResumen): string {
  const parts = [item.proveedor_nombre, item.fecha_documento].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : 'Sin proveedor ni fecha';
}

function draftTitle(record: FacturaLocalRecord): string {
  const numero = record.draft.numeroDocumento.trim();
  return numero ? `Factura ${numero}` : 'Factura sin número';
}

function draftSubtitle(record: FacturaLocalRecord): string {
  return record.draft.proveedorNombre.trim() || 'Sin proveedor';
}

interface EstadoChipProps {
  icono: React.ComponentProps<typeof Feather>['name'];
  texto: string;
  color: string;
}

/** Row status with icon and text, so it never relies on color alone. */
function EstadoChip({ icono, texto, color }: EstadoChipProps): React.JSX.Element {
  return (
    <View style={[styles.chip, { borderColor: color }]}>
      <Feather name={icono} size={11} color={color} />
      <Text style={[styles.chipText, { color }]}>{texto}</Text>
    </View>
  );
}

function SkeletonRows(): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View style={styles.listContent} testID="facturas-cargando" accessibilityLabel="Cargando facturas" accessibilityLiveRegion="polite">
      {[0, 1, 2].map(index => (
        <View key={index} style={[styles.rowCard, styles.skeletonRow, { backgroundColor: colors.surface, borderColor: colors.border }]} />
      ))}
    </View>
  );
}

function buildRows(drafts: FacturaLocalRecord[], saved: FacturaResumen[]): ListRow[] {
  const draftIds = new Set(drafts.map(record => record.facturaId));
  const onServer = saved.filter(item => !draftIds.has(item.id));
  const rows: ListRow[] = [];
  if (drafts.length > 0) {
    rows.push({ kind: 'header', key: 'h-borradores', title: 'BORRADORES EN ESTE DISPOSITIVO' });
    drafts.forEach(record => rows.push({ kind: 'borrador', key: record.facturaId, record }));
  }
  if (onServer.length > 0) {
    if (drafts.length > 0) rows.push({ kind: 'header', key: 'h-servidor', title: 'GUARDADAS EN EL SERVIDOR' });
    onServer.forEach(item => rows.push({ kind: 'servidor', key: item.id, item }));
  }
  return rows;
}

export default function FacturasProveedorModal({
  visible,
  proveedorCodigo,
  proveedorNombre,
  onClose,
}: FacturasProveedorModalProps): React.JSX.Element {
  const { colors } = useTheme();
  const { isDesktop } = useDeviceSize();
  const insets = useSafeAreaInsets();
  const { data: userAuth } = useUserRole();
  const ownerId = userAuth?.profile?.id ?? null;

  const [target, setTarget] = useState<EditorTarget | null>(null);
  const [lote, setLote] = useState<boolean>(false);
  const list = useFacturasList(visible && target === null);
  const borradores = useFacturaBorradores(ownerId, visible && target === null);
  const detail = useFacturaRecord(target?.source === 'server' ? target.facturaId : null);
  const eliminar = useEliminarFactura();

  function confirmarEliminar(input: EliminarFacturaInput, titulo: string): void {
    confirm({
      title: `¿Eliminar ${titulo}?`,
      message: 'Se borran la factura, sus fotos y lo que se leyó. No se puede deshacer.',
      confirmText: 'Eliminar',
      destructive: true,
      onConfirm: () => eliminar.mutate(input),
    });
  }

  function renderEliminar(input: EliminarFacturaInput, titulo: string): React.JSX.Element {
    return (
      <PressableScale
        onPress={() => confirmarEliminar(input, titulo)}
        disabled={eliminar.isPending}
        dimmed={eliminar.isPending}
        activeScale={pressScale.icon}
        style={styles.closeBtn}
        testID={`factura-eliminar-${input.facturaId}`}
        accessibilityRole="button"
        accessibilityLabel={`Eliminar ${titulo}`}
      >
        <Feather name="trash-2" size={18} color={colors.danger} />
      </PressableScale>
    );
  }

  function closeEditor(): void {
    setTarget(null);
  }

  function handleClose(): void {
    setTarget(null);
    setLote(false);
    onClose();
  }

  function openNew(): void {
    setTarget({ facturaId: newUuid(), source: 'new', reloadKey: 0 });
  }

  function openExisting(item: FacturaResumen): void {
    if (ownerId === null) return;
    setTarget({ facturaId: item.id, source: 'server', reloadKey: 0 });
  }

  function openDraft(record: FacturaLocalRecord): void {
    if (ownerId === null) return;
    setTarget({ facturaId: record.facturaId, source: 'local', reloadKey: 0 });
  }

  async function reloadEditor(): Promise<void> {
    await detail.refetch();
    setTarget(current => (current ? { ...current, reloadKey: current.reloadKey + 1 } : current));
  }

  function renderEditor(): React.JSX.Element {
    if (target === null || ownerId === null) {
      return <View />;
    }
    if (target.source !== 'server') {
      return (
        <FacturaProveedorEditor
          key={`${target.facturaId}:${target.reloadKey}`}
          facturaId={target.facturaId}
          record={null}
          ownerId={ownerId}
          proveedorCodigo={target.source === 'new' ? proveedorCodigo ?? undefined : undefined}
          proveedorNombre={target.source === 'new' ? proveedorNombre ?? undefined : undefined}
          onClose={closeEditor}
          onReload={closeEditor}
        />
      );
    }
    if (detail.isFetching && !detail.data) {
      return <ActivityIndicator style={styles.center} color={colors.primary} />;
    }
    if (detail.error || !detail.data) {
      return (
        <View style={styles.center}>
          <Text style={[styles.emptyTitle, { color: colors.textMuted }]}>
            {detail.error ? 'No se pudo abrir la factura' : 'La factura no existe o no tienes acceso'}
          </Text>
          <PressableScale onPress={closeEditor} style={[styles.newBtn, { borderColor: colors.primary }]}>
            <Text style={[styles.newBtnText, { color: colors.primary }]}>Volver a la lista</Text>
          </PressableScale>
        </View>
      );
    }
    return (
      <FacturaProveedorEditor
        key={`${target.facturaId}:${target.reloadKey}`}
        facturaId={target.facturaId}
        record={detail.data}
        ownerId={ownerId}
        onClose={closeEditor}
        onReload={reloadEditor}
      />
    );
  }

  function renderRow(row: ListRow): React.JSX.Element {
    if (row.kind === 'header') {
      return <Text style={[styles.section, { color: colors.primary }]}>{row.title}</Text>;
    }
    if (row.kind === 'borrador') {
      return (
        <View style={styles.rowLine}>
        <PressableScale onPress={() => openDraft(row.record)} activeScale={pressScale.row} testID={`factura-borrador-${row.key}`} style={[styles.rowCard, styles.rowMain, { backgroundColor: colors.surface, borderColor: colors.primary }]}>
          <Feather name="edit-3" size={16} color={colors.primary} />
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>{draftTitle(row.record)}</Text>
            <Text style={[styles.rowSub, { color: colors.textMuted }]} numberOfLines={1}>{draftSubtitle(row.record)}</Text>
            <EstadoChip icono="edit-3" texto="Borrador en este dispositivo" color={colors.primary} />
          </View>
          <Feather name="chevron-right" size={18} color={colors.textDim} />
        </PressableScale>
        {renderEliminar({ facturaId: row.record.facturaId, borrador: row.record }, draftTitle(row.record))}
        </View>
      );
    }
    return (
      <View style={styles.rowLine}>
      <PressableScale onPress={() => openExisting(row.item)} activeScale={pressScale.row} testID={`factura-servidor-${row.key}`} style={[styles.rowCard, styles.rowMain, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Feather name={row.item.documento_mime ? 'paperclip' : 'file'} size={16} color={colors.primary} />
        <View style={styles.rowText}>
          <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>{summaryTitle(row.item)}</Text>
          <Text style={[styles.rowSub, { color: colors.textMuted }]} numberOfLines={1}>{summarySubtitle(row.item)}</Text>
          <EstadoChip icono="check-circle" texto="Guardada" color={colors.success} />
        </View>
        <Feather name="chevron-right" size={18} color={colors.textDim} />
      </PressableScale>
      {renderEliminar({ facturaId: row.item.id }, summaryTitle(row.item))}
      </View>
    );
  }

  const rows = buildRows(borradores.data?.drafts ?? [], list.data ?? []);
  const unreadable = borradores.data?.problems.length ?? 0;

  function renderList(): React.JSX.Element {
    return (
      <>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.text }]}>Facturas de proveedor</Text>
          <PressableScale
            onPress={handleClose}
            hitSlop={8}
            activeScale={pressScale.icon}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Cerrar"
          >
            <Feather name="x" size={20} color={colors.textMuted} />
          </PressableScale>
        </View>

        <View style={[styles.body, isDesktop && styles.desktopBody]}>
          <PressableScale onPress={openNew} dimmed={ownerId === null} disabled={ownerId === null} accessibilityRole="button" style={[styles.newBtn, { borderColor: colors.primary, backgroundColor: colors.primary }]}>
            <Feather name="plus" size={16} color={colors.onPrimary} />
            <Text style={[styles.newBtnText, { color: colors.onPrimary }]}>Nueva factura</Text>
          </PressableScale>
          <PressableScale onPress={() => setLote(true)} dimmed={ownerId === null} disabled={ownerId === null} accessibilityRole="button" style={[styles.newBtn, { borderColor: colors.primary }]}>
            <Feather name="layers" size={16} color={colors.primary} />
            <Text style={[styles.newBtnText, { color: colors.primary }]}>Subir varias fotos</Text>
          </PressableScale>
          <Text style={[styles.hint, { color: colors.textMuted }]}>
            Toma una foto de la factura. Cuando tú lo pidas, el sistema busca los productos y tú los confirmas. Al final se crea un borrador de compra.
          </Text>

          {list.isLoading ? <SkeletonRows /> : null}
          {list.error ? (
            <View style={[styles.errorBox, { borderColor: colors.danger }]} accessibilityLiveRegion="polite">
              <Text style={[styles.hint, { color: colors.danger }]}>No se pudo cargar la lista</Text>
              <PressableScale onPress={() => list.refetch()} accessibilityRole="button" style={[styles.newBtn, { borderColor: colors.danger }]}>
                <Text style={[styles.newBtnText, { color: colors.danger }]}>Reintentar</Text>
              </PressableScale>
            </View>
          ) : null}
          {unreadable > 0 || borradores.error ? (
            <Text style={[styles.hint, { color: colors.warning }]}>
              Hay borradores en este dispositivo que no se pudieron leer.
            </Text>
          ) : null}

          {eliminar.error ? (
            <Text style={[styles.hint, { color: colors.danger }]} accessibilityLiveRegion="polite">{eliminar.error.message}</Text>
          ) : null}

          <FlatList
            data={rows}
            keyExtractor={row => row.key}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              list.isLoading || list.error ? null : (
                <Text style={[styles.emptyTitle, { color: colors.textMuted }]}>Aún no hay facturas guardadas</Text>
              )
            }
            renderItem={({ item: row }) => renderRow(row)}
          />
        </View>
      </>
    );
  }

  function requestClose(): void {
    if (target !== null) closeEditor();
    else if (lote) setLote(false);
    else handleClose();
  }

  function renderContent(): React.JSX.Element {
    if (target !== null) return renderEditor();
    if (lote && ownerId !== null) {
      return (
        <FacturaLoteSubida
          ownerId={ownerId}
          proveedorCodigo={proveedorCodigo ?? undefined}
          proveedorNombre={proveedorNombre ?? undefined}
          onClose={() => setLote(false)}
        />
      );
    }
    return renderList();
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={requestClose}>
      <View style={[styles.flex, { backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {renderContent()}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 0.5 },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: scaleFont(16), fontFamily: 'JetBrainsMono_700Bold' },
  body: { flex: 1, padding: 16, gap: 12 },
  desktopBody: { maxWidth: 720, width: '100%', alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  newBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16 },
  newBtnText: { fontSize: scaleFont(13), fontFamily: 'JetBrainsMono_700Bold' },
  hint: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_400Regular', lineHeight: scaleFont(17) },
  listContent: { gap: 8, paddingBottom: 24 },
  section: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 1, marginTop: 4 },
  emptyTitle: { fontSize: scaleFont(13), fontFamily: 'JetBrainsMono_500Medium', textAlign: 'center', marginTop: 24 },
  rowCard: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 0.5, borderRadius: 12, padding: 12 },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  rowMain: { flex: 1 },
  rowText: { flex: 1, gap: 4, alignItems: 'flex-start' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 0.5, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  chipText: { fontSize: scaleFont(10), fontFamily: 'JetBrainsMono_500Medium' },
  skeletonRow: { minHeight: 72 },
  errorBox: { borderWidth: 0.5, borderRadius: 12, padding: 12, gap: 8 },
  rowTitle: { fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_700Bold' },
  rowSub: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_400Regular' },
});
