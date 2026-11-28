import * as React from 'react';
import { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { scaleFont } from '../theme/responsive';
import { useTheme } from '../theme/ThemeContext';
import { useProveedores, type Proveedor } from '../hooks/useProveedores';
import { PressableScale } from './PressableScale';

export interface ProveedorPickerModalProps {
  visible: boolean;
  /** Optional privileged creation path; omitted by callers that only select existing suppliers. */
  canCreate?: boolean;
  onClose: () => void;
  onSelect: (proveedor: Proveedor) => void;
  onCreate?: () => void;
  testID?: string;
}

interface ProveedorPickerBodyProps {
  canCreate: boolean;
  onClose: () => void;
  onSelect: (proveedor: Proveedor) => void;
  onCreate?: () => void;
  testID: string;
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    height: '80%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 0.5,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: scaleFont(17),
    fontFamily: 'JetBrainsMono_700Bold',
    flexShrink: 1,
  },
  iconBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: 0.5,
    paddingLeft: 12,
    paddingRight: 4,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    fontSize: scaleFont(14),
    fontFamily: 'JetBrainsMono_400Regular',
  },
  createBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  createBtnText: {
    fontSize: scaleFont(13),
    fontFamily: 'JetBrainsMono_700Bold',
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minHeight: 52,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderBottomWidth: 0.5,
  },
  pickerRowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  pickerRowTitle: {
    fontSize: scaleFont(14),
    fontFamily: 'JetBrainsMono_700Bold',
  },
  pickerRowSub: {
    fontSize: scaleFont(11),
    fontFamily: 'JetBrainsMono_400Regular',
  },
  stateBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    paddingHorizontal: 12,
    gap: 12,
  },
  stateText: {
    fontSize: scaleFont(13),
    fontFamily: 'JetBrainsMono_400Regular',
    textAlign: 'center',
    lineHeight: scaleFont(20),
  },
  retryBtn: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 16,
  },
  retryText: {
    fontSize: scaleFont(12),
    fontFamily: 'JetBrainsMono_700Bold',
  },
});

function filterProveedores(proveedores: readonly Proveedor[], search: string): Proveedor[] {
  const term = search.trim().toLowerCase();
  if (!term) return [...proveedores];
  return proveedores.filter(
    proveedor =>
      proveedor.nombre.toLowerCase().includes(term) ||
      (proveedor.rif ?? '').toLowerCase().includes(term),
  );
}

/**
 * Query-owning modal body mounted only while the picker is open, reusing the cached `useProveedores`
 * active-supplier list and resetting local search state cleanly on every open.
 */
