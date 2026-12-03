import * as React from 'react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { scaleFont } from '../theme/responsive';
import { useDeviceSize } from '../hooks/useDeviceSize';
import { useTheme } from '../theme/ThemeContext';
import { pressScale } from '../theme/motion';
import { notify, confirm } from '../lib/notify';
import { PressableScale } from './PressableScale';
import FacturaRevisionView, { type CabeceraLeida, type EtapaRevision } from './FacturaRevisionView';
import FacturaDocumentoVisor from './FacturaDocumentoVisor';
import FacturaCamaraFoto from './FacturaCamaraFoto';
import DatePickerModal from './DatePickerModal';
import ProveedorPickerModal from './ProveedorPickerModal';
import { FacturaEstadoPill, FacturaPasos, type PasoFactura } from './FacturaPasos';
import type { Proveedor } from '../hooks/useProveedores';
import {
  addLinea,
  createDraft,
  draftFromRecord,
  removeLinea,
  updateLinea,
  type FacturaDraft,
  type FacturaLineaDraft,
  type FacturaRecord,
} from '../lib/facturaProveedor';
import type { EditorController, FeedbackKind } from '../lib/facturaEditorController';
import { FacturaError, mapFacturaError } from '../lib/facturaProveedorRepository';
import { detectDocumentMime } from '../lib/facturaDocumento';
import { combinarPaginasEnPdf, type PaginaDocumento } from '../lib/facturaPaginasPdf';
import { newUuid, pickFacturaDocument, pickFacturaImages, type PickResult } from '../lib/facturaDocumentoPicker';
import {
  facturaBorradoresQueryKey,
  getFacturaSessionUid,
  facturaEditorService,
  facturaRepository,
  facturasQueryKey,
} from '../hooks/useFacturasProveedor';

interface FacturaProveedorEditorProps {
  facturaId: string;
  /** Saved invoice to reopen; null starts a new one. Only seeds a controller that has no local draft. */
  record: FacturaRecord | null;
  ownerId: string;
  proveedorCodigo?: string;
  proveedorNombre?: string;
  onClose: () => void;
  /** Discards local edits and loads the server's current version. */
  onReload: () => void;
}

interface FieldProps {
  label: string;
  value: string;
  testID: string;
  error?: string;
  placeholder?: string;
  keyboardType?: 'default' | 'decimal-pad';
  multiline?: boolean;
  /** What the photo read for this field when it differs from what is typed; display only. */
  leido?: string | null;
  onChangeText: (text: string) => void;
}

function Field({ label, value, testID, error, placeholder, keyboardType = 'default', multiline = false, leido = null, onChangeText }: FieldProps): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        style={[
          styles.input,
          multiline && styles.inputMultiline,
          { color: colors.text, borderColor: error ? colors.danger : colors.border, backgroundColor: colors.bg },
        ]}
        value={value}
        testID={testID}
        accessibilityLabel={label}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        keyboardType={keyboardType}
        multiline={multiline}
        autoCorrect={false}
      />
      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
      {leido ? <Text testID={testID.replace('-field-', '-leido-')} style={[styles.leido, { color: colors.primary }]}>{leido}</Text> : null}
    </View>
  );
}

type BannerTone = 'ok' | 'warning' | 'error';

interface Banner {
  tone: BannerTone;
  text: string;
  kind?: FeedbackKind;
}

const SAVED_ON_SERVER = 'Guardada en el servidor.';
const REPLAYED_ON_SERVER = 'Ya estaba guardada en el servidor.';
const SAVED_ON_DEVICE = 'Guardado en este dispositivo';
const UNSAVED_ON_DEVICE = 'Sin guardar en este dispositivo';
const UPLOAD_INTERRUPTED = 'Carga interrumpida: el archivo no se adjuntó. Vuelve a adjuntarlo.';
const MANUAL_SAVED = 'Factura guardada. Registra la compra desde Compras como siempre.';
const REVIEW_STEPS: readonly PasoFactura[] = ['productos', 'compra'];

function normalizarPaso(destino: PasoFactura): PasoFactura {
  return destino === 'leer' ? 'productos' : destino;
}

function normalizarEtapa(destino: EtapaRevision): EtapaRevision {
  return destino === 'leer' ? 'productos' : destino;
}

function tituloDocumento(mime: string): string {
  return mime === 'application/pdf' ? 'PDF de la factura' : 'Foto de la factura';
}

interface PrimaryAction {
  texto: string;
  icono: React.ComponentProps<typeof Feather>['name'];
  onPress: () => unknown;
  testID: string;
  habilitada: boolean;
}

interface CabeceraOrigen {
  facturaId: string;
  sha256: string | null;
  cabecera: CabeceraLeida;
}

interface ProveedorPickerContext {
  epoch: number;
  controller: EditorController;
  ownerId: string;
  facturaId: string;
  documentoSha256: string | null;
  version: number;
  proveedorCodigo: string;
  proveedorNombre: string;
}

type CampoCabecera = 'proveedorNombre' | 'numeroDocumento' | 'fechaDocumento';

/** Draft header fields and the extracted header field that fills each one. */
const CAMPOS_CABECERA: ReadonlyArray<{ campo: CampoCabecera; leido: keyof CabeceraLeida }> = [
  { campo: 'proveedorNombre', leido: 'proveedorNombre' },
  { campo: 'numeroDocumento', leido: 'numeroDocumento' },
  { campo: 'fechaDocumento', leido: 'fechaEmision' },
];

const ADOPTION_WARNING =
  'Se completan solo los campos vacíos con lo leído de la foto; lo que ya escribiste no cambia. Al guardar, tendrás que volver a guardar y confirmar la revisión.';

function valorLeido(cabecera: CabeceraLeida | null, campo: keyof CabeceraLeida): string {
  return cabecera?.[campo]?.trim() ?? '';
}

function sameOrigen(a: CabeceraOrigen, b: CabeceraOrigen): boolean {
  return (
    a.facturaId === b.facturaId &&
    a.sha256 === b.sha256 &&
    CAMPOS_CABECERA.every(({ leido }) => a.cabecera[leido] === b.cabecera[leido])
  );
}

/** Note shown under a field when the photo read something different from what is typed. */
function notaLeida(leido: string, escrito: string): string | null {
  const typed = escrito.trim();
  if (leido === '' || leido === typed) return null;
  return typed === '' ? `Leído de la foto: ${leido}` : `Leído de la foto: ${leido} · Escrito: ${typed}`;
}

const WARNING_KINDS: readonly FeedbackKind[] = ['conflict', 'key_reused', 'retry_pending', 'upload_interrupted'];
const RETRYABLE_KINDS: readonly FeedbackKind[] = ['nondurable', 'retry_pending'];

function bannerToneColor(tone: BannerTone, colors: { success: string; warning: string; danger: string }): string {
  switch (tone) {
    case 'ok':
      return colors.success;
    case 'warning':
      return colors.warning;
    default:
      return colors.danger;
  }
}

function initialDraft(props: FacturaProveedorEditorProps): FacturaDraft {
  if (props.record) return draftFromRecord(props.record);
  return createDraft({
    facturaId: props.facturaId,
    proveedorCodigo: props.proveedorCodigo,
    proveedorNombre: props.proveedorNombre,
  });
}

