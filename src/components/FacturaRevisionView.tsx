import * as React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeContext';
import { useDeviceSize } from '../hooks/useDeviceSize';
import { newUuid } from '../lib/facturaDocumentoPicker';
import type { ExtraccionRow, FacturaRevisionRepository } from '../lib/facturaRevisionRepository';
import { mensajeErrorMaterializacion } from '../lib/facturaMaterializacionError';
import type { AsociacionRevision, Bloqueo, CodigoBloqueo, CorreccionesLinea, DecisionCabecera, FacturaEfectiva, RevisionContenido } from '../lib/facturaRevision';
import type { Producto } from '../lib/producto';
import {
  accionPrincipal,
  agruparBloqueos,
  edicionesElegirProducto,
  estadoLinea,
  lineasSinPrecioVenta,
  pendientesDeLinea,
  resumenLineas,
  siguientePorRevisar,
  type AccionPrincipalId,
  type EstadoLinea,
  type EtapaRevision,
  type SituacionRevision,
  type VerificacionCodigo,
} from '../lib/facturaRevisionPasos';
import { facturaRevisionRepository, useFacturaRevision, type EstadoVisible, type UseFacturaRevisionParams } from '../hooks/useFacturaRevision';
import { getFacturaSessionUid } from '../hooks/useFacturasProveedor';
import { supabase } from '../lib/supabase';
import { notify } from '../lib/notify';
import { apartarEnBorrador, reanudarBorradorCompra, type ProductoApartado } from '../hooks/useBorradores';
import { resolverPrecioVenta } from '../lib/facturaRevision';
import { codigoHybrid } from '../lib/textoHybrid';
import FacturaRevisionCabecera, { Boton, BotonDespliegue, ConfirmacionesCompra, EtiquetaSeccion, Entrada, ListasTecnicasCabecera, Segmentado, Tarjeta, Texto, avisoImporteOculto, formatoUsdExacto } from './FacturaRevisionCabecera';
import FacturaRevisionLinea from './FacturaRevisionLinea';
import FacturaRevisionPos from './FacturaRevisionPos';
import FacturaProductosSkeleton from './FacturaProductosSkeleton';
import ProductoPickerModal from './ProductoPickerModal';

export type { EtapaRevision } from '../lib/facturaRevisionPasos';

export interface CabeceraLeida {
  proveedorNombre: string | null;
  numeroDocumento: string | null;
  fechaEmision: string | null;
}

export interface FacturaRevisionViewProps {
  /** Current effective source values for display; receiving them must never mutate the invoice draft. */
  onCabeceraLeida?: (cabecera: CabeceraLeida | null) => void;
  /** Opens the shell's context-bound document viewer without starting extraction. */
  onVerDocumento?: () => void;
  /**
   * Stage the shell shows. When absent the review keeps its own stage; either way every change is reported.
   * Layout contract: the review owns its scrolling body and its sticky footer (the root is `flex: 1`), so the host must
   * not wrap it in another ScrollView. Keep it mounted between steps: unsaved edits and typed prices live inside it.
   */
  etapa?: EtapaRevision;
  onEtapaChange?: (etapa: EtapaRevision) => void;
  /** Offered next to a failed or unavailable reading so the person can continue with the manual invoice. */
  onSeguirManual?: () => void;
  facturaId: string;
  ownerId: string;
  /** Saved invoice version the review is based on (0 = not saved yet). */
  facturaVersion: number;
  documento: { path: string; mime: string; sha256: string; nombre: string } | null;
  /** True while the manual editor has unsaved changes. */
  editorDirty: boolean;
  repository?: FacturaRevisionRepository;
  getSessionUid?: () => string | null;
  newId?: () => string;
  onDirtyChange?: (dirty: boolean) => void;
  /** Stock reader for the read-only Hybrid impact; defaults to the shared `fetchExistencias`. */
  leerExistencias?: UseFacturaRevisionParams['leerExistencias'];
  /** Writes a set-aside product to the separate purchase draft; defaults to `apartarEnBorrador`. */
  apartar?: (producto: ProductoApartado) => Promise<number>;
}

const BLOQUEOS: Record<CodigoBloqueo, string> = {
  moneda_desconocida: 'La moneda del documento es desconocida.',
  moneda_sin_tasa_aprobada: 'La moneda del documento no es USD y no hay conversión aprobada.',
  documento_completitud_no_confirmada: 'Falta confirmar que tienes todas las hojas de la factura.',
  recepcion_no_confirmada: 'Falta confirmar la recepción completa de la mercancía.',
  iva_inclusion_desconocida: 'Falta indicar si los precios incluyen IVA.',
  iva_tasa_desconocida: 'Falta la tasa de IVA.',
  iva_incluido_division_inexacta: 'La división del IVA incluido no es exacta y no hay regla de redondeo aprobada.',
  asociacion_pendiente: 'Falta elegir el producto del inventario.',
  conversion_no_confirmada: 'Falta indicar cuántas unidades trae cada una.',
  dato_faltante: 'Falta un dato necesario',
  valor_invalido: 'Hay un valor que no se puede interpretar',
  cantidad_cero: 'La cantidad en inventario es cero.',
  costo_unitario_division_inexacta: 'El costo por unidad de inventario no es exacto y no hay regla de redondeo aprobada.',
  descuento_alcance_desconocido: 'Un descuento no indica su alcance.',
  descuento_alcance_inconsistente: 'Un descuento tiene un alcance que no corresponde a su lugar.',
  descuento_inclusion_desconocida: 'Un descuento no indica si ya está incluido en el precio.',
  descuento_sin_valor: 'Un descuento no tiene porcentaje ni monto.',
  descuento_invalido: 'Un descuento no es válido.',
  descuento_inconsistente: 'El porcentaje y el monto de un descuento no coinciden.',
  descuento_excede_importe: 'Un descuento supera el importe del producto.',
  descuento_global_sin_politica: 'Hay un descuento global y no existe una regla aprobada para repartirlo.',
  descuento_global_no_representable: 'El descuento global no se puede repartir exactamente.',
  diferencia_documental: 'Un importe impreso no coincide con el calculado.',
  codigo_barras_no_verificado: 'El código de barras no está verificado (colisión o lectura incompleta).',
  politica_no_aprobada: 'Se usó una regla de prueba que no está aprobada.',
};

const RAZON_CARGA = {
  no_disponible: 'La revisión asistida todavía no está disponible en el servidor. La factura manual sigue funcionando.',
  error: 'No se pudo leer la revisión. Tus datos manuales no se tocaron.',
  sin_sesion: 'La sesión cambió o no coincide con esta factura. Inicia sesión con la cuenta correcta.',
} as const;

type FiltroLineas = 'todos' | 'pendientes' | 'listos' | 'por_escanear';
type LineasEfectivas = FacturaEfectiva['lineas'];

/** Document blockers answered by the checklist at the top of Compra; the others are answered in Leer. */
const RESUELTOS_EN_COMPRA: ReadonlySet<CodigoBloqueo> = new Set(['documento_completitud_no_confirmada', 'recepcion_no_confirmada']);

const AVISO_CATALOGO_PARCIAL = 'No se pudo revisar todo el inventario. Si no ves el producto, búscalo por su código; márcalo como nuevo solo si confirmas que no existe.';

/** A manual product choice from the inventory search, bound to the line state, association and capture context it was opened under. */
interface BusquedaInventario {
  readonly lineaId: string;
  readonly esperada: AsociacionRevision;
  readonly contexto: string;
}

const AVISO_ELECCION_VENCIDA = 'Esta elección quedó desactualizada: busca el producto de nuevo.';

function sinClave<T>(registro: Record<string, T>, clave: string): Record<string, T> {
  if (!(clave in registro)) return registro;
  const resto = { ...registro };
  delete resto[clave];
  return resto;
}

/** Offsets inside the stage scroll, measured by layout, to bring a line into view on a phone. */
interface Posiciones {
  etapa: number | null;
  filas: number | null;
  porLinea: Map<string, number>;
}

function razonBloqueo(bloqueo: Bloqueo): string {
  const detalle = bloqueo.detalle && (bloqueo.codigo === 'dato_faltante' || bloqueo.codigo === 'valor_invalido') ? ` (${bloqueo.detalle})` : '';
  return `${BLOQUEOS[bloqueo.codigo]}${detalle}`;
}

function tonoEstado(estado: EstadoVisible): 'success' | 'warning' | 'text' {
  switch (estado) {
    case 'Validada':
      return 'success';
    case 'Con bloqueos':
    case 'Aprobación desactualizada':
      return 'warning';
    default:
      return 'text';
  }
}

/** One human sentence per review state; found-but-unapplied readings never claim that nothing was searched. */
function textoEstado(estado: EstadoVisible, hayExtraccionUsable: boolean): string {
  switch (estado) {
    case 'Sin revisión':
      return hayExtraccionUsable ? 'Productos encontrados: falta revisarlos' : 'Aún no se buscaron los productos';
    case 'Con bloqueos':
      return 'Faltan datos por revisar';
    case 'Con cambios sin guardar':
      return 'Cambios sin guardar';
    case 'Pendiente de aprobación':
      return 'Revisada: falta confirmar';
    case 'Aprobación desactualizada':
      return 'Cambiaste algo: confirma de nuevo';
    default:
      return 'Lista para crear la compra';
  }
}

function iconoEstado(estado: EstadoVisible): 'check-circle' | 'alert-circle' | 'circle' {
  switch (estado) {
    case 'Validada':
      return 'check-circle';
    case 'Con bloqueos':
    case 'Aprobación desactualizada':
    case 'Con cambios sin guardar':
      return 'alert-circle';
    default:
      return 'circle';
  }
}

/** The footer action keeps the stable id of the control that used to do the same thing; navigation uses a generic one. */
function idDeAccion(id: AccionPrincipalId, extraccionId: string | undefined): string {
  switch (id) {
    case 'leer':
      return 'revision-extraer';
    case 'revisar_leido':
      return `revision-iniciar-${extraccionId ?? ''}`;
    case 'guardar':
      return 'revision-guardar';
    case 'aprobar':
      return 'revision-aprobar';
    case 'preparar':
      return 'revision-materializar';
    default:
      return 'revision-accion-principal';
  }
}