function ProveedorPickerBody({
  canCreate,
  onClose,
  onSelect,
  onCreate,
  testID,
}: ProveedorPickerBodyProps): React.JSX.Element {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const { data: proveedores, isLoading, isFetching, error, refetch } = useProveedores();
  const [search, setSearch] = useState<string>('');

  const items = proveedores ?? [];
  const trimmedSearch = search.trim();
  const filtered = filterProveedores(items, search);
  const hasBlockingError = Boolean(error) && items.length === 0;
  const retrying = Boolean(isFetching);

  function handleRetry(): void {
    if (typeof refetch === 'function') {
      void refetch();
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['proveedores'] });
  }

  function renderEmpty(): React.JSX.Element {
    if (trimmedSearch.length > 0) {
      return (
        <View testID={`${testID}-sin-resultados`} style={styles.stateBox}>
          <Feather name="search" size={24} color={colors.textMuted} />
          <Text style={[styles.stateText, { color: colors.textMuted }]}>
            Sin coincidencias. Prueba con otro nombre o RIF.
          </Text>
        </View>
      );
    }
    return (
      <View testID={`${testID}-vacio`} style={styles.stateBox}>
        <Feather name="users" size={28} color={colors.textMuted} />
        <Text style={[styles.stateText, { color: colors.textMuted }]}>Sin proveedores</Text>
      </View>
    );
  }

  function renderBody(): React.JSX.Element {
    if (isLoading) {
      return (
        <View testID={`${testID}-cargando`} style={styles.stateBox}>
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.stateText, { color: colors.textMuted }]}>Cargando proveedores…</Text>
        </View>
      );
    }

    if (hasBlockingError) {
      return (
        <View testID={`${testID}-error`} style={styles.stateBox}>
          <Feather name="alert-triangle" size={24} color={colors.danger} />
          <Text style={[styles.stateText, { color: colors.danger }]}>
            No se pudieron cargar los proveedores. Revisa la conexión o tus permisos.
          </Text>
          <Pressable
            testID={`${testID}-reintentar`}
            accessibilityRole="button"
            accessibilityState={{ disabled: retrying, busy: retrying }}
            disabled={retrying}
            onPress={handleRetry}
            style={({ pressed }) => [
              styles.retryBtn,
              { borderColor: colors.border, backgroundColor: colors.surface, opacity: pressed || retrying ? 0.7 : 1 },
            ]}
          >
            {retrying ? <ActivityIndicator size="small" color={colors.primary} /> : null}
            <Text style={[styles.retryText, { color: colors.text }]}>Reintentar</Text>
          </Pressable>
        </View>
      );
    }

    return (
      <FlatList
        data={filtered}
        keyExtractor={proveedor => proveedor.codigo}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <Pressable
            testID={`${testID}-fila-${item.codigo}`}
            accessibilityRole="button"
            accessibilityLabel={item.rif ? `Elegir ${item.nombre}, RIF ${item.rif}` : `Elegir ${item.nombre}`}
            style={({ pressed }) => [
              styles.pickerRow,
              { borderColor: colors.border },
              pressed && { backgroundColor: colors.primaryFaded },
            ]}
            onPress={() => onSelect(item)}
          >
            <View style={styles.pickerRowText}>
              <Text style={[styles.pickerRowTitle, { color: colors.text }]} numberOfLines={1}>
                {item.nombre}
              </Text>
              {item.rif ? (
                <Text style={[styles.pickerRowSub, { color: colors.textMuted }]} numberOfLines={1}>
                  {item.rif}
                </Text>
              ) : null}
            </View>
            <Feather name="chevron-right" size={16} color={colors.textMuted} />
          </Pressable>
        )}
        ListEmptyComponent={renderEmpty()}
      />
    );
  }

  return (
    <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'android' ? 'height' : undefined}>
      <View testID={testID} style={[styles.modalContent, { backgroundColor: colors.bg, borderColor: colors.border }]}>
        <View style={styles.modalHeader}>
          <Text style={[styles.modalTitle, { color: colors.text }]}>Elegir proveedor</Text>
          <Pressable
            testID={`${testID}-cerrar`}
            accessibilityRole="button"
            accessibilityLabel="Cerrar sin elegir"
            onPress={onClose}
            hitSlop={8}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.7 }]}
          >
            <Feather name="x" size={22} color={colors.textMuted} />
          </Pressable>
        </View>

        <View style={[styles.searchBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Feather name="search" size={16} color={colors.textMuted} />
          <TextInput
            testID={`${testID}-buscar`}
            accessibilityLabel="Buscar proveedor por nombre o RIF"
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Buscar por nombre o RIF…"
            placeholderTextColor={colors.textMuted}
            value={search}
            onChangeText={setSearch}
            autoComplete="off"
            autoCorrect={false}
            autoFocus
          />
          {search.length > 0 ? (
            <Pressable
              testID={`${testID}-limpiar-busqueda`}
              accessibilityRole="button"
              accessibilityLabel="Borrar búsqueda"
              onPress={() => setSearch('')}
              style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.7 }]}
            >
              <Feather name="x-circle" size={16} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {canCreate && onCreate ? (
          <PressableScale
            testID={`${testID}-nuevo`}
            accessibilityRole="button"
            style={[styles.createBtn, { borderColor: colors.primary, backgroundColor: colors.primaryFaded }]}
            onPress={onCreate}
          >
            <Feather name="plus" size={16} color={colors.primary} />
            <Text style={[styles.createBtnText, { color: colors.primary }]}>Nuevo proveedor</Text>
          </PressableScale>
        ) : null}

        {renderBody()}
      </View>
    </KeyboardAvoidingView>
  );
}

/** Shared active-supplier picker for Compras and the supplier-invoice editor. */
export default function ProveedorPickerModal({
  visible,
  canCreate = false,
  onClose,
  onSelect,
  onCreate,
  testID = 'proveedor-picker',
}: ProveedorPickerModalProps): React.JSX.Element {
  return (
    <Modal visible={visible} animationType="slide" transparent statusBarTranslucent onRequestClose={onClose}>
      {visible ? (
        <ProveedorPickerBody
          canCreate={canCreate}
          onClose={onClose}
          onSelect={onSelect}
          onCreate={onCreate}
          testID={testID}
        />
      ) : null}
    </Modal>
  );
}