function errorMessage(error: unknown): string {
  return error instanceof FacturaError ? error.message : mapFacturaError(error as Error).message;
}

/** Acquires the durable controller for this account and invoice, then renders the editor bound to it. */
export default function FacturaProveedorEditor(props: FacturaProveedorEditorProps): React.JSX.Element {
  const { colors } = useTheme();
  const { facturaId, ownerId, record } = props;
  const [controller, setController] = useState<EditorController | null>(null);
  const [failed, setFailed] = useState<boolean>(false);
  const [attempt, setAttempt] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    let acquired: EditorController | null = null;
    facturaEditorService
      .acquire({
        uid: ownerId,
        facturaId,
        draft: initialDraft(props),
        savedDocumentPath: record?.documento_path ?? null,
      })
      .then(
        next => {
          acquired = next;
          if (cancelled) void next.close();
          else setController(next);
        },
        () => {
          if (!cancelled) setFailed(true);
        },
      );
    return () => {
      cancelled = true;
      // Leaving by any route (back gesture included) keeps unsaved content as a local draft.
      void acquired?.close();
    };
    // The seed only matters for the first acquisition of this account and invoice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, facturaId, attempt]);

  function retryOpen(): void {
    setFailed(false);
    setAttempt(current => current + 1);
  }

  if (controller === null) {
    return (
      <View style={[styles.center, { backgroundColor: colors.bg }]} testID="factura-editor-loading">
        {failed ? (
          <>
            <Text style={[styles.error, { color: colors.danger }]}>No se pudo abrir el editor. Inténtalo otra vez.</Text>
            <PressableScale onPress={retryOpen} style={[styles.bannerBtn, { borderColor: colors.danger }]} accessibilityRole="button">
              <Text style={[styles.bannerBtnText, { color: colors.danger }]}>Reintentar</Text>
            </PressableScale>
          </>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </View>
    );
  }

  return <EditorBody {...props} controller={controller} />;
}

function EditorBody(props: FacturaProveedorEditorProps & { controller: EditorController }): React.JSX.Element {
  const { controller, ownerId, onClose, onReload } = props;
  const { colors } = useTheme();
  const { isDesktop } = useDeviceSize();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { draft } = state;

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Banner | null>(null);
  const [busyDocument, setBusyDocument] = useState<boolean>(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [revisionOpen, setRevisionOpen] = useState<boolean>(false);
  const [revisionDirty, setRevisionDirty] = useState<boolean>(false);
  const [paso, setPaso] = useState<PasoFactura>('factura');
  const [etapa, setEtapa] = useState<EtapaRevision>('productos');
  const [masDatosPedido, setMasDatosPedido] = useState<boolean>(false);
  const [manualPedido, setManualPedido] = useState<boolean>(false);
  const [camaraToken, setCamaraToken] = useState<number | null>(null);
  const [modoCamara, setModoCamara] = useState<'reemplazar' | 'agregar'>('reemplazar');
  const [paginasLocales, setPaginasLocales] = useState<PaginaDocumento[]>([]);
  const camaraGeneracion = useRef(0);
  const camaraActual = useRef<number | null>(null);
  const [visorToken, setVisorToken] = useState<number | null>(null);
  const visorGeneracion = useRef(0);
  const visorActual = useRef<number | null>(null);
  const [fechaPickerAbierto, setFechaPickerAbierto] = useState<boolean>(false);
  const [proveedorPickerContext, setProveedorPickerContext] = useState<ProveedorPickerContext | null>(null);
  const proveedorGeneracion = useRef(0);
  const proveedorActual = useRef<ProveedorPickerContext | null>(null);
  const mountedRef = useRef(true);
  const liveContextRef = useRef({ controller, ownerId });
  liveContextRef.current = { controller, ownerId };
  const [cabeceraLeida, setCabeceraLeida] = useState<CabeceraOrigen | null>(null);
  const origen = useRef({ facturaId: draft.facturaId, sha256: draft.documento?.sha256 ?? null });
  origen.current = { facturaId: draft.facturaId, sha256: draft.documento?.sha256 ?? null };

  useEffect(() => () => {
    mountedRef.current = false;
    camaraActual.current = null;
    visorActual.current = null;
    proveedorActual.current = null;
  }, []);

  const activeProveedorPicker =
    proveedorPickerContext !== null &&
    proveedorPickerContext.controller === controller &&
    proveedorPickerContext.ownerId === ownerId
      ? proveedorPickerContext
      : null;

  function abrirProveedorPicker(): void {
    const live = liveContextRef.current;
    const currentState = live.controller.getState();
    if (currentState.closed || getFacturaSessionUid() !== live.ownerId) return;
    proveedorGeneracion.current += 1;
    const snapshot: ProveedorPickerContext = {
      epoch: proveedorGeneracion.current,
      controller: live.controller,
      ownerId: live.ownerId,
      facturaId: currentState.draft.facturaId,
      documentoSha256: currentState.draft.documento?.sha256 ?? null,
      version: currentState.draft.version,
      proveedorCodigo: currentState.draft.proveedorCodigo,
      proveedorNombre: currentState.draft.proveedorNombre,
    };
    proveedorActual.current = snapshot;
    setProveedorPickerContext(snapshot);
  }

  function cerrarProveedorPicker(): void {
    proveedorActual.current = null;
    setProveedorPickerContext(null);
  }

  function proveedorSeleccionVigente(captured: ProveedorPickerContext | null): boolean {
    if (!mountedRef.current || captured === null) return false;
    const active = proveedorActual.current;
    if (active === null || active.epoch !== captured.epoch) return false;
    const live = liveContextRef.current;
    if (live.ownerId !== captured.ownerId) return false;
    if (getFacturaSessionUid() !== captured.ownerId) return false;
    if (live.controller !== captured.controller) return false;
    const currentState = live.controller.getState();
    if (currentState.closed) return false;
    const currentDraft = currentState.draft;
    return (
      currentDraft.facturaId === captured.facturaId &&
      (currentDraft.documento?.sha256 ?? null) === captured.documentoSha256 &&
      currentDraft.version === captured.version &&
      currentDraft.proveedorCodigo === captured.proveedorCodigo &&
      currentDraft.proveedorNombre === captured.proveedorNombre
    );
  }

  function seleccionarProveedor(captured: ProveedorPickerContext | null, proveedor: Proveedor): void {
    if (!proveedorSeleccionVigente(captured)) {
      if (mountedRef.current && captured !== null && proveedorActual.current?.epoch === captured.epoch) {
        cerrarProveedorPicker();
      }
      return;
    }
    const codigo = proveedor.codigo.trim();
    const nombre = proveedor.nombre.trim();
    if (codigo === '' || nombre === '') return;
    const currentDraft = liveContextRef.current.controller.getState().draft;
    cerrarProveedorPicker();
    if (currentDraft.proveedorCodigo === codigo && currentDraft.proveedorNombre === nombre) return;
    edit(current => ({
      ...current,
      proveedorCodigo: codigo,
      proveedorNombre: nombre,
    }));
  }

  function visorVigente(): boolean {
    return visorToken !== null && visorActual.current === visorToken && getFacturaSessionUid() === ownerId;
  }

  function abrirVisor(): void {
    if (!draft.documento || getFacturaSessionUid() !== ownerId) return;
    visorGeneracion.current += 1;
    visorActual.current = visorGeneracion.current;
    setVisorToken(visorGeneracion.current);
  }

  function cerrarVisor(): void {
    visorActual.current = null;
    setVisorToken(null);
  }

  /** The review reports what it read; this only stores it for display, bound to this invoice and document. */
  function recibirCabecera(cabecera: CabeceraLeida | null): void {
    if (getFacturaSessionUid() !== ownerId) return;
    setCabeceraLeida(previa => {
      if (cabecera === null) return null;
      const next = { ...origen.current, cabecera };
      return previa !== null && sameOrigen(previa, next) ? previa : next;
    });
  }
  const recibirCabeceraActual = useRef(recibirCabecera);
  recibirCabeceraActual.current = recibirCabecera;
  const onCabeceraLeida = useCallback((cabecera: CabeceraLeida | null): void => recibirCabeceraActual.current(cabecera), []);

  function fotoVigente(): boolean {
    return camaraToken !== null && camaraActual.current === camaraToken && getFacturaSessionUid() === ownerId;
  }

  function abrirCamara(modo: 'reemplazar' | 'agregar' = 'reemplazar'): void {
    if (getFacturaSessionUid() !== ownerId) return;
    setModoCamara(modo);
    camaraGeneracion.current += 1;
    camaraActual.current = camaraGeneracion.current;
    setCamaraToken(camaraGeneracion.current);
  }

  function cerrarCamara(): void {
    camaraActual.current = null;
    setCamaraToken(null);
  }

  function refreshLists(): void {
    void queryClient.invalidateQueries({ queryKey: [...facturasQueryKey, 'lista'] });
    void queryClient.invalidateQueries({ queryKey: facturaBorradoresQueryKey(ownerId) });
  }

  function edit(update: (current: FacturaDraft) => FacturaDraft): void {
    controller.edit(update);
    setNotice(null);
  }

  function setField(field: keyof FacturaDraft, value: string): void {
    edit(current => ({ ...current, [field]: value }));
  }

  /** Manual supplier edits clear any linked database code atomically so name and code never diverge. */
  function setProveedorNombre(value: string): void {
    edit(current => ({
      ...current,
      proveedorNombre: value,
      proveedorCodigo: value === current.proveedorNombre ? current.proveedorCodigo : '',
    }));
  }

  function setLineaField(lineaId: string, field: keyof FacturaLineaDraft, value: string): void {
    edit(current => updateLinea(current, lineaId, { [field]: value }));
  }

  async function adjuntarResultado(picked: PickResult, origenPaginas?: readonly PaginaDocumento[]): Promise<void> {
    if (!picked.ok) {
      notify('No se pudo adjuntar', picked.error);
      return;
    }
    const outcome = await controller.attach(picked.bytes, picked.nombre);
    if (outcome.status === 'invalid') {
      notify('No se pudo adjuntar', outcome.message);
      return;
    }
    if (outcome.status === 'attached') {
      if (origenPaginas) {
        setPaginasLocales([...origenPaginas]);
      } else if (picked.paginas) {
        setPaginasLocales([...picked.paginas]);
      } else {
        const mime = detectDocumentMime(picked.bytes);
        setPaginasLocales(mime && mime.startsWith('image/') ? [{ bytes: picked.bytes, nombre: picked.nombre }] : []);
      }
    }
    setPreviewUrl(null);
    cerrarVisor();
    setNotice(outcome.status === 'attached' ? null : { tone: 'error', text: outcome.message });
  }

  async function cargarPaginaActualSiFalta(): Promise<PaginaDocumento[] | null> {
    if (paginasLocales.length > 0) return paginasLocales;
    if (draft.documento && draft.documento.mime.startsWith('image/')) {
      const url = await facturaRepository.urlDocumento(draft.documento.path);
      if (!url) return null;
      const response = await fetch(url);
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      return [{ bytes, nombre: draft.documento.nombre }];
    }
    return null;
  }

  async function agregarPaginas(nuevas: readonly PaginaDocumento[]): Promise<void> {
    if (getFacturaSessionUid() !== ownerId || nuevas.length === 0) return;
    const existentes = await cargarPaginaActualSiFalta();
    if (!existentes) {
      notify('No se pudo agregar la hoja', 'No se pudieron leer las hojas anteriores.');
      return;
    }
    const todas = [...existentes, ...nuevas];
    const combinado = await combinarPaginasEnPdf(todas);
    await adjuntarResultado(combinado, todas);
  }

  async function quitarPaginaLocal(indice: number): Promise<void> {
    if (getFacturaSessionUid() !== ownerId) return;
    const restantes = paginasLocales.filter((_, idx) => idx !== indice);
    if (restantes.length === 0) {
      handleRemoveDocument();
      return;
    }
    setBusyDocument(true);
    try {
      const combinado = await combinarPaginasEnPdf(restantes);
      await adjuntarResultado(combinado, restantes);
    } catch (error) {
      notify('No se pudo quitar la hoja', errorMessage(error));
    } finally {
      setBusyDocument(false);
    }
  }

  async function recibirFoto(picked: PickResult): Promise<void> {
    if (!fotoVigente()) return;
    cerrarCamara();
    setBusyDocument(true);
    try {
      await adjuntarResultado(picked);
    } catch (error) {
      notify('No se pudo adjuntar', errorMessage(error));
    } finally {
      setBusyDocument(false);
    }
  }

  async function recibirFotos(paginas: readonly PaginaDocumento[]): Promise<void> {
    if (!fotoVigente()) return;
    const modo = modoCamara;
    cerrarCamara();
    setBusyDocument(true);
    try {
      if (modo === 'agregar') {
        await agregarPaginas(paginas);
      } else {
        const combinado = await combinarPaginasEnPdf(paginas);
        await adjuntarResultado(combinado, paginas);
      }
    } catch (error) {
      notify('No se pudo adjuntar', errorMessage(error));
    } finally {
      setBusyDocument(false);
    }
  }

  function usarArchivo(): void {
    if (!fotoVigente()) return;
    const modo = modoCamara;
    cerrarCamara();
    if (modo === 'agregar') void handleAgregarHojaArchivo();
    else void handleAttach();
  }

  async function handleAgregarHojaArchivo(): Promise<void> {
    setBusyDocument(true);
    try {
      const picked = await pickFacturaImages();
      if (picked === null) return;
      if (!picked.ok) {
        notify('No se pudo adjuntar', picked.error);
        return;
      }
      await agregarPaginas(picked.paginas);
    } catch (error) {
      notify('No se pudo adjuntar', errorMessage(error));
    } finally {
      setBusyDocument(false);
    }
  }

  function abrirAgregarHoja(): void {
    if (Platform.OS === 'web') {
      void handleAgregarHojaArchivo();
      return;
    }
    abrirCamara('agregar');
  }

  async function handleAttach(): Promise<void> {
    setBusyDocument(true);
    try {
      const picked = await pickFacturaDocument();
      if (picked === null) return;
      await adjuntarResultado(picked);
    } catch (error) {
      notify('No se pudo adjuntar', errorMessage(error));
    } finally {
      setBusyDocument(false);
    }
  }

  function handleRemoveDocument(): void {
    setPaginasLocales([]);
    setPreviewUrl(null);
    cerrarVisor();
    edit(current => ({ ...current, documento: null }));
    void controller.sweep();
  }

  /** Resolves true only when the server confirmed the invoice. */
  async function handleSave(): Promise<boolean> {
    setErrors({});
    const outcome = await controller.save();
    switch (outcome.status) {
      case 'invalid':
        setErrors(outcome.errors);
        setNotice({ tone: 'error', text: 'Revisa los campos marcados en rojo.' });
        return false;
      case 'saved':
        setNotice({ tone: 'ok', text: outcome.replay ? REPLAYED_ON_SERVER : SAVED_ON_SERVER });
        refreshLists();
        void controller.sweep();
        return true;
      default:
        setNotice({ tone: 'error', text: outcome.message });
        return false;
    }
  }

  function irAPaso(destino: PasoFactura): void {
    const pasoDestino = normalizarPaso(destino);
    if (pasoDestino !== 'factura') {
      setRevisionOpen(true);
      setEtapa(pasoDestino);
    }
    setPaso(pasoDestino);
  }

  async function handleGuardarYContinuar(): Promise<void> {
    if (await handleSave()) irAPaso('productos');
  }

  /** The review reports its own stage changes; a hidden review must not pull the user off the form. */
  function cambiarEtapa(destino: EtapaRevision): void {
    const etapaDestino = normalizarEtapa(destino);
    setEtapa(etapaDestino);
    setPaso(actual => (actual === 'factura' ? actual : etapaDestino));
  }

  function seguirAMano(): void {
    setMasDatosPedido(true);
    setManualPedido(true);
    setPaso('factura');
  }

  async function finishClose(): Promise<void> {
    const outcome = await controller.close();
    if (outcome.status === 'closed') {
      refreshLists();
      onClose();
      return;
    }
    setNotice({ tone: 'error', text: outcome.message });
  }

  function handleClose(): void {
    if (state.saving || state.uploading || (!state.dirty && !revisionDirty)) {
      void finishClose();
      return;
    }
    confirm({
      title: 'Cerrar con cambios sin guardar',
      message: revisionDirty
        ? 'Tienes productos sin guardar que se perderán al cerrar. Guárdalos antes de salir.'
        : 'Los cambios se conservan como borrador en este dispositivo.',
      confirmText: 'Cerrar',
      cancelText: 'Seguir editando',
      onConfirm: finishClose,
    });
  }

  async function discardDraft(): Promise<void> {
    const outcome = await controller.discard(true);
    if (outcome.status === 'discarded') {
      refreshLists();
      onClose();
      return;
    }
    setNotice({ tone: 'error', text: 'message' in outcome ? outcome.message : 'No se pudo descartar el borrador.' });
  }

  function handleDiscard(): void {
    confirm({
      title: 'Descartar borrador',
      message: 'Se borra este borrador del dispositivo. No afecta lo que ya está guardado en el servidor.',
      confirmText: 'Descartar',
      cancelText: 'Seguir editando',
      destructive: true,
      onConfirm: discardDraft,
    });
  }

  function handleReload(): void {
    confirm({
      title: 'Recargar la factura',
      message: 'Se descartan tus cambios locales y se carga la factura guardada más reciente.',
      confirmText: 'Recargar',
      destructive: true,
      onConfirm: async () => {
        const outcome = await controller.discard(true);
        if (outcome.status === 'discarded') {
          refreshLists();
          onReload();
        } else {
          setNotice({ tone: 'error', text: 'message' in outcome ? outcome.message : 'No se pudo recargar la factura.' });
        }
      },
    });
  }

  const feedback = state.feedback;
  const banner: Banner | null = feedback
    ? { tone: WARNING_KINDS.includes(feedback.kind) ? 'warning' : 'error', text: feedback.message, kind: feedback.kind }
    : notice;
  const showInterrupted = state.interruptedUploads.length > 0 && feedback?.kind !== 'upload_interrupted';
  const canRetry = banner?.kind !== undefined && RETRYABLE_KINDS.includes(banner.kind);
  const canSave = (state.dirty || state.retryPending) && !state.saving && !state.uploading && !state.closed;
  const busy = busyDocument || state.uploading;
  const bannerColor = banner ? bannerToneColor(banner.tone, colors) : colors.danger;
  const isForeignCurrency = draft.moneda !== '' && draft.moneda !== 'USD';
  let deviceStatus: string | null = null;
  if (state.dirty) deviceStatus = state.localSaved ? SAVED_ON_DEVICE : UNSAVED_ON_DEVICE;

  const guardada = draft.version >= 1;
  const conDocumento = draft.documento !== null;
  const hayErroresLineas = Boolean(errors.lineas) || Object.keys(errors).some(key => key.includes(':'));
  const manualObligatorio = draft.lineas.length > 0 || hayErroresLineas;
  const manualAbierto = manualPedido || manualObligatorio;
  const masDatosObligatorio =
    draft.numeroControl !== '' ||
    draft.notas !== '' ||
    Boolean(errors.numeroControl || errors.notas) ||
    manualObligatorio;
  const masDatosAbierto = masDatosPedido || manualPedido || masDatosObligatorio;
  const leida =
    cabeceraLeida !== null && cabeceraLeida.facturaId === draft.facturaId && cabeceraLeida.sha256 === (draft.documento?.sha256 ?? null)
      ? cabeceraLeida.cabecera
      : null;
  const leidaActual = useRef(leida);
  leidaActual.current = leida;
  const completables = CAMPOS_CABECERA.filter(({ campo, leido }) => valorLeido(leida, leido) !== '' && draft[campo].trim() === '');
  const numero = draft.numeroDocumento.trim();
  const numeroLeido = valorLeido(leida, 'numeroDocumento');
  let titulo = 'Factura de proveedor';
  if (numero !== '') titulo = `Factura ${numero}`;
  else if (numeroLeido !== '') titulo = `Factura ${numeroLeido} (leída)`;
  const encabezado = [titulo, draft.proveedorNombre.trim()].filter(parte => parte !== '').join(' · ');

  let estado: React.ComponentProps<typeof FacturaEstadoPill> = { texto: 'Borrador', tono: 'neutro' };
  if (state.dirty) estado = { texto: 'Sin guardar', tono: 'aviso' };
  else if (guardada) estado = { texto: 'Guardada', tono: 'ok' };

  /** Explicit, confirmed: fills only fields that are still empty when the user confirms, never saves. */
  function completarVacios(): void {
    const vigente = leidaActual.current;
    if (vigente === null || getFacturaSessionUid() !== ownerId) return;
    edit(current => {
      const next = { ...current };
      let changed = false;
      for (const { campo, leido } of CAMPOS_CABECERA) {
        const read = valorLeido(vigente, leido);
        if (read !== '' && current[campo].trim() === '') {
          next[campo] = read;
          if (campo === 'proveedorNombre') next.proveedorCodigo = '';
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }

  function pedirCompletarVacios(): void {
    confirm({
      title: 'Completar con lo leído',
      message: ADOPTION_WARNING,
      confirmText: 'Completar',
      cancelText: 'Ahora no',
      onConfirm: completarVacios,
    });
  }

  function alternarMasDatos(): void {
    if (masDatosAbierto && !masDatosObligatorio) {
      setMasDatosPedido(false);
      setManualPedido(false);
      return;
    }
    setMasDatosPedido(true);
  }

  // One primary action for the form step: continue when already saved, otherwise save (and move to Productos with a document).
  let primaria: PrimaryAction = {
    texto: canSave || state.saving ? 'Guardar factura' : 'Sin cambios',
    icono: 'save',
    onPress: handleSave,
    testID: 'factura-save',
    habilitada: canSave,
  };
  if (conDocumento && guardada && !canSave && !state.saving) {
    primaria = {
      texto: 'Continuar',
      icono: 'arrow-right',
      onPress: () => irAPaso('productos'),
      testID: 'factura-abrir-revision',
      habilitada: !state.uploading,
    };
  } else if (conDocumento) {
    primaria = {
      texto: 'Guardar y continuar',
      icono: 'save',
      onPress: handleGuardarYContinuar,
      testID: 'factura-save',
      habilitada: canSave,
    };
  }

  const proveedorCodigoTrim = draft.proveedorCodigo.trim();
  const hasSelectedSupplier = proveedorCodigoTrim !== '';
  const proveedorLeido = notaLeida(valorLeido(leida, 'proveedorNombre'), draft.proveedorNombre);
  const hayAvisos = !guardada || banner !== null || showInterrupted || deviceStatus !== null;

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      testID="factura-editor"
    >
      <View style={[styles.header, { borderBottomColor: colors.border }]} testID="factura-header">
        <View style={styles.headerRow}>
          <PressableScale
            onPress={handleClose}
            hitSlop={8}
            activeScale={pressScale.icon}
            style={styles.backBtn}
            accessibilityRole="button"
            accessibilityLabel="Cerrar factura"
            testID="factura-close"
          >
            <Feather name="chevron-left" size={22} color={colors.text} />
          </PressableScale>
          <View style={styles.headerText}>
            <Text testID="factura-title" style={[styles.title, { color: colors.text }]} numberOfLines={1}>{isDesktop ? encabezado : titulo}</Text>
            {!isDesktop && draft.proveedorNombre.trim() !== '' ? (
              <Text testID="factura-supplier-title" style={[styles.secondaryText, { color: colors.textMuted }]} numberOfLines={1}>{draft.proveedorNombre}</Text>
            ) : null}
          </View>
          <FacturaEstadoPill texto={estado.texto} tono={estado.tono} />
        </View>
        {revisionDirty ? (
          <View style={styles.headerEstado}>
            <View style={[styles.pillRevision, { borderColor: colors.warning }]} testID="factura-revision-pill" accessibilityLiveRegion="polite">
              <Feather name="alert-circle" size={12} color={colors.warning} />
              <Text style={[styles.pillRevisionTexto, { color: colors.warning }]}>Productos sin guardar</Text>
            </View>
          </View>
        ) : null}
      </View>

      <FacturaPasos seleccionado={paso} onSeleccionar={irAPaso} deshabilitados={guardada ? [] : REVIEW_STEPS} />

      {hayAvisos ? (
        <View style={[styles.avisos, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
          <View style={[styles.avisosInner, isDesktop && styles.desktopInner]}>
            {!guardada ? (
              <Text style={[styles.hint, { color: colors.textMuted }]}>
                Guarda la factura para pasar a Productos. Si no subes foto, puedes guardarla sin ese paso.
              </Text>
            ) : null}
            {banner ? (
              <View style={[styles.banner, { borderColor: bannerColor, backgroundColor: colors.bg }]} testID="factura-banner" accessibilityLiveRegion="polite">
                <Text style={[styles.bannerText, { color: bannerColor }]}>{banner.text}</Text>
                {canRetry ? (
                  <PressableScale onPress={handleSave} style={[styles.bannerBtn, { borderColor: bannerColor }]} accessibilityRole="button" testID="factura-retry">
                    <Text style={[styles.bannerBtnText, { color: bannerColor }]}>Reintentar</Text>
                  </PressableScale>
                ) : null}
                {banner.kind === 'conflict' ? (
                  <PressableScale onPress={handleReload} style={[styles.bannerBtn, { borderColor: bannerColor }]} accessibilityRole="button" testID="factura-reload">
                    <Text style={[styles.bannerBtnText, { color: bannerColor }]}>Recargar factura del servidor</Text>
                  </PressableScale>
                ) : null}
              </View>
            ) : null}
            {showInterrupted ? (
              <View style={[styles.banner, { borderColor: colors.warning, backgroundColor: colors.bg }]} testID="factura-carga-interrumpida">
                <Text style={[styles.bannerText, { color: colors.warning }]}>{UPLOAD_INTERRUPTED}</Text>
              </View>
            ) : null}
            {deviceStatus ? (
              <Text style={[styles.hint, { color: colors.textMuted }]} testID="factura-estado-local">{deviceStatus}</Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Both panels stay mounted: hiding the review must not drop its unsaved edits or dirty signal. */}
      <View style={[styles.flex, paso !== 'factura' && styles.oculto]}>
        <ScrollView contentContainerStyle={[styles.scroll, isDesktop && styles.desktopInner]} keyboardShouldPersistTaps="handled">
          <View style={styles.bloque}>
            <Text style={[styles.section, { color: colors.textMuted }]}>FOTO O PDF DE LA FACTURA</Text>
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              {draft.documento ? (
                <>
                  <PressableScale
                    onPress={abrirVisor}
                    dimmed={busy}
                    disabled={busy}
                    style={[styles.docRow, { borderColor: colors.border, backgroundColor: colors.bg }]}
                    accessibilityRole="button"
                    accessibilityLabel="Ver la factura"
                    testID="factura-ver-documento"
                  >
                    <View style={[styles.miniatura, { backgroundColor: colors.surfaceAlt }]} testID={previewUrl ? 'factura-documento-miniatura' : undefined}>
                      {previewUrl ? (
                        <Image source={{ uri: previewUrl }} style={styles.preview} contentFit="cover" onError={() => setPreviewUrl(null)} />
                      ) : (
                        <Feather name={draft.documento.mime === 'application/pdf' ? 'file-text' : 'image'} size={22} color={colors.textMuted} />
                      )}
                    </View>
                    <View style={styles.docTexts}>
                      <Text style={[styles.docName, { color: colors.text }]} numberOfLines={1}>{tituloDocumento(draft.documento.mime)}</Text>
                      <Text style={[styles.hint, { color: colors.textMuted }]}>Toca para ver</Text>
                    </View>
                    <Feather name="eye" size={18} color={colors.textMuted} />
                  </PressableScale>
                  <View style={styles.actionsRow}>
                    <PressableScale onPress={() => abrirCamara('reemplazar')} disabled={busy || state.saving} dimmed={busy || state.saving} style={[styles.actionBtn, { borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel="Tomar otra foto" testID="factura-tomar-foto">
                      <Feather name="camera" size={16} color={colors.text} />
                      <Text style={[styles.actionText, { color: colors.text }]} numberOfLines={1}>Tomar otra</Text>
                    </PressableScale>
                    {draft.documento.mime.startsWith('image/') || paginasLocales.length > 0 ? (
                      <PressableScale onPress={abrirAgregarHoja} disabled={busy || state.saving} dimmed={busy || state.saving} style={[styles.actionBtnWide, { borderColor: colors.primary, backgroundColor: colors.primaryFaded }]} accessibilityRole="button" testID="factura-agregar-hoja">
                        <Feather name="plus" size={16} color={colors.primary} />
                        <Text style={[styles.actionText, { color: colors.primary }]} numberOfLines={1}>Agregar hoja</Text>
                      </PressableScale>
                    ) : null}
                    <PressableScale onPress={handleAttach} dimmed={busy} disabled={busy} style={[styles.actionBtnWide, { borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel="Subir otro archivo" testID="factura-replace">
                      <Feather name="upload" size={16} color={colors.text} />
                      <Text style={[styles.actionText, { color: colors.text }]} numberOfLines={1}>Subir archivo</Text>
                    </PressableScale>
                    <PressableScale onPress={handleRemoveDocument} dimmed={busy} disabled={busy} style={[styles.actionBtn, { borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel="Quitar documento" testID="factura-quitar-documento">
                      <Feather name="x" size={16} color={colors.danger} />
                      <Text style={[styles.actionText, { color: colors.danger }]} numberOfLines={1}>Quitar</Text>
                    </PressableScale>
                  </View>
                  {paginasLocales.length >= 2 ? (
                    <View testID="factura-paginas-lista" style={styles.docActionsRow}>
                      {paginasLocales.map((_, idx) => (
                        <PressableScale
                          key={`hoja-${idx + 1}`}
                          onPress={() => { void quitarPaginaLocal(idx); }}
                          disabled={busy}
                          dimmed={busy}
                          accessibilityRole="button"
                          accessibilityLabel={`Quitar hoja ${idx + 1}`}
                          testID={`factura-pagina-quitar-${idx + 1}`}
                          style={[styles.pageChip, { borderColor: colors.border, backgroundColor: colors.bg }]}
                        >
                          <Text style={[styles.pageChipText, { color: colors.text }]}>{`Hoja ${idx + 1}`}</Text>
                          <Feather name="x" size={12} color={colors.textMuted} />
                        </PressableScale>
                      ))}
                    </View>
                  ) : null}
                </>
              ) : (
                <View style={styles.docActionsRow}>
                  <PressableScale
                    onPress={() => abrirCamara('reemplazar')}
                    disabled={busy || state.saving}
                    dimmed={busy || state.saving}
                    style={[
                      isDesktop ? styles.attachBtn : styles.attachBtnPhone,
                      styles.flex,
                      { borderColor: colors.primary, backgroundColor: colors.primaryFaded },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Tomar foto"
                    testID="factura-tomar-foto"
                  >
                    <Feather name="camera" size={18} color={colors.primary} />
                    <Text style={[isDesktop ? styles.attachText : styles.attachTextPhone, { color: colors.primary }]}>Tomar foto</Text>
                  </PressableScale>
                  <PressableScale
                    onPress={handleAttach}
                    dimmed={busy}
                    disabled={busy}
                    style={[
                      isDesktop ? styles.attachBtn : styles.attachBtnPhone,
                      styles.flex,
                      { borderColor: colors.border, backgroundColor: colors.bg },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Subir foto o PDF"
                    testID="factura-attach"
                  >
                    {busy ? <ActivityIndicator color={colors.primary} /> : <Feather name="upload" size={16} color={colors.text} />}
                    <Text style={[isDesktop ? styles.attachText : styles.attachTextPhone, { color: colors.text }]}>Subir foto o PDF</Text>
                  </PressableScale>
                </View>
              )}
              <Text style={[styles.hint, { color: colors.textMuted }]}>Privado · máx. 10 MB · puedes combinar varias hojas en PDF · se lee solo si lo pides</Text>
            </View>
          </View>

          <View style={styles.bloque}>
            <Text style={[styles.section, { color: colors.textMuted }]}>DATOS DE LA FACTURA</Text>
            <View style={[styles.card, styles.cardCampos, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <View style={styles.field}>
                <Text style={[styles.label, { color: colors.textMuted }]}>Proveedor</Text>
                <View
                  style={[
                    styles.selector,
                    { borderColor: errors.proveedorNombre ? colors.danger : colors.border, backgroundColor: colors.bg },
                  ]}
                >
                  <TextInput
                    style={[styles.selectorInput, { color: colors.text }]}
                    value={draft.proveedorNombre}
                    testID="factura-field-proveedorNombre"
                    accessibilityLabel="Proveedor"
                    onChangeText={setProveedorNombre}
                    placeholder="Escribe o elige un proveedor"
                    placeholderTextColor={colors.textMuted}
                    autoCorrect={false}
                  />
                  <PressableScale
                    onPress={abrirProveedorPicker}
                    disabled={state.closed}
                    dimmed={state.closed}
                    style={[styles.selectorBtn, { borderLeftColor: colors.border }]}
                    accessibilityRole="button"
                    accessibilityLabel={hasSelectedSupplier ? 'Cambiar proveedor existente' : 'Elegir proveedor existente'}
                    testID="factura-elegir-proveedor"
                  >
                    <Feather name="users" size={14} color={colors.primary} />
                    <Text style={[styles.secondaryText, { color: colors.primary }]}>
                      {hasSelectedSupplier ? 'Cambiar' : 'Elegir'}
                    </Text>
                  </PressableScale>
                </View>
                {hasSelectedSupplier ? (
                  <Text testID="factura-proveedor-codigo" style={[styles.supplierCode, { color: colors.textMuted }]} numberOfLines={1}>
                    {`Registrado · ${proveedorCodigoTrim}`}
                  </Text>
                ) : null}
                {errors.proveedorNombre ? <Text style={[styles.error, { color: colors.danger }]}>{errors.proveedorNombre}</Text> : null}
                {proveedorLeido ? (
                  <Text testID="factura-leido-proveedorNombre" style={[styles.leido, { color: colors.primary }]}>
                    {proveedorLeido}
                  </Text>
                ) : null}
              </View>
              <View style={isDesktop ? styles.fieldRow : styles.fieldStack}>
                <View style={isDesktop ? styles.flex : undefined}>
                  <Field label="Número de factura" testID="factura-field-numeroDocumento" value={draft.numeroDocumento} error={errors.numeroDocumento} leido={notaLeida(valorLeido(leida, 'numeroDocumento'), draft.numeroDocumento)} onChangeText={t => setField('numeroDocumento', t)} />
                </View>
                <View style={isDesktop ? styles.flex : undefined}>
                  <View style={styles.field}>
                    <Text style={[styles.label, { color: colors.textMuted }]}>Fecha</Text>
                    <PressableScale
                      onPress={() => setFechaPickerAbierto(true)}
                      style={[
                        styles.dateBtn,
                        { borderColor: errors.fechaDocumento ? colors.danger : colors.border, backgroundColor: colors.bg },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Seleccionar fecha en calendario"
                      testID="factura-fecha-calendario"
                    >
                      <TextInput
                        style={[styles.dateInputText, { color: colors.text }]}
                        value={draft.fechaDocumento}
                        testID="factura-field-fechaDocumento"
                        accessibilityLabel="Fecha"
                        onChangeText={t => setField('fechaDocumento', t)}
                        placeholder="Seleccionar fecha"
                        placeholderTextColor={colors.textMuted}
                        showSoftInputOnFocus={false}
                        caretHidden
                        pointerEvents="none"
                      />
                      <Feather name="calendar" size={16} color={colors.primary} />
                    </PressableScale>
                    {errors.fechaDocumento ? <Text style={[styles.error, { color: colors.danger }]}>{errors.fechaDocumento}</Text> : null}
                    {notaLeida(valorLeido(leida, 'fechaEmision'), draft.fechaDocumento) ? (
                      <Text testID="factura-leido-fechaDocumento" style={[styles.leido, { color: colors.primary }]}>
                        {notaLeida(valorLeido(leida, 'fechaEmision'), draft.fechaDocumento)}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </View>
              {completables.length > 0 ? (
                <PressableScale onPress={pedirCompletarVacios} style={[styles.secondaryBtn, { borderColor: colors.primary, backgroundColor: colors.primaryFaded }]} accessibilityRole="button" testID="factura-completar-leido">
                  <Feather name="check" size={14} color={colors.primary} />
                  <Text style={[styles.secondaryText, { color: colors.primary }]}>Completar con lo leído</Text>
                </PressableScale>
              ) : null}
            </View>
          </View>

          <View style={styles.disclosureBlock}>
            <PressableScale
              onPress={alternarMasDatos}
              style={[styles.disclosureToggle, { borderColor: colors.border, backgroundColor: colors.surface }]}
              accessibilityRole="button"
              accessibilityState={{ expanded: masDatosAbierto }}
              testID="factura-mas-datos"
            >
              <Feather name={masDatosAbierto ? 'chevron-down' : 'chevron-right'} size={16} color={colors.text} />
              <View style={styles.flex}>
                <Text style={[styles.secondaryText, { color: colors.text }]}>Más datos</Text>
                <Text style={[styles.hint, { color: colors.textMuted }]}>Control, notas o productos a mano</Text>
              </View>
            </PressableScale>

            {masDatosAbierto ? (
              <View style={styles.masDatosBody}>
                <Field label="Número de control" testID="factura-field-numeroControl" value={draft.numeroControl} error={errors.numeroControl} onChangeText={t => setField('numeroControl', t)} />
                <Field label="Notas" testID="factura-field-notas" value={draft.notas} error={errors.notas} multiline onChangeText={t => setField('notas', t)} />
                <Text style={[styles.hint, { color: colors.textMuted }]}>
                  {`Importes en USD. Moneda del documento: ${draft.moneda || 'sin indicar'}.`}
                  {isForeignCurrency ? ' Se muestran tal como están en el documento, sin convertir.' : ''}
                </Text>
                {errors.moneda ? <Text style={[styles.error, { color: colors.danger }]}>{errors.moneda}</Text> : null}

                {manualAbierto ? (
                  <View style={styles.manualSection}>
                    <Text style={[styles.section, { color: colors.textMuted }]}>{`PRODUCTOS A MANO (${draft.lineas.length})`}</Text>
                    {errors.lineas ? <Text style={[styles.error, { color: colors.danger }]}>{errors.lineas}</Text> : null}
                    {draft.lineas.map((linea, index) => {
                      const id = `factura-linea-${index}`;
                      return (
                        <View key={linea.lineaId} testID={id} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                          <View style={styles.lineaHeader}>
                            <Text style={[styles.lineaTitle, { color: colors.text }]}>{`Producto ${index + 1}`}</Text>
                            <PressableScale onPress={() => edit(current => removeLinea(current, linea.lineaId))} hitSlop={8} activeScale={pressScale.icon} accessibilityRole="button" accessibilityLabel={`Quitar producto ${index + 1}`} testID={`${id}-quitar`}>
                              <Feather name="trash-2" size={16} color={colors.danger} />
                            </PressableScale>
                          </View>
                          <Field label="Código del proveedor" testID={`${id}-codigoProveedor`} value={linea.codigoProveedor} error={errors[`${linea.lineaId}:codigoProveedor`]} onChangeText={t => setLineaField(linea.lineaId, 'codigoProveedor', t)} />
                          <Field label="Código del producto" testID={`${id}-codigoProducto`} value={linea.codigoProducto} error={errors[`${linea.lineaId}:codigoProducto`]} onChangeText={t => setLineaField(linea.lineaId, 'codigoProducto', t)} />
                          <Field label="Descripción" testID={`${id}-descripcion`} value={linea.descripcion} error={errors[`${linea.lineaId}:descripcion`]} onChangeText={t => setLineaField(linea.lineaId, 'descripcion', t)} />
                          <Field label="Cantidad" testID={`${id}-cantidad`} value={linea.cantidad} error={errors[`${linea.lineaId}:cantidad`]} keyboardType="decimal-pad" onChangeText={t => setLineaField(linea.lineaId, 'cantidad', t)} />
                          <Field label="Unidad" testID={`${id}-unidad`} value={linea.unidad} error={errors[`${linea.lineaId}:unidad`]} onChangeText={t => setLineaField(linea.lineaId, 'unidad', t)} />
                          <Field label="Costo unitario (USD)" testID={`${id}-costoUnitario`} value={linea.costoUnitario} error={errors[`${linea.lineaId}:costoUnitario`]} keyboardType="decimal-pad" onChangeText={t => setLineaField(linea.lineaId, 'costoUnitario', t)} />
                          <Field label="Total (USD)" testID={`${id}-total`} value={linea.total} error={errors[`${linea.lineaId}:total`]} keyboardType="decimal-pad" onChangeText={t => setLineaField(linea.lineaId, 'total', t)} />
                          <Field label="Nota" testID={`${id}-nota`} value={linea.nota} error={errors[`${linea.lineaId}:nota`]} onChangeText={t => setLineaField(linea.lineaId, 'nota', t)} />
                        </View>
                      );
                    })}
                    <PressableScale onPress={() => edit(current => addLinea(current, newUuid(), {}))} style={[styles.attachBtn, { borderColor: colors.primary, backgroundColor: colors.primaryFaded }]} accessibilityRole="button" testID="factura-add-linea">
                      <Feather name="plus" size={16} color={colors.primary} />
                      <Text style={[styles.attachText, { color: colors.primary }]}>Agregar producto</Text>
                    </PressableScale>
                    <Text style={[styles.hint, { color: colors.textMuted }]}>
                      Cada producto se guarda tal como aparece en la factura, aunque el código se repita.
                    </Text>
                  </View>
                ) : (
                  <PressableScale onPress={() => setManualPedido(true)} style={[styles.secondaryBtn, { borderColor: colors.border }]} accessibilityRole="button" testID="factura-manual-toggle">
                    <Feather name="edit-3" size={14} color={colors.text} />
                    <Text style={[styles.secondaryText, { color: colors.text }]}>Escribir productos a mano</Text>
                  </PressableScale>
                )}
              </View>
            ) : null}
          </View>

          {guardada && !conDocumento ? (
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              {!state.dirty ? <Text style={[styles.hint, { color: colors.textMuted }]}>{MANUAL_SAVED}</Text> : null}
              <PressableScale onPress={() => irAPaso('productos')} style={[styles.secondaryBtn, { borderColor: colors.border }]} accessibilityRole="button" testID="factura-abrir-revision">
                <Feather name="check-square" size={14} color={colors.text} />
                <Text style={[styles.secondaryText, { color: colors.text }]}>Revisar productos sin foto</Text>
              </PressableScale>
            </View>
          ) : null}
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.bg, paddingBottom: Math.max(12, insets.bottom) }]}>
          <View style={[styles.footerInner, isDesktop && styles.desktopInner]}>
            <PressableScale
              onPress={handleDiscard}
              dimmed={state.saving || state.uploading}
              disabled={state.saving || state.uploading}
              style={[styles.discardBtn, { borderColor: colors.border }]}
              accessibilityRole="button"
              accessibilityLabel="Descartar borrador"
              testID="factura-discard"
            >
              <Feather name="trash-2" size={14} color={colors.danger} />
              <Text style={[styles.secondaryText, { color: colors.danger }]}>Descartar</Text>
            </PressableScale>
            <PressableScale
              onPress={primaria.onPress}
              dimmed={!primaria.habilitada}
              disabled={!primaria.habilitada}
              style={[styles.saveBtn, { backgroundColor: colors.primary }]}
              accessibilityRole="button"
              testID={primaria.testID}
            >
              {state.saving ? <ActivityIndicator color={colors.onPrimary} /> : <Feather name={primaria.icono} size={16} color={colors.onPrimary} />}
              <Text style={[styles.saveText, { color: colors.onPrimary }]}>{primaria.texto}</Text>
            </PressableScale>
          </View>
        </View>
      </View>

      <FacturaCamaraFoto
        visible={camaraToken !== null}
        multiHoja
        hojasPrevias={modoCamara === 'agregar' ? Math.max(1, paginasLocales.length) : 0}
        estaVigente={fotoVigente}
        onClose={cerrarCamara}
        onCapturada={recibirFoto}
        onCapturadas={recibirFotos}
        onElegirArchivo={usarArchivo}
        onNoDisponible={usarArchivo}
      />

      <FacturaDocumentoVisor
        visible={visorToken !== null && draft.documento !== null}
        documento={draft.documento ? { path: draft.documento.path, mime: draft.documento.mime, sha256: draft.documento.sha256, nombre: draft.documento.nombre } : null}
        obtenerUrl={path => facturaRepository.urlDocumento(path)}
        estaVigente={visorVigente}
        onClose={cerrarVisor}
        onUrlLista={setPreviewUrl}
      />

      <DatePickerModal
        visible={fechaPickerAbierto}
        value={draft.fechaDocumento}
        title="Fecha de la factura"
        onSelect={iso => setField('fechaDocumento', iso)}
        onClear={() => setField('fechaDocumento', '')}
        onClose={() => setFechaPickerAbierto(false)}
      />

      <ProveedorPickerModal
        visible={activeProveedorPicker !== null}
        onClose={cerrarProveedorPicker}
        onSelect={proveedor => seleccionarProveedor(activeProveedorPicker, proveedor)}
        testID="factura-proveedor-picker"
      />

      {revisionOpen && guardada ? (
        <View style={[styles.flex, paso === 'factura' && styles.oculto]}>
          <FacturaRevisionView
            etapa={etapa}
            onEtapaChange={cambiarEtapa}
            onSeguirManual={seguirAMano}
            facturaId={draft.facturaId}
            ownerId={ownerId}
            facturaVersion={draft.version}
            documento={draft.documento}
            editorDirty={state.dirty}
            onDirtyChange={setRevisionDirty}
            onCabeceraLeida={onCabeceraLeida}
            onVerDocumento={abrirVisor}
          />
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  header: { paddingLeft: 8, paddingRight: 16, paddingVertical: 8, gap: 4, borderBottomWidth: 0.5 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerEstado: { flexDirection: 'row', paddingLeft: 52 },
  backBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: scaleFont(15), fontFamily: 'JetBrainsMono_700Bold' },
  avisos: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 0.5 },
  avisosInner: { gap: 8 },
  desktopInner: { maxWidth: 720, width: '100%', alignSelf: 'center' },
  oculto: { display: 'none' },
  scroll: { padding: 16, gap: 16, paddingBottom: 24 },
  bloque: { gap: 8 },
  section: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 1 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  cardCampos: { gap: 12 },
  docRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 12, padding: 8 },
  docTexts: { flex: 1, minWidth: 0, gap: 2 },
  docActionsRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, flexWrap: 'wrap' },
  actionsRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  actionBtn: { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 12, paddingHorizontal: 4, paddingVertical: 8 },
  actionBtnWide: { flex: 1.3, minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 12, paddingHorizontal: 4, paddingVertical: 8 },
  actionText: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium' },
  fieldRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  fieldStack: { gap: 12 },
  field: { gap: 4 },
  selector: { minHeight: 44, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  selectorInput: { flex: 1, minWidth: 0, minHeight: 44, fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_400Regular', paddingHorizontal: 12, paddingVertical: 8 },
  selectorBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, borderLeftWidth: 1 },
  supplierCode: { fontSize: scaleFont(12), lineHeight: scaleFont(17), fontFamily: 'JetBrainsMono_500Medium' },
  label: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium' },
  input: { minHeight: 44, fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_400Regular', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  dateBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  dateInputText: { flex: 1, fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_400Regular', padding: 0 },
  inputMultiline: { minHeight: 64, textAlignVertical: 'top' },
  error: { fontSize: scaleFont(12), lineHeight: scaleFont(17), fontFamily: 'JetBrainsMono_400Regular' },
  hint: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_400Regular', lineHeight: scaleFont(17) },
  banner: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  bannerText: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium', lineHeight: scaleFont(17) },
  bannerBtn: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  bannerBtnText: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_700Bold' },
  docName: { fontSize: scaleFont(14), lineHeight: scaleFont(20), fontFamily: 'JetBrainsMono_700Bold' },
  secondaryBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  secondaryText: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium' },
  pageChip: { minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 0.5, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  pageChipText: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_500Medium' },
  attachBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  attachBtnPhone: { minHeight: 56, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 8 },
  attachText: { fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_700Bold', textAlign: 'center' },
  attachTextPhone: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_700Bold', textAlign: 'center' },
  disclosureBlock: { gap: 12 },
  disclosureToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  masDatosBody: { gap: 12 },
  manualSection: { gap: 8 },
  preview: { width: '100%', height: '100%' },
  miniatura: { width: 48, height: 48, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  leido: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium', lineHeight: scaleFont(17) },
  pillRevision: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4 },
  pillRevisionTexto: { fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_500Medium' },
  lineaHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  lineaTitle: { fontSize: scaleFont(13), fontFamily: 'JetBrainsMono_700Bold' },
  footer: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 0.5 },
  footerInner: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  discardBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  saveBtn: { minHeight: 48, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12, paddingVertical: 8 },
  saveText: { fontSize: scaleFont(14), fontFamily: 'JetBrainsMono_700Bold' },
});