function lineaVisible(estado: EstadoLinea | undefined, filtro: FiltroLineas): boolean {
  if (filtro === 'todos') return true;
  if (filtro === 'por_escanear') return estado === 'falta_codigo';
  return filtro === 'listos' ? estado === 'listo' : estado !== 'listo';
}

const SIN_VERIFICACION = new Map<string, VerificacionCodigo>();

/**
 * Catalog lookup of every captured code of a new-product line, owned here (not by the open line) so the readiness of a
 * collapsed row, or of a saved review nobody opened, never claims more than was verified. An answer is stored under the
 * exact context, line and code it was asked for, and is dropped when the context or session changed meanwhile, so a late
 * or stale answer can never mark another code, line or account ready.
 */
function useVerificacionCodigos(entrada: {
  contenido: RevisionContenido | null;
  habilitado: boolean;
  contexto: string;
  contextoVigente: () => string;
  sesionVigente: () => boolean;
  leer: FacturaRevisionRepository['leerColisionesBarras'];
}): ReadonlyMap<string, VerificacionCodigo> {
  const { contenido, habilitado, contexto } = entrada;
  const vivo = useRef(entrada);
  vivo.current = entrada;
  const montado = useRef(true);
  const pedidas = useRef(new Set<string>());
  const [respuestas, setRespuestas] = useState<Record<string, VerificacionCodigo>>({});
  const origen = contenido?.extraccion_id ?? null;
  const clave = (lineaId: string, codigo: string): string => JSON.stringify([contexto, origen, lineaId, codigo]);
  const capturas = habilitado && contenido
    ? contenido.lineas.flatMap(linea => (linea.asociacion.tipo === 'producto_nuevo' && linea.codigoBarras.codigoEscaneado
        ? [{ lineaId: linea.lineaId, codigo: linea.codigoBarras.codigoEscaneado }]
        : []))
    : [];
  const firma = JSON.stringify([contexto, origen, capturas]);

  useEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  useEffect(() => {
    for (const { lineaId, codigo } of capturas) {
      const pedida = clave(lineaId, codigo);
      if (pedidas.current.has(pedida)) continue;
      pedidas.current.add(pedida);
      const vigente = (): boolean => montado.current && vivo.current.contextoVigente() === contexto && vivo.current.sesionVigente();
      const guardar = (resultado: VerificacionCodigo): void => {
        if (vigente()) setRespuestas(actual => ({ ...actual, [pedida]: resultado }));
        else pedidas.current.delete(pedida);
      };
      void Promise.resolve()
        .then(() => vivo.current.leer([codigo]))
        .then(resultado => {
          const lectura = resultado[codigo];
          const valida = lectura && Array.isArray(lectura.productos) && !lectura.productos.some(producto => !producto || typeof producto.codigoInterno !== 'string' || producto.codigoInterno === '');
          if (!valida) return guardar({ tipo: 'incompleta' });
          const skus = lectura.productos.map(producto => producto.codigoInterno);
          if (skus.length > 0) return guardar({ tipo: 'colision', skus });
          return guardar({ tipo: lectura.completo === true ? 'sin_coincidencias' : 'incompleta' });
        }, () => guardar({ tipo: 'incompleta' }));
    }
    // The signature carries every input that decides which lookups are needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firma]);

  if (capturas.length === 0) return SIN_VERIFICACION;
  const porLinea = new Map<string, VerificacionCodigo>();
  for (const { lineaId, codigo } of capturas) {
    const respuesta = respuestas[clave(lineaId, codigo)];
    if (respuesta) porLinea.set(lineaId, respuesta);
  }
  return porLinea;
}

/** One row per pending item: warning icon, title, optional second line and a chevron when it opens something. */
function FilaPendiente(props: { testID?: string; titulo: string; detalle?: string; pista?: string; onPress?: () => void }): React.JSX.Element {
  const { colors } = useTheme();
  const { testID, titulo, detalle, pista, onPress } = props;
  const contenido = (
    <>
      <Feather name="alert-circle" size={16} color={colors.warning} />
      <View style={styles.filaPendienteTexto}>
        <Texto>{titulo}</Texto>
        {detalle ? <Texto small tone="muted">{detalle}</Texto> : null}
      </View>
      {onPress ? <Feather name="chevron-right" size={18} color={colors.textMuted} /> : null}
    </>
  );
  if (!onPress) return <View testID={testID} accessibilityHint={pista} style={styles.filaPendiente}>{contenido}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={titulo}
      accessibilityHint={pista}
      onPress={onPress}
      style={({ pressed }) => [styles.filaPendiente, { opacity: pressed ? 0.7 : 1 }]}
    >
      {contenido}
    </Pressable>
  );
}

const PASOS_COMPRA = ['Guardar', 'Confirmar', 'Crear borrador'] as const;

function pasoCompra(id: AccionPrincipalId | undefined): number {
  switch (id) {
    case 'aprobar':
      return 1;
    case 'preparar':
      return 2;
    default:
      return 0;
  }
}

/** Save, confirm, create: the finished steps show a check, the current one is gold. */
function PasosCompra({ actual }: { actual: number }): React.JSX.Element {
  const { colors } = useTheme();
  return (
    <View testID="revision-pasos" accessibilityLabel={`Paso ${actual + 1} de ${PASOS_COMPRA.length}: ${PASOS_COMPRA[actual]}`} style={styles.pasos}>
      {PASOS_COMPRA.map((nombre, indice) => {
        const hecho = indice < actual;
        const vigente = indice === actual;
        const color = vigente ? colors.primary : colors.textMuted;
        return (
          <View key={nombre} style={styles.paso}>
            <View style={[styles.pasoPunto, { borderColor: vigente ? colors.primary : colors.border, backgroundColor: vigente ? colors.primaryFaded : 'transparent' }]}>
              {hecho ? <Feather name="check" size={12} color={colors.success} /> : <Text style={[styles.pasoNumero, { color }]}>{indice + 1}</Text>}
            </View>
            <Text style={[styles.pasoTexto, { color }]}>{nombre}</Text>
          </View>
        );
      })}
    </View>
  );
}

export default function FacturaRevisionView(props: FacturaRevisionViewProps): React.JSX.Element {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { isDesktop } = useDeviceSize();
  const { facturaId, ownerId, facturaVersion, documento, editorDirty, onDirtyChange, onEtapaChange, onSeguirManual } = props;
  const lecturaPedida = useRef<{ contexto: string; facturaId: string; ownerId: string; documento: string; existentes: readonly string[]; resultado: string | null } | null>(null);
  const repository = props.repository ?? facturaRevisionRepository;
  // Capture the exact result of this deliberate request, never an unrelated latest row from a reload.
  const repositoryLectura = useMemo<FacturaRevisionRepository>(() => ({
    leerRevisiones: (...args) => repository.leerRevisiones(...args),
    leerExtracciones: (...args) => repository.leerExtracciones(...args),
    guardarRevision: (...args) => repository.guardarRevision(...args),
    aprobarRevision: (...args) => repository.aprobarRevision(...args),
    buscarCandidatos: (...args) => repository.buscarCandidatos(...args),
    leerColisionesBarras: (...args) => repository.leerColisionesBarras(...args),
    leerProductos: (...args) => repository.leerProductos(...args),
    async extraer(entrada) {
      const origen = lecturaPedida.current;
      const resultado = await repository.extraer(entrada);
      if (origen && lecturaPedida.current === origen && resultado.tipo === 'completado' && !origen.existentes.includes(resultado.extraccionId)) origen.resultado = resultado.extraccionId;
      return resultado;
    },
  }), [repository]);
  const control = useFacturaRevision({
    repository: repositoryLectura,
    facturaId,
    ownerId,
    facturaVersion,
    documentoSha256: documento?.sha256 ?? null,
    editorDirty,
    getSessionUid: props.getSessionUid ?? getFacturaSessionUid,
    newId: props.newId ?? newUuid,
    leerExistencias: props.leerExistencias,
  });
  const [materializando, setMaterializando] = useState(false);
  const [apartando, setApartando] = useState<string | null>(null);
  // Line set aside and excluded, waiting for the next render so the save carries the exclusion.
  const [guardarApartado, setGuardarApartado] = useState<{ lineaId: string; titulo: string } | null>(null);
  const [motivoGuardado, setMotivoGuardado] = useState('');
  const [motivoReemplazo, setMotivoReemplazo] = useState('');
  const [nueva, setNueva] = useState({ descripcion: '', codigo: '', cantidad: '', unidad: '', precio: '', iva: '', motivo: '' });
  const [etapaInterna, setEtapaInterna] = useState<EtapaRevision>('leer');
  const [lineaAbierta, setLineaAbierta] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<FiltroLineas>('todos');
  const [pospuestosEscaneo, setPospuestosEscaneo] = useState<ReadonlySet<string>>(() => new Set());
  const [agregarAbierto, setAgregarAbierto] = useState(false);
  const [motivoAbierto, setMotivoAbierto] = useState(false);
  const [detalles, setDetalles] = useState({ leer: false, compra: false });
  const [busquedaInventario, setBusquedaInventario] = useState<BusquedaInventario | null>(null);
  const [eleccionesInventario, setEleccionesInventario] = useState<Record<string, BusquedaInventario & { producto: Producto }>>({});
  const [avisosInventario, setAvisosInventario] = useState<Record<string, string>>({});
  const etapaSolicitada = props.etapa ?? etapaInterna;
  const etapa = etapaSolicitada === 'leer' ? 'productos' : etapaSolicitada;
  const cuerpoRef = useRef<ScrollView>(null);
  const posiciones = useRef<Posiciones>({ etapa: null, filas: null, porLinea: new Map() });
  const lineaPorMostrar = useRef<string | null>(null);

  // Each stage starts at its top: one shared scroll offset must not carry over. Runs before layout so the offsets
  // measured for the new stage are never cleared afterwards.
  useLayoutEffect(() => {
    posiciones.current = { etapa: null, filas: null, porLinea: new Map() };
    cuerpoRef.current?.scrollTo({ y: 0, animated: false });
  }, [etapa]);

  const { efectiva, calculo, contenido } = control;

  // Another invoice is another review: nothing of the previous one (stage, open line, filter) carries over.
  useEffect(() => {
    setEtapaInterna('leer');
    setLineaAbierta(null);
    setFiltro('todos');
    setPospuestosEscaneo(new Set());
    setAgregarAbierto(false);
    setBusquedaInventario(null);
    setEleccionesInventario({});
    setAvisosInventario({});
    lineaPorMostrar.current = null;
  }, [facturaId, contenido?.extraccion_id]);

  useEffect(() => {
    const origen = lecturaPedida.current;
    if (!origen || control.ocupado !== null) return;
    if (control.contenido !== null || control.contextoActual() !== origen.contexto || facturaId !== origen.facturaId || ownerId !== origen.ownerId || documento?.sha256 !== origen.documento || (props.getSessionUid ?? getFacturaSessionUid)() !== origen.ownerId) {
      lecturaPedida.current = null;
      return;
    }
    if (!origen.resultado) return;
    lecturaPedida.current = null;
    const fila = control.extraccionesUsables.find(fila => fila.id === origen.resultado && fila.documentoSha256 === origen.documento && fila.facturaVersion === facturaVersion);
    if (control.carga === 'listo' && control.aviso?.tipo === 'ok' && fila) control.aplicarExtraccion(fila.id, null);
  }, [control, facturaId, ownerId, documento?.sha256, facturaVersion, props.getSessionUid]);
  // Without a document type there is no suggestion, so an existing product with no typed price still needs one.
  const lineasSinPrecio = contenido ? lineasSinPrecioVenta(contenido.lineas, contenido.cabecera.tipoDocumento ?? null) : [];
  const preciosPendientes = lineasSinPrecio.length;
  const puedeMaterializar = control.estadoVisible === 'Validada' && !editorDirty && !control.sucio && calculo?.sinBloqueos === true && control.ultimaFila?.aprobadoEn !== null && control.ultimaFila !== null && preciosPendientes === 0;
  const puedePreparar = !editorDirty && !control.conflicto && calculo?.sinBloqueos === true && preciosPendientes === 0 && (puedeMaterializar || control.puedeAprobar || control.puedeGuardar);
  const numeroPorLinea = new Map(calculo?.lineas.map((l, i) => [l.lineaId, l.numeroLinea ?? `m${i + 1}`]) ?? []);
  const llavePorLinea = new Map(efectiva?.lineas.map((l, i) => [l.lineaId, l.numeroLinea !== null ? String(l.numeroLinea) : `m${i + 1}`]) ?? []);
  const bloqueos = (calculo?.bloqueos ?? []).map(b => ({
    lineaId: b.lineaId,
    texto: `${b.lineaId ? `Producto ${numeroPorLinea.get(b.lineaId) ?? ''}: ` : ''}${razonBloqueo(b)}`,
  }));
  const bloqueosPorLinea = new Map<string, string[]>();
  for (const bloqueo of calculo?.bloqueos ?? []) {
    if (bloqueo.lineaId) bloqueosPorLinea.set(bloqueo.lineaId, [...(bloqueosPorLinea.get(bloqueo.lineaId) ?? []), razonBloqueo(bloqueo)]);
  }
  const sesionVigente = (): boolean => (props.getSessionUid ?? getFacturaSessionUid)() === ownerId;
  const verificaciones = useVerificacionCodigos({
    contenido,
    habilitado: control.carga === 'listo',
    contexto: control.contextoActual(),
    contextoVigente: control.contextoActual,
    sesionVigente,
    leer: (props.repository ?? facturaRevisionRepository).leerColisionesBarras,
  });
  const estados = contenido && calculo
    ? contenido.lineas.filter(linea => !linea.excluido).map(linea => ({ lineaId: linea.lineaId, estado: estadoLinea(linea, calculo, verificaciones.get(linea.lineaId), contenido.cabecera.tipoDocumento ?? null) }))
    : [];
  const estadoPorLinea = new Map(estados.map(item => [item.lineaId, item.estado]));
  const lineasPorEscanear = estados.filter(item => item.estado === 'falta_codigo').map(item => item.lineaId);
  const porEscanear = lineasPorEscanear.length;
  const resumen = resumenLineas(estados.map(item => item.estado));
  useEffect(() => {
    if (isDesktop && lineaAbierta === null) setLineaAbierta(siguientePorRevisar(estados, null));
  }, [isDesktop, lineaAbierta, estados]);
  const decisiones: Record<DecisionCabecera, boolean | null> = {
    documentoCompletoConfirmado: contenido?.cabecera.documentoCompletoConfirmado ?? null,
    recepcionCompleta: contenido?.cabecera.recepcionCompleta ?? null,
    precioIncluyeIva: contenido?.cabecera.precioIncluyeIva ?? null,
  };
  const tonoAviso = control.aviso ? { ok: 'success', warning: 'warning', error: 'danger' }[control.aviso.tipo] as 'success' | 'warning' | 'danger' : 'muted';
  const motivoOk = motivoReemplazo.trim() !== '';
  const esUsd = calculo?.moneda === 'USD';
  const oculto = avisoImporteOculto(calculo?.moneda ?? null);

  // PVP text that cannot be stored (see FacturaRevisionLinea), per line. It dies with the context it was typed in:
  // another invoice, a reload, a lost session or a currency whose amounts are hidden.
  const [borradoresPrecio, setBorradoresPrecio] = useState<Record<string, string>>({});
  const setBorradorPrecio = useCallback((lineaId: string, texto: string | null): void => {
    setBorradoresPrecio(actual => {
      if (texto === null) {
        if (!(lineaId in actual)) return actual;
        const resto = { ...actual };
        delete resto[lineaId];
        return resto;
      }
      return actual[lineaId] === texto ? actual : { ...actual, [lineaId]: texto };
    });
  }, []);
  const descartarBorradoresPrecio = (): void => setBorradoresPrecio({});
  const sinContextoPrecio = control.carga !== 'listo' || contenido === null || !esUsd;
  useEffect(() => {
    if (sinContextoPrecio) setBorradoresPrecio(actual => (Object.keys(actual).length === 0 ? actual : {}));
  }, [sinContextoPrecio]);
  const lineasConBorrador = efectiva && esUsd ? efectiva.lineas.filter(l => borradoresPrecio[l.lineaId] !== undefined) : [];
  const hayBorradorPrecio = lineasConBorrador.length > 0;

  useEffect(() => {
    onDirtyChange?.(control.sucio || hayBorradorPrecio);
  }, [control.sucio, hayBorradorPrecio, onDirtyChange]);

  // The shell shows what was read next to its own fields, as read from the CURRENT photo. So it is reported only while the
  // review's own extraction row was read from exactly this document: a review left from a replaced or removed photo
  // reports null, also while it reloads. Reported again only when the document or the values change (compared as text),
  // so a parent that stores them and passes a new callback each render never loops.
  const filaFuente = contenido?.extraccion_id ? control.extracciones.find(fila => fila.id === contenido.extraccion_id) : undefined;
  const fuenteEsDocumento = documento !== null && filaFuente !== undefined && filaFuente.documentoSha256 === documento.sha256;
  const cabeceraLeida: CabeceraLeida | null = control.carga === 'listo' && contenido && efectiva && fuenteEsDocumento && sesionVigente()
    ? { proveedorNombre: efectiva.campos.proveedorNombre.valor, numeroDocumento: efectiva.campos.numeroDocumento.valor, fechaEmision: efectiva.campos.fechaEmision.valor }
    : null;
  const claveCabecera = JSON.stringify([documento?.sha256 ?? null, cabeceraLeida]);
  const avisarCabecera = useRef(props.onCabeceraLeida);
  avisarCabecera.current = props.onCabeceraLeida;
  useEffect(() => {
    const [, cabecera] = JSON.parse(claveCabecera) as [string | null, CabeceraLeida | null];
    avisarCabecera.current?.(cabecera);
  }, [claveCabecera]);

  const ordenLineas = contenido?.lineas.map(linea => linea.lineaId) ?? [];
  const puedeLote = control.carga === 'listo' && control.ocupado === null && !control.conflicto && sesionVigente();
  // Same gate and the same context-fenced batch callback as before; only the layout moved into the header.
  const ajustesFactura = { habilitado: puedeLote, contextoActual: control.contextoActual, onEditarVarios: control.editarVarios };
  const puedeVerDocumento = props.onVerDocumento !== undefined && documento !== null;

  const intentoFallido = contenido === null && control.extraccionesUsables.length === 0 && control.extracciones.some(fila => fila.estado === 'fallido' || fila.estado === 'cuarentena');
  const situacion: SituacionRevision = {
    etapa,
    carga: control.carga,
    hayContenido: contenido !== null,
    porRevisar: resumen.porRevisar,
    hayExtraccionUsable: control.extraccionesUsables.length > 0,
    intentoFallido,
    ocupado: control.ocupado,
    puedeExtraer: control.puedeExtraer,
    razonNoExtraer: control.razonNoExtraer,
    conflicto: control.conflicto,
    sucio: control.sucio,
    editorDirty,
    puedeGuardar: control.puedeGuardar,
    puedeAprobar: control.puedeAprobar,
    puedeMaterializar,
    materializando,
    hayBorradorPrecio,
    preciosPendientes,
    sinBloqueos: calculo?.sinBloqueos === true,
    aprobada: control.ultimaFila !== null && control.ultimaFila.aprobadoEn !== null,
  };
  const accion = accionPrincipal(situacion);
  const masReciente = [...control.extraccionesUsables].sort((a, b) => b.iniciadoEn.localeCompare(a.iniciadoEn))[0];

  function irA(siguiente: EtapaRevision): void {
    if (siguiente === etapa) return;
    if (props.etapa === undefined) setEtapaInterna(siguiente);
    onEtapaChange?.(siguiente);
  }

  function cambiarFiltro(siguiente: FiltroLineas): void {
    if (siguiente === filtro) return;
    posiciones.current.porLinea.clear();
    setFiltro(siguiente);
  }

  /**
   * Focuses a product card on phone and clears stale pre-collapse row Y positions so the scroll
   * waits for the newly opened card's post-collapse layout before scrolling into view.
   */
  function enfocarLinea(lineaId: string, opciones?: { cambiarFiltro?: boolean; cambiarEtapa?: boolean }): void {
    Keyboard.dismiss();
    const cambiaFiltro = Boolean(opciones?.cambiarFiltro && filtro !== 'todos');
    const cambiaEtapa = Boolean(opciones?.cambiarEtapa && etapa !== 'productos');
    const cambiaLinea = lineaAbierta !== lineaId;
    if (cambiaFiltro || cambiaEtapa || cambiaLinea) {
      posiciones.current.porLinea.clear();
      lineaPorMostrar.current = lineaId;
      if (cambiaFiltro) setFiltro('todos');
      setLineaAbierta(lineaId);
      if (cambiaEtapa) irA('productos');
      return;
    }
    lineaPorMostrar.current = lineaId;
    mostrarLineaPedida();
  }

  function siguientePendiente(desdeLineaId: string | null, omitir?: ReadonlySet<string>): string | null {
    if (filtro === 'por_escanear') {
      return siguientePorRevisar(
        estados.filter(item => item.estado === 'falta_codigo'),
        desdeLineaId,
      );
    }
    const diferidos = omitir ?? pospuestosEscaneo;
    const sinDiferidos = estados.filter(
      item => !(item.estado === 'falta_codigo' && diferidos.has(item.lineaId)),
    );
    return siguientePorRevisar(sinDiferidos, desdeLineaId) ?? siguientePorRevisar(estados, desdeLineaId);
  }

  function posponerEscaneo(lineaId: string, modo: 'completo' | 'fila' | 'detalle'): void {
    const siguienteSet = new Set(pospuestosEscaneo);
    siguienteSet.add(lineaId);
    setPospuestosEscaneo(siguienteSet);
    const destino = siguientePendiente(lineaId, siguienteSet);
    if (destino && !(estadoPorLinea.get(destino) === 'falta_codigo' && siguienteSet.has(destino))) {
      if (modo === 'completo') enfocarLinea(destino);
      else setLineaAbierta(destino);
      return;
    }
    if (modo === 'completo') {
      Keyboard.dismiss();
      posiciones.current.porLinea.clear();
      lineaPorMostrar.current = null;
      setLineaAbierta(null);
    }
  }

  function abrirPendientesEscaneo(): void {
    cambiarFiltro('por_escanear');
    const primera = lineasPorEscanear[0];
    if (primera) {
      enfocarLinea(primera, { cambiarEtapa: etapa !== 'productos' });
    } else if (etapa !== 'productos') {
      irA('productos');
    }
  }

  function abrirLinea(lineaId: string): void {
    enfocarLinea(lineaId, { cambiarFiltro: true, cambiarEtapa: true });
  }

  /** Scrolls a phone to the requested line once every offset it needs has been measured. */
  function mostrarLineaPedida(): void {
    const destino = lineaPorMostrar.current;
    const { etapa: yEtapa, filas: yFilas, porLinea } = posiciones.current;
    const yFila = destino === null ? undefined : porLinea.get(destino);
    if (yEtapa === null || yFilas === null || yFila === undefined) return;
    lineaPorMostrar.current = null;
    cuerpoRef.current?.scrollTo({ y: Math.max(0, yEtapa + yFilas + yFila), animated: true });
  }

  function medir(donde: 'etapa' | 'filas', evento: LayoutChangeEvent): void {
    posiciones.current[donde] = evento.nativeEvent.layout.y;
    mostrarLineaPedida();
  }

  function medirFila(lineaId: string, evento: LayoutChangeEvent): void {
    posiciones.current.porLinea.set(lineaId, evento.nativeEvent.layout.y);
    mostrarLineaPedida();
  }

  /** Applies a product identity; only a successful change of product drops the old invalid draft. */
  function aplicarProducto(linea: BusquedaInventario, asociacion: AsociacionRevision, producto: { readonly precio_venta?: unknown } | null): { ok: boolean } {
    const resultado = control.editarConAsociacion({ ...linea, ediciones: actual => edicionesElegirProducto(actual, asociacion, producto, contenido?.cabecera.tipoDocumento ?? null) });
    if (resultado.ok && linea.esperada.codigoInterno !== asociacion.codigoInterno) setBorradorPrecio(linea.lineaId, null);
    return resultado;
  }

  function elegirSugerencia(linea: LineasEfectivas[number], codigo: string, contexto: string): void {
    const resultado = control.elegirCandidato(linea.numeroLinea ?? 0, linea.lineaId, codigo, contexto);
    if (resultado.ok && linea.asociacion.codigoInterno !== codigo) setBorradorPrecio(linea.lineaId, null);
  }

  function marcarNuevo(linea: LineasEfectivas[number], motivo: string, contexto: string): { ok: boolean } {
    const asociacion: AsociacionRevision = { tipo: 'producto_nuevo', codigoInterno: null, evidencia: 'manual', motivo };
    return aplicarProducto({ lineaId: linea.lineaId, esperada: linea.asociacion, contexto }, asociacion, null);
  }

  function usarPrecioActual(linea: LineasEfectivas[number], contexto: string): void {
    const codigo = linea.asociacion.codigoInterno;
    const actual = codigo === null ? null : control.precioCatalogoDe(codigo);
    if (actual?.estado !== 'listo') return;
    const lineaId = linea.lineaId;
    const resultado = control.editarConAsociacion({ lineaId, esperada: linea.asociacion, contexto, ediciones: () => [{ tipo: 'precio_venta', lineaId, valor: actual.valor }] });
    if (resultado.ok) setBorradorPrecio(lineaId, null);
  }

  function abrirInventario(linea: LineasEfectivas[number], contexto: string): void {
    setAvisosInventario(actual => sinClave(actual, linea.lineaId));
    setBusquedaInventario({ lineaId: linea.lineaId, esperada: linea.asociacion, contexto });
  }

  /** The picked row is only remembered for its line; nothing is applied until Usar este producto. Cancel keeps everything. */
  function elegirEnInventario(producto: Producto): void {
    const busqueda = busquedaInventario;
    if (!busqueda) return;
    setBusquedaInventario(null);
    setEleccionesInventario(actual => ({ ...actual, [busqueda.lineaId]: { ...busqueda, producto } }));
  }

  /** `precio` is the selling price shown (and maybe edited) for the picked product; it replaces its catalog price. */
  function asociarDesdeInventario(lineaId: string, motivo: string, precio: string | null): { ok: boolean } {
    const eleccion = eleccionesInventario[lineaId];
    if (!eleccion) return { ok: false };
    const asociacion: AsociacionRevision = { tipo: 'confirmado', codigoInterno: eleccion.producto.codigo_interno, evidencia: 'manual', motivo };
    const resultado = aplicarProducto(eleccion, asociacion, { precio_venta: precio });
    setEleccionesInventario(actual => sinClave(actual, lineaId));
    if (!resultado.ok) setAvisosInventario(actual => ({ ...actual, [lineaId]: AVISO_ELECCION_VENCIDA }));
    return resultado;
  }

  async function materializarCompra(): Promise<void> {
    if (!puedePreparar || hayBorradorPrecio || materializando) return;
    setMaterializando(true);
    try {
      const revision = await control.asegurarAprobada(motivoGuardado);
      if (!revision) return;
      setMotivoGuardado('');
      const { data, error } = await supabase.functions.invoke('materializar-compra-factura', {
        body: { facturaId, revision: revision.revision, fingerprint: revision.fingerprint, versionEsperada: revision.facturaVersion },
      });
      if (error) throw error;
      if (!data || !Number.isSafeInteger(data.compraId)) throw new Error('El servidor no devolvió una compra vinculada válida.');
      await reanudarBorradorCompra(data.compraId);
      notify('Borrador de compra listo', 'La compra vinculada quedó editable. Revísala y emítela desde Compra.');
    } catch (error) {
      notify('No se pudo preparar la compra', await mensajeErrorMaterializacion(error));
    } finally {
      setMaterializando(false);
    }
  }

  /**
   * Sets a new product without a barcode aside: it goes to the user's separate purchase draft first, and only then is
   * the line excluded from this invoice and the review saved, so a failed write never loses the product.
   */
  async function apartarProducto(lineaId: string): Promise<void> {
    if (!contenido || !calculo || apartando !== null) return;
    const linea = calculo.lineas.find(l => l.lineaId === lineaId);
    const revisada = contenido.lineas.find(l => l.lineaId === lineaId);
    // Before the invoice's VAT is decided the net cost is unknown: the printed figures are used and stay editable in the draft.
    const cantidad = Number(linea?.cantidadStock ?? linea?.cantidadDocumento ?? NaN);
    const costo = Number(linea?.costoNetoUnitarioStock ?? linea?.precioUnitario ?? NaN);
    if (!linea || !revisada || !(cantidad > 0) || !(costo > 0) || !linea.descripcion) {
      notify('No se puede apartar', 'Completa la cantidad y el costo de este producto antes de apartarlo.');
      return;
    }
    const precio = resolverPrecioVenta({ tipoDocumento: contenido.cabecera.tipoDocumento ?? null, costoNetoUnitario: linea.costoNetoUnitarioStock, precioVenta: revisada.precioVenta ?? null, tasaIva: linea.tasaIva });
    const numero = efectiva?.campos.numeroDocumento.valor ?? null;
    const codigoFactura = codigoHybrid(linea.codigoProveedor ?? '');
    setApartando(lineaId);
    try {
      await (props.apartar ?? apartarEnBorrador)({
        userId: ownerId,
        facturaId,
        titulo: `Apartados factura ${numero ?? facturaId.slice(0, 8)}`,
        proveedorNombre: efectiva?.campos.proveedorNombre.valor ?? null,
        numeroDocumento: numero,
        item: {
          // Placeholder until the real barcode is scanned in the builder; the invoice code stays as the reference.
          codigo_producto: codigoFactura || `APARTADO-${linea.numeroLinea ?? 1}`,
          descripcion: linea.descripcion,
          cantidad,
          costo,
          precio: precio ? Number(precio.valor) : 0,
          referencia: linea.codigoProveedor,
          es_nuevo: true,
        },
      });
    } catch (error) {
      notify('No se pudo apartar', error instanceof Error ? error.message : 'Revisa la conexión e intenta de nuevo.');
      setApartando(null);
      return;
    }
    const titulo = `Apartados factura ${numero ?? facturaId.slice(0, 8)}`;
    if (control.editar({ tipo: 'excluir_linea', lineaId, excluido: true }).ok) {
      setGuardarApartado({ lineaId, titulo });
    } else {
      avisarApartado(false, titulo);
    }
  }

  function avisarApartado(guardada: boolean, titulo: string): void {
    setApartando(null);
    notify(
      guardada ? 'Producto apartado' : 'Apartado sin guardar la factura',
      guardada
        ? `Quedó en Compras > Borradores ("${titulo}"). Escanea su código ahí cuando lo tengas.`
        : 'El producto ya está en el borrador aparte. Quítalo de esta factura con "Eliminar producto mal leído" y guarda, para no comprarlo dos veces.',
    );
  }

  useEffect(() => {
    if (!guardarApartado || !contenido?.lineas.some(l => l.lineaId === guardarApartado.lineaId && l.excluido)) return;
    const { titulo } = guardarApartado;
    setGuardarApartado(null);
    void control.guardar('Producto apartado para otra compra').then(guardada => avisarApartado(guardada, titulo));
  }, [guardarApartado, contenido]);

  function guardarRevision(): void {
    if (hayBorradorPrecio) return;
    void control.guardar(motivoGuardado).then(guardada => {
      if (guardada) setMotivoGuardado('');
    });
  }

  function revisarLeido(): void {
    if (!masReciente) return;
    descartarBorradoresPrecio();
    control.aplicarExtraccion(masReciente.id, null);
  }

  function ejecutar(id: AccionPrincipalId): void {
    switch (id) {
      case 'leer':
        buscarProductos();
        return;
      case 'siguiente_producto': {
        const siguiente = siguientePendiente(lineaAbierta) ?? siguientePendiente(null);
        if (siguiente) abrirLinea(siguiente);
        return;
      }
      case 'revisar_leido':
        revisarLeido();
        return;
      case 'continuar_productos':
        irA('productos');
        return;
      case 'continuar_compra':
        irA('compra');
        return;
      case 'ir_leer':
        irA('leer');
        return;
      case 'guardar':
        guardarRevision();
        return;
      case 'aprobar':
        void control.aprobar();
        return;
      case 'preparar':
        void materializarCompra();
        return;
    }
  }

  function buscarProductos(): void {
    if (!control.puedeExtraer) return;
    lecturaPedida.current = contenido === null && documento ? {
      contexto: control.contextoActual(), facturaId, ownerId, documento: documento.sha256, existentes: control.extracciones.map(fila => fila.id), resultado: null,
    } : null;
    const origen = lecturaPedida.current;
    void control.extraer().finally(() => {
      if (lecturaPedida.current === origen && origen?.resultado === null) lecturaPedida.current = null;
    });
  }

  function agregarRenglonOmitido(): void {
    const motivo = nueva.motivo.trim() || 'Agregado manualmente';
    const campos: Array<[keyof CorreccionesLinea, string]> = [
      ['descripcion', nueva.descripcion],
      ['codigoProveedor', nueva.codigo],
      ['cantidad', nueva.cantidad],
      ['unidad', nueva.unidad],
      // A price typed while the currency was USD is not stored once the amounts are hidden.
      ['precioUnitario', esUsd ? nueva.precio : ''],
      ['tasaIva', nueva.iva],
    ];
    const correcciones: Record<string, { valor: string; motivo: string }> = {};
    for (const [campo, valor] of campos) if (valor.trim() !== '') correcciones[campo] = { valor: valor.trim(), motivo };
    if (control.editar({ tipo: 'agregar_linea_manual', correcciones: correcciones as CorreccionesLinea }).ok) {
      setNueva({ descripcion: '', codigo: '', cantidad: '', unidad: '', precio: '', iva: '', motivo: '' });
    }
  }

  /** One block for every state without a review: icon, title, one line, optional cost note and side-by-side secondary actions. */
  function renderBloqueVacio(props: { icono: React.ComponentProps<typeof Feather>['name']; titulo: React.ReactNode; linea: React.ReactNode; nota?: string; acciones: React.ReactNode; tono?: 'danger' | 'muted' }): React.JSX.Element {
    const { icono, titulo, linea, nota, acciones, tono = 'muted' } = props;
    return (
      <Tarjeta testID="revision-vacio">
        <View style={styles.vacioCabeza}>
          <View style={[styles.vacioIcono, { backgroundColor: colors.surfaceAlt }]}>
            <Feather name={icono} size={20} color={tono === 'danger' ? colors.danger : colors.textMuted} />
          </View>
          <View style={styles.vacioTexto}>
            {titulo}
            {linea}
          </View>
        </View>
        {nota ? <Texto small tone="muted">{nota}</Texto> : null}
        {acciones}
      </Tarjeta>
    );
  }

  function renderSinContenido(acciones: React.ReactNode = null): React.JSX.Element | null {
    if (control.carga !== 'listo') return null;
    const filaAcciones = acciones ? <View testID="revision-vacio-acciones" style={styles.filaAcciones}>{acciones}</View> : null;
    if (control.ocupado === 'extrayendo') {
      return (
        <View style={styles.bloque}>
          <Texto testID="revision-leyendo" tone="primary" live>Buscando productos…</Texto>
          <FacturaProductosSkeleton count={3} testID="revision-skeleton-extrayendo" />
          {filaAcciones}
        </View>
      );
    }
    if (intentoFallido) {
      return renderBloqueVacio({
        icono: 'alert-circle',
        tono: 'danger',
        titulo: <Texto testID="revision-lectura-fallida" tone="danger" live>No se pudo leer la factura.</Texto>,
        linea: <Texto small tone="muted">Inténtalo de nuevo o sigue a mano. El detalle del intento está en «Detalles para soporte».</Texto>,
        acciones: filaAcciones,
      });
    }
    if (control.extraccionesUsables.length > 0) {
      return renderBloqueVacio({
        icono: 'list',
        titulo: <Texto>Hay productos encontrados.</Texto>,
        linea: <Texto small tone="muted">Pulsa Ver productos encontrados para revisarlos.</Texto>,
        acciones: filaAcciones,
      });
    }
    return renderBloqueVacio({
      icono: 'search',
      titulo: <Texto>Buscar los productos de esta factura.</Texto>,
      linea: <Texto small tone="muted">El sistema lee la factura guardada y propone los productos. Tú decides cada uno.</Texto>,
      nota: 'Usa un servicio externo y puede tener costo. Solo se hace cuando tú lo pides.',
      acciones: filaAcciones,
    });
  }

  function renderBotonExtraccion(fila: ExtraccionRow): React.JSX.Element | null {
    if (contenido === null) {
      // The most recent reading is the footer's primary action; the others stay here as explicit choices.
      if (accion?.id === 'revisar_leido' && fila.id === masReciente?.id) return null;
      return <Boton key={fila.id} testID={`revision-iniciar-${fila.id}`} label="Iniciar revisión con esta extracción" onPress={() => { descartarBorradoresPrecio(); control.aplicarExtraccion(fila.id, null); }} />;
    }
    if (fila.id === contenido.extraccion_id) return null;
    return (
      <Boton
        key={fila.id}
        testID={`revision-aplicar-${fila.id}`}
        label="Aplicar esta extracción"
        disabled={!motivoOk}
        onPress={() => {
          if (control.aplicarExtraccion(fila.id, motivoReemplazo).ok) {
            setMotivoReemplazo('');
            descartarBorradoresPrecio();
          }
        }}
      />
    );
  }

  function renderDetallesLeer(): React.JSX.Element {
    return (
      <View style={styles.bloque}>
        <BotonDespliegue testID="revision-detalles-tecnicos" label="Detalles para soporte" abierto={detalles.leer} onPress={() => setDetalles(actual => ({ ...actual, leer: !actual.leer }))} />
        {detalles.leer ? (
          <View style={styles.bloque}>
            <Texto small tone="muted">Extracción</Texto>
            {accion?.id !== 'leer' ? (
              <>
                <Boton testID="revision-extraer" label={control.ocupado === 'extrayendo' ? 'Buscando productos…' : 'Volver a buscar (puede tener costo)'} disabled={!control.puedeExtraer} onPress={buscarProductos} />
                {control.razonNoExtraer ? <Texto small tone="warning">{control.razonNoExtraer}</Texto> : null}
              </>
            ) : null}
            <Texto small tone="muted">Es un clic explícito: usa un servicio externo de lectura y puede tener costo. Nunca se repite solo.</Texto>
            {control.extracciones.map(fila => (
              <Texto key={fila.id} small tone="muted">{`Intento ${fila.iniciadoEn.slice(0, 16).replace('T', ' ')}: ${fila.estado}${fila.errorCodigo ? ` (${fila.errorCodigo})` : ''}`}</Texto>
            ))}
            {contenido !== null && control.extraccionesUsables.some(fila => fila.id !== contenido.extraccion_id) ? (
              <>
                <Texto small tone="warning">
                  {control.sucio ? 'Aplicar otra extracción reemplaza el trabajo actual, incluidos los cambios sin guardar.' : 'Aplicar otra extracción reemplaza la revisión actual por una nueva.'}
                </Texto>
                <Entrada testID="revision-reemplazo-motivo" label="Motivo para aplicar esta extracción" value={motivoReemplazo} onChangeText={setMotivoReemplazo} />
              </>
            ) : null}
            {control.extraccionesUsables.map(renderBotonExtraccion)}
            {efectiva && calculo ? <ListasTecnicasCabecera efectiva={efectiva} calculo={calculo} onEditar={control.editar} /> : null}
          </View>
        ) : null}
      </View>
    );
  }

  function renderLeer(): React.JSX.Element {
    const seguirManual = onSeguirManual !== undefined && contenido === null && (intentoFallido || control.carga === 'no_disponible' || control.carga === 'error');
    return (
      <View testID="revision-etapa-leer" style={styles.etapa}>
        {renderVerDocumento()}
        {contenido && efectiva && calculo ? (
          <FacturaRevisionCabecera efectiva={efectiva} decisiones={decisiones} tipoDocumento={contenido.cabecera.tipoDocumento ?? null} calculo={calculo} onEditar={control.editar} />
        ) : (
          renderSinContenido()
        )}
        {seguirManual ? <Boton testID="revision-seguir-manual" label="Seguir a mano" onPress={() => onSeguirManual?.()} /> : null}
        {renderDetallesLeer()}
      </View>
    );
  }

  function renderFormularioOmitido(): React.JSX.Element {
    return (
      <View style={styles.bloque}>
        <Texto small tone="muted">Si falta un producto de la factura, agrégalo aquí. Queda en esta misma revisión y no cambia los productos ya encontrados.</Texto>
        <Entrada testID="revision-agregar-descripcion" label="Descripción del producto que falta" value={nueva.descripcion} onChangeText={v => setNueva(n => ({ ...n, descripcion: v }))} />
        <Entrada testID="revision-agregar-codigo" label="Código impreso (opcional)" value={nueva.codigo} onChangeText={v => setNueva(n => ({ ...n, codigo: v }))} />
        <Entrada testID="revision-agregar-cantidad" label="Cantidad (opcional)" value={nueva.cantidad} keyboardType="decimal-pad" onChangeText={v => setNueva(n => ({ ...n, cantidad: v.replace(/,/g, '.') }))} />
        <Entrada testID="revision-agregar-unidad" label="Unidad (opcional)" value={nueva.unidad} onChangeText={v => setNueva(n => ({ ...n, unidad: v }))} />
        {esUsd ? (
          <Entrada testID="revision-agregar-precio" label="Costo unitario (opcional)" value={nueva.precio} keyboardType="decimal-pad" onChangeText={v => setNueva(n => ({ ...n, precio: v.replace(/,/g, '.') }))} />
        ) : (
          <Texto testID="revision-agregar-precio-oculto" small tone="warning">{oculto}</Texto>
        )}
        <Entrada testID="revision-agregar-iva" label="IVA % (opcional)" value={nueva.iva} keyboardType="decimal-pad" onChangeText={v => setNueva(n => ({ ...n, iva: v.replace(/,/g, '.') }))} />
        <Entrada testID="revision-agregar-motivo" label="Motivo para agregar este producto (opcional)" value={nueva.motivo} onChangeText={v => setNueva(n => ({ ...n, motivo: v }))} />
        <Boton testID="revision-agregar-manual" label="Agregar producto que falta" disabled={nueva.descripcion.trim() === ''} onPress={agregarRenglonOmitido} />
      </View>
    );
  }

  function renderLinea(linea: NonNullable<typeof efectiva>['lineas'][number], index: number, modo: 'completo' | 'fila' | 'detalle'): React.JSX.Element | null {
    if (!contenido || !calculo) return null;
    const estado = estadoPorLinea.get(linea.lineaId);
    if (estado === undefined) return null;
    const llave = llavePorLinea.get(linea.lineaId) ?? `m${index + 1}`;
    const origen = control.extraccion?.lineas.find(l => l.numeroLinea === linea.numeroLinea) ?? null;
    const contextoCaptura = control.contextoActual();
    const seleccionar = modo === 'fila'
      ? () => setLineaAbierta(linea.lineaId)
      : () => {
          if (lineaAbierta === linea.lineaId) {
            Keyboard.dismiss();
            posiciones.current.porLinea.clear();
            lineaPorMostrar.current = null;
            setLineaAbierta(null);
          } else {
            enfocarLinea(linea.lineaId);
          }
        };
    // Side by side the detail stays open: with nothing left to review the selection simply stays where it is.
    const siguiente = (): void => {
      const destino = siguientePendiente(linea.lineaId);
      if (modo === 'completo') {
        if (destino) enfocarLinea(destino);
        else {
          Keyboard.dismiss();
          posiciones.current.porLinea.clear();
          lineaPorMostrar.current = null;
          setLineaAbierta(null);
        }
        return;
      }
      setLineaAbierta(destino ?? linea.lineaId);
    };
    return (
      <FacturaRevisionLinea
        key={`${linea.lineaId}-${modo}`}
        llave={llave}
        modo={modo}
        numero={linea.numeroLinea !== null ? String(linea.numeroLinea) : String(index + 1)}
        pagina={origen?.pagina ?? null}
        efectiva={linea}
        calculo={calculo.lineas.find(l => l.lineaId === linea.lineaId)}
        match={linea.numeroLinea !== null ? control.candidatos[linea.numeroLinea] : undefined}
        catalogoParcial={control.catalogoParcial}
        moneda={calculo.moneda}
        esUsd={esUsd}
        estadoBarras={control.estadosBarras[linea.lineaId]}
        tipoDocumento={contenido.cabecera.tipoDocumento ?? null}
        precioVenta={contenido.lineas.find(l => l.lineaId === linea.lineaId)?.precioVenta ?? null}
        borradorPrecio={borradoresPrecio[linea.lineaId]}
        onBorradorPrecio={setBorradorPrecio}
        onEditar={control.editar}
        onElegirCandidato={codigo => elegirSugerencia(linea, codigo, contextoCaptura)}
        onMarcarNuevo={motivo => marcarNuevo(linea, motivo, contextoCaptura)}
        onApartar={linea.numeroLinea !== null ? () => { void apartarProducto(linea.lineaId); } : undefined}
        apartando={apartando === linea.lineaId}
        precioCatalogo={linea.asociacion.tipo === 'confirmado' && linea.asociacion.codigoInterno !== null ? control.precioCatalogoDe(linea.asociacion.codigoInterno) : null}
        productoElegido={linea.asociacion.tipo === 'confirmado' && linea.asociacion.codigoInterno !== null ? control.productoCatalogoDe(linea.asociacion.codigoInterno) ?? null : null}
        onUsarPrecioActual={() => usarPrecioActual(linea, contextoCaptura)}
        inventario={{ producto: eleccionesInventario[linea.lineaId]?.producto ?? null, aviso: avisosInventario[linea.lineaId] ?? null, onBuscar: () => abrirInventario(linea, contextoCaptura) }}
        onAsociarManual={(motivo, precio) => asociarDesdeInventario(linea.lineaId, motivo, precio)}
        capturaCodigo={control.carga === 'listo' && control.ocupado === null && !control.conflicto ? {
          contexto: `${contextoCaptura}|${contenido.extraccion_id}|${control.ultimaFila?.revision ?? 0}`,
          codigo: contenido.lineas.find(l => l.lineaId === linea.lineaId)?.codigoBarras.codigoEscaneado,
          pospuesto: pospuestosEscaneo.has(linea.lineaId),
          onPosponer: () => posponerEscaneo(linea.lineaId, modo),
          verificacion: verificaciones.get(linea.lineaId),
          estaVigente: () => control.contextoActual() === contextoCaptura && (props.getSessionUid ?? getFacturaSessionUid)() === ownerId,
          onCapturar: valor => {
            const res = control.capturarCodigoNuevo(linea.lineaId, valor, contextoCaptura);
            if (res.ok && valor !== null) {
              if (pospuestosEscaneo.has(linea.lineaId)) {
                setPospuestosEscaneo(actual => {
                  const next = new Set(actual);
                  next.delete(linea.lineaId);
                  return next;
                });
              }
              if (filtro === 'por_escanear') {
                const proxima = lineasPorEscanear.find(id => id !== linea.lineaId) ?? null;
                if (proxima) {
                  if (modo === 'completo') enfocarLinea(proxima);
                  else setLineaAbierta(proxima);
                } else {
                  cambiarFiltro('todos');
                }
              }
            }
            return res;
          },
        } : undefined}
        estado={estado}
        bloqueos={bloqueosPorLinea.get(linea.lineaId) ?? []}
        abierta={lineaAbierta === linea.lineaId}
        onAlternar={seleccionar}
        onSiguiente={siguiente}
      />
    );
  }

  /** Secondary actions share one row in equal parts instead of stacking full-width. */
  function ladoALado(...nodos: React.ReactNode[]): React.ReactNode {
    const presentes = nodos.filter(Boolean);
    if (presentes.length === 0) return null;
    return presentes.map((nodo, indice) => <View key={indice} style={styles.accionLado}>{nodo}</View>);
  }

  function renderVerDocumento(): React.JSX.Element | null {
    return puedeVerDocumento ? <Boton testID="revision-ver-documento" label="Ver factura" onPress={() => props.onVerDocumento?.()} /> : null;
  }

  function renderTituloProductos(): React.JSX.Element {
    const avance = resumen.total === 0 ? 0 : Math.round((resumen.listas / resumen.total) * 100);
    return (
      <Tarjeta testID="revision-productos-barra">
        <View style={styles.resumenBarra}>
          <EtiquetaSeccion>Productos</EtiquetaSeccion>
          <Texto testID="revision-productos-resumen">{`${resumen.listas} de ${resumen.total} listos`}</Texto>
        </View>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Avance de la revisión"
          accessibilityValue={{ min: 0, max: resumen.total, now: resumen.listas }}
          style={[styles.progresoPista, { backgroundColor: colors.border }]}
        >
          <View style={[styles.progresoRelleno, { width: `${avance}%`, backgroundColor: colors.success }]} />
        </View>
        <View testID="revision-productos-acciones" style={styles.filaAcciones}>
          {ladoALado(renderVerDocumento(), <Boton testID="revision-ir-compra" label="Ir a Compra" onPress={() => irA('compra')} />)}
          {control.puedeGuardar && !hayBorradorPrecio ? (
            <Boton testID="revision-guardar-productos" label="Guardar" onPress={guardarRevision} />
          ) : null}
        </View>
      </Tarjeta>
    );
  }

  function renderControlesProductos(): React.JSX.Element {
    const buscandoCoincidencias =
      contenido !== null && control.candidatosDe !== contenido.extraccion_id && !control.catalogoParcial;
    return (
      <View style={styles.etapa}>
        {control.catalogoParcial ? <Texto testID="revision-catalogo-parcial" small tone="warning">{AVISO_CATALOGO_PARCIAL}</Texto> : null}
        {buscandoCoincidencias ? (
          <FacturaProductosSkeleton count={2} label="Buscando coincidencias en inventario…" testID="revision-skeleton-matching" />
        ) : null}
        <Segmentado
          accessibilityLabel="Filtrar productos"
          seleccionado={filtro === 'por_escanear' ? 'pendientes' : filtro}
          onChange={cambiarFiltro}
          opciones={[
            { valor: 'todos', testID: 'revision-filtro-todos', label: `Todos (${resumen.total})` },
            { valor: 'pendientes', testID: 'revision-filtro-pendientes', label: `Faltan (${resumen.porRevisar})` },
            { valor: 'listos', testID: 'revision-filtro-listos', label: `Listos (${resumen.listas})` },
          ]}
        />
        {porEscanear > 0 || filtro === 'por_escanear' ? (
          <Tarjeta testID="revision-pendientes-escaneo">
            <EtiquetaSeccion pendientes={porEscanear}>Pendientes por escanear</EtiquetaSeccion>
            <Texto small tone="muted">
              {porEscanear === 0
                ? 'Todos los códigos pendientes ya fueron escaneados.'
                : `${porEscanear === 1 ? '1 producto nuevo espera' : `${porEscanear} productos nuevos esperan`} código de barras. Guarda el borrador para escanearlos luego todos seguidos.`}
            </Texto>
            <View style={styles.filaAcciones}>
              {ladoALado(
                filtro === 'por_escanear' ? (
                  <Boton testID="revision-filtrar-por-escanear" label="Ver todos" onPress={() => cambiarFiltro('todos')} />
                ) : (
                  <Boton testID="revision-filtrar-por-escanear" label={`Escanear pendientes (${porEscanear})`} onPress={abrirPendientesEscaneo} />
                ),
                control.puedeGuardar && !hayBorradorPrecio ? (
                  <Boton testID="revision-guardar-borrador-escaneo" label="Guardar borrador" onPress={guardarRevision} />
                ) : null,
              )}
            </View>
          </Tarjeta>
        ) : null}
      </View>
    );
  }

  function renderExcluidos(): React.JSX.Element[] {
    return (contenido?.lineas ?? []).filter(linea => linea.excluido).map(linea => {
      const origen = control.extraccion?.lineas.find(l => l.numeroLinea === linea.origen?.numeroLinea);
      const nombre = linea.correcciones.descripcion?.valor ?? origen?.descripcion ?? 'Sin descripción';
      return (
        <View key={linea.lineaId} testID={`revision-excluido-${linea.origen?.numeroLinea}`} style={styles.bloque}>
          <Texto small tone="muted">{`Eliminado: #${linea.origen?.numeroLinea} ${nombre}`}</Texto>
          <Boton testID={`revision-excluido-${linea.origen?.numeroLinea}-restaurar`} label="Restaurar" onPress={() => control.editar({ tipo: 'excluir_linea', lineaId: linea.lineaId, excluido: false })} />
        </View>
      );
    });
  }

  function renderAgregar(): React.JSX.Element {
    return (
      <>
        {renderExcluidos()}
        <BotonDespliegue testID="revision-agregar-abrir" label="Agregar producto que no se leyó" abierto={agregarAbierto} onPress={() => setAgregarAbierto(actual => !actual)} />
        {agregarAbierto ? renderFormularioOmitido() : null}
      </>
    );
  }

  function lineasVisibles(lineas: LineasEfectivas): Array<{ linea: LineasEfectivas[number]; index: number }> {
    return lineas.map((linea, index) => ({ linea, index })).filter(({ linea }) => lineaVisible(estadoPorLinea.get(linea.lineaId), filtro));
  }

  function renderProductos(): React.JSX.Element {
    if (!contenido || !efectiva || !calculo) {
      const accionesVacio = ladoALado(renderVerDocumento(), onSeguirManual ? <Boton testID="revision-seguir-manual" label="Escribir a mano" onPress={onSeguirManual} /> : null);
      return (
        <View testID="revision-etapa-productos" style={styles.etapa}>
          {renderSinContenido(accionesVacio) ?? (accionesVacio ? <View testID="revision-vacio-acciones" style={styles.filaAcciones}>{accionesVacio}</View> : null)}
          {renderDetallesLeer()}
        </View>
      );
    }
    return (
      <View testID="revision-etapa-productos" style={styles.etapa} onLayout={evento => medir('etapa', evento)}>
        {renderTituloProductos()}
        <FacturaRevisionCabecera key={facturaId} efectiva={efectiva} decisiones={decisiones} tipoDocumento={contenido.cabecera.tipoDocumento ?? null} calculo={calculo} onEditar={control.editar} ajustes={ajustesFactura} />
        {renderControlesProductos()}
        <View testID="revision-productos-filas" style={styles.bloque} onLayout={evento => medir('filas', evento)}>
          {lineasVisibles(efectiva.lineas).map(({ linea, index }) => (
            <View key={linea.lineaId} testID={`revision-fila-${llavePorLinea.get(linea.lineaId) ?? `m${index + 1}`}`} onLayout={evento => medirFila(linea.lineaId, evento)}>
              {renderLinea(linea, index, 'completo')}
            </View>
          ))}
        </View>
        {renderAgregar()}
        {renderDetallesLeer()}
      </View>
    );
  }

  /**
   * Expanded screens: the list and the selected detail each own a full-height scroll outside the stage scroll, so no row
   * hides behind a height-limited list nested in another scrolling page.
   */
  function renderProductosDividido(lineas: LineasEfectivas): React.JSX.Element {
    const seleccionada = lineas.findIndex(linea => linea.lineaId === lineaAbierta);
    return (
      <View testID="revision-etapa-productos" style={styles.dividido}>
        <View style={styles.cabeceraDividida}>
          {renderEncabezado()}
          {renderTituloProductos()}
        </View>
        <View testID="revision-productos-paneles" style={styles.paneles}>
          <ScrollView testID="revision-productos-lista" style={styles.panelLista} contentContainerStyle={styles.contenidoPanel} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            <FacturaRevisionCabecera key={facturaId} efectiva={efectiva!} decisiones={decisiones} tipoDocumento={contenido?.cabecera.tipoDocumento ?? null} calculo={calculo!} onEditar={control.editar} ajustes={ajustesFactura} />
            {renderControlesProductos()}
            {lineasVisibles(lineas).map(({ linea, index }) => renderLinea(linea, index, 'fila'))}
            {renderAgregar()}
            {renderDetallesLeer()}
          </ScrollView>
          <ScrollView
            key={lineaAbierta ?? 'ninguna'}
            testID="revision-productos-detalle"
            style={styles.panelDetalle}
            contentContainerStyle={styles.contenidoPanel}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            {seleccionada >= 0 ? renderLinea(lineas[seleccionada], seleccionada, 'detalle') : <Texto tone="muted">Elige un producto de la lista para ver su detalle.</Texto>}
          </ScrollView>
        </View>
      </View>
    );
  }

  function renderDetallesCompra(calculoActual: NonNullable<typeof calculo>): React.JSX.Element {
    return (
      <View style={styles.bloque}>
        <BotonDespliegue testID="revision-detalles-tecnicos" label="Detalles para soporte" abierto={detalles.compra} onPress={() => setDetalles(actual => ({ ...actual, compra: !actual.compra }))} />
        {detalles.compra ? (
          <View style={styles.bloque}>
            {calculoActual.diferencias.length > 0 ? (
              <View testID="revision-diferencias">
                {esUsd ? (
                  calculoActual.diferencias.map((d, i) => (
                    <Texto key={i} small tone={d.diferencia === '0.00' ? 'muted' : 'warning'}>
                      {`${d.lineaId ? `Renglón ${numeroPorLinea.get(d.lineaId) ?? ''} ` : ''}${d.campo}: impreso ${d.impreso ?? 'sin dato'} · calculado ${d.calculado ?? 'desconocido'} · diferencia ${d.diferencia ?? 'desconocida'}`}
                    </Texto>
                  ))
                ) : (
                  <Texto small tone="warning">{`Diferencias entre importes impresos y calculados: ${oculto}`}</Texto>
                )}
              </View>
            ) : null}
            <Texto testID="revision-pos" small tone="muted">POS: no verificado. La precisión y la emisión al POS no están verificadas.</Texto>
            {control.representacionPos ? (
              <FacturaRevisionPos representacion={control.representacionPos} estadoExistencias={control.estadoExistencias} moneda={calculoActual.moneda} />
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  /** Existing products without a saved selling price, the same list the footer guard counts: one row each. */
  function renderPreciosPendientes(): React.JSX.Element {
    return (
      <View testID="revision-precios-pendientes" style={styles.listaPendientes}>
        {lineasSinPrecio.map(lineaId => {
          const llave = llavePorLinea.get(lineaId) ?? '';
          return (
            <FilaPendiente
              key={lineaId}
              testID={`revision-ir-precio-${llave}`}
              titulo={`Producto ${numeroPorLinea.get(lineaId) ?? ''} · precio de venta`}
              pista="Falta el precio de venta. Elige factura o nota de entrega, usa el precio actual o escribe uno."
              onPress={() => abrirLinea(lineaId)}
            />
          );
        })}
      </View>
    );
  }

  function renderPendientes(grupos: ReturnType<typeof agruparBloqueos>): React.JSX.Element {
    const sinPendientes = calculo !== null && calculo.bloqueos.length === 0 && preciosPendientes === 0;
    const documentoNavegable = grupos.documento.some(bloqueo => !RESUELTOS_EN_COMPRA.has(bloqueo.codigo));
    const detalleDocumento = grupos.documento.map(razonBloqueo).join(' ');
    return (
      <Tarjeta testID="revision-bloqueos">
        <EtiquetaSeccion>Pendiente</EtiquetaSeccion>
        {sinPendientes ? (
          <View style={styles.filaCentrada}>
            <Feather name="check-circle" size={16} color={colors.success} />
            <Texto tone="success">Sin bloqueos</Texto>
          </View>
        ) : null}
        {preciosPendientes > 0 ? renderPreciosPendientes() : null}
        {grupos.documento.length > 0 ? (
          <View testID="revision-bloqueos-documento">
            {documentoNavegable ? (
              <FilaPendiente testID="revision-ir-leer" titulo="Documento · ir a las preguntas" detalle={detalleDocumento} onPress={() => irA('leer')} />
            ) : (
              <FilaPendiente titulo="Documento · responde en Confirmaciones" detalle={detalleDocumento} />
            )}
          </View>
        ) : null}
        {grupos.lineas.map(grupo => {
          const numero = numeroPorLinea.get(grupo.lineaId) ?? '';
          const llave = llavePorLinea.get(grupo.lineaId) ?? '';
          return (
            <View key={grupo.lineaId} testID={`revision-bloqueos-linea-${llave}`}>
              <FilaPendiente
                testID={`revision-ir-linea-${llave}`}
                titulo={`Producto ${numero} · ${pendientesDeLinea(grupo.bloqueos).join(', ')}`}
                pista={grupo.bloqueos.map(razonBloqueo).join(' ')}
                onPress={() => abrirLinea(grupo.lineaId)}
              />
            </View>
          );
        })}
      </Tarjeta>
    );
  }

  function renderCompra(): React.JSX.Element {
    if (!contenido || !efectiva || !calculo) {
      return (
        <View testID="revision-etapa-compra" style={styles.etapa}>
          <Texto tone="muted">Todavía no hay una revisión: primero lee la factura.</Texto>
        </View>
      );
    }
    const grupos = agruparBloqueos(calculo.bloqueos, ordenLineas);
    const totales = esUsd ? calculo.totales : null;
    return (
      <View testID="revision-etapa-compra" style={styles.etapa}>
        <ConfirmacionesCompra decisiones={decisiones} onEditar={control.editar} />

        <Tarjeta>
          <EtiquetaSeccion>{esUsd ? 'Totales (USD)' : 'Totales (sin convertir)'}</EtiquetaSeccion>
          <View testID="revision-totales" style={styles.totales}>
            {!esUsd ? <Texto>{`Totales: ${oculto}.`}</Texto> : null}
            {esUsd && totales ? (
              <>
                <Text style={[styles.totalGrande, { color: colors.text }]}>{`Total ${formatoUsdExacto(totales.total)}`}</Text>
                <Texto small tone="muted">{`Base ${formatoUsdExacto(totales.base)} · IVA ${formatoUsdExacto(totales.iva)}`}</Texto>
              </>
            ) : null}
            {esUsd && !totales ? <Texto>Totales: desconocido, hay datos sin resolver. Un total parcial no se muestra.</Texto> : null}
          </View>
          <View testID="revision-por-tasa">
            {(calculo.porTasa ?? []).map(grupo => (
              <Texto key={grupo.tasa} small tone="muted">
                {esUsd ? `IVA ${grupo.tasa} %: base ${formatoUsdExacto(grupo.base)} · IVA ${formatoUsdExacto(grupo.iva)}` : `IVA ${grupo.tasa} %: ${oculto}`}
              </Texto>
            ))}
          </View>
        </Tarjeta>

        {renderPendientes(grupos)}

        {porEscanear > 0 ? (
          <Tarjeta testID="revision-codigos-pendientes">
            <EtiquetaSeccion pendientes={porEscanear}>Pendientes por escanear</EtiquetaSeccion>
            <Texto small tone="muted">
              Estos productos nuevos aún no tienen código de barras. Guarda el borrador y escanéalos todos juntos cuando los tengas a mano.
            </Texto>
            {lineasPorEscanear.map(lineaId => {
              const numero = numeroPorLinea.get(lineaId) ?? '';
              const llave = llavePorLinea.get(lineaId) ?? '';
              return (
                <FilaPendiente
                  key={lineaId}
                  testID={`revision-ir-codigo-${llave}`}
                  titulo={`Producto ${numero} · escanear código`}
                  onPress={() => abrirLinea(lineaId)}
                />
              );
            })}
            <View style={styles.filaAcciones}>
              {ladoALado(
                <Boton
                  testID="revision-compra-escanear-pendientes"
                  label={`Escanear pendientes (${porEscanear})`}
                  onPress={abrirPendientesEscaneo}
                />,
                control.puedeGuardar && !hayBorradorPrecio ? (
                  <Boton
                    testID="revision-compra-guardar-borrador"
                    label="Guardar borrador"
                    onPress={guardarRevision}
                  />
                ) : null,
              )}
            </View>
          </Tarjeta>
        ) : null}

        <Tarjeta>
          <PasosCompra actual={pasoCompra(accion?.id)} />
          {hayBorradorPrecio ? (
            <Texto testID="revision-pvp-pendiente" tone="danger">
              {`Corrige el precio de venta del producto ${lineasConBorrador.map(l => numeroPorLinea.get(l.lineaId) ?? '').join(', ')} (o bórralo para usar el sugerido) antes de guardar o confirmar.`}
            </Texto>
          ) : null}
          <BotonDespliegue testID="revision-motivo-abrir" label="Agregar un motivo (opcional)" abierto={motivoAbierto || motivoGuardado !== ''} onPress={() => setMotivoAbierto(actual => !actual)} />
          {motivoAbierto || motivoGuardado !== '' ? (
            <Entrada testID="revision-motivo-guardado" label="Motivo de esta revisión (opcional)" value={motivoGuardado} onChangeText={setMotivoGuardado} />
          ) : null}
          <Texto small tone="muted">Se crea un borrador en Compras que puedes editar. Nada cambia el inventario todavía; se registra en Hybrid solo cuando la emitas.</Texto>
        </Tarjeta>

        {renderDetallesCompra(calculo)}
      </View>
    );
  }

  function renderCuerpo(): React.JSX.Element {
    switch (etapa) {
      case 'productos':
        return renderProductos();
      case 'compra':
        return renderCompra();
      default:
        return renderLeer();
    }
  }

  function renderEncabezado(): React.JSX.Element {
    const tono = tonoEstado(control.estadoVisible);
    const colorEstado = { success: colors.success, warning: colors.warning, text: colors.textMuted }[tono];
    return (
      <>
        <View style={styles.filaEstado}>
          <Feather name={iconoEstado(control.estadoVisible)} size={16} color={colorEstado} />
          <Texto testID="revision-estado" tone={tono}>{textoEstado(control.estadoVisible, control.extraccionesUsables.length > 0)}</Texto>
        </View>

        {control.carga === 'cargando' ? (
          <View style={styles.filaCentrada}>
            <ActivityIndicator color={colors.primary} />
            <Texto small tone="muted">Cargando la revisión…</Texto>
          </View>
        ) : null}
        {control.carga === 'no_disponible' || control.carga === 'sin_sesion' ? <Texto tone="warning" live>{RAZON_CARGA[control.carga]}</Texto> : null}
        {control.carga === 'error' ? (
          <View testID="revision-error" style={styles.bloque}>
            <Texto tone="danger" live>{RAZON_CARGA.error}</Texto>
            <Boton testID="revision-reintentar" label="Reintentar lectura" onPress={() => { descartarBorradoresPrecio(); void control.recargar(); }} />
          </View>
        ) : null}

        {control.aviso ? (
          <View testID="revision-aviso" style={[styles.aviso, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Texto tone={tonoAviso} live>{control.aviso.texto === 'Ese valor no es válido: no se cambió ningún renglón.' ? 'Ese valor no es válido: no se cambió ningún producto.' : control.aviso.texto}</Texto>
          </View>
        ) : null}
        {control.conflicto ? (
          <Boton testID="revision-recargar" label="Recargar versión del servidor (descarta mis cambios sin guardar)" danger onPress={() => { descartarBorradoresPrecio(); void control.recargar(); }} />
        ) : null}
      </>
    );
  }

  const hayPie = accion !== null;
  const lineasDivididas = isDesktop && etapa === 'productos' && contenido && calculo && efectiva ? efectiva.lineas : null;
  const limitarCompraEscritorio = isDesktop && etapa === 'compra';

  return (
    <KeyboardAvoidingView testID="factura-revision" style={[styles.raiz, { backgroundColor: colors.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {lineasDivididas ? (
        renderProductosDividido(lineasDivididas)
      ) : (
        <ScrollView
          ref={cuerpoRef}
          testID="revision-cuerpo"
          style={styles.cuerpo}
          contentContainerStyle={[styles.contenido, limitarCompraEscritorio && styles.desktopInner]}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {renderEncabezado()}
          {renderCuerpo()}
        </ScrollView>
      )}

      {hayPie ? (
        <View testID="revision-pie" style={[styles.pie, { borderTopColor: colors.border, backgroundColor: colors.bg, paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View testID="revision-pie-contenido" style={[styles.pieInner, limitarCompraEscritorio && styles.desktopInner]}>
            {accion?.razon ? <Texto testID="revision-accion-razon" small tone="warning" live>{accion.razon}</Texto> : null}
            <View style={styles.filaPie}>
              {etapa === 'compra' ? (
                <Pressable
                  testID="revision-volver"
                  accessibilityRole="button"
                  accessibilityLabel="Volver a Productos"
                  onPress={() => irA('productos')}
                  style={({ pressed }) => [styles.volver, { borderColor: colors.border, backgroundColor: colors.surface, opacity: pressed ? 0.7 : 1 }]}
                >
                  <Feather name="chevron-left" size={20} color={colors.text} />
                </Pressable>
              ) : null}
              {accion ? (
                <View style={styles.accionPrincipal}>
                  <Boton primary testID={idDeAccion(accion.id, masReciente?.id)} label={accion.etiqueta} disabled={accion.deshabilitada} onPress={() => ejecutar(accion.id)} />
                </View>
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
      {busquedaInventario ? (
        <ProductoPickerModal visible titulo="Buscar en inventario" onClose={() => setBusquedaInventario(null)} onSelect={elegirEnInventario} />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  raiz: { flex: 1 },
  cuerpo: { flex: 1 },
  contenido: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24, gap: 16 },
  desktopInner: { maxWidth: 720, width: '100%', alignSelf: 'center' },
  etapa: { gap: 16 },
  bloque: { gap: 8 },
  filaEstado: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  filaCentrada: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  resumenBarra: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  filaAcciones: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  accionLado: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  progresoPista: { height: 4, borderRadius: 2, overflow: 'hidden' },
  progresoRelleno: { height: 4, borderRadius: 2 },
  vacioCabeza: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  vacioIcono: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  vacioTexto: { flex: 1, gap: 2 },
  totales: { gap: 4 },
  totalGrande: { fontSize: 24, lineHeight: 30, fontFamily: 'JetBrainsMono_700Bold' },
  listaPendientes: { gap: 0 },
  filaPendiente: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  filaPendienteTexto: { flex: 1, gap: 2 },
  pasos: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  paso: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  pasoPunto: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  pasoNumero: { fontSize: 11, lineHeight: 14, fontFamily: 'JetBrainsMono_700Bold' },
  pasoTexto: { fontSize: 12, lineHeight: 17, fontFamily: 'JetBrainsMono_500Medium', flexShrink: 1 },
  dividido: { flex: 1 },
  cabeceraDividida: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 },
  paneles: { flex: 1, flexDirection: 'row', gap: 16, paddingHorizontal: 16 },
  panelLista: { flexGrow: 4, flexShrink: 1, flexBasis: 0, minWidth: 280 },
  panelDetalle: { flexGrow: 6, flexShrink: 1, flexBasis: 0, minWidth: 320 },
  contenidoPanel: { gap: 12, paddingBottom: 24 },
  aviso: { borderWidth: 1, borderRadius: 12, padding: 12 },
  pie: { borderTopWidth: 1, paddingHorizontal: 16, paddingTop: 12 },
  pieInner: { gap: 8 },
  filaPie: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  volver: { width: 56, minHeight: 44, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  accionPrincipal: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
});
