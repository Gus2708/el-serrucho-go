import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { pressScale } from '../theme/motion';
import { PressableScale } from './PressableScale';

interface DatePickerModalProps {
  visible: boolean;
  /** Current date in YYYY-MM-DD format, or empty/null when unset. */
  value: string | null | undefined;
  title?: string;
  onSelect: (isoDate: string) => void;
  onClear?: () => void;
  onClose: () => void;
}

const WEEKDAYS = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'] as const;
const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

export function parseIsoDate(raw: string | null | undefined): { year: number; monthIndex: number; day: number } | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, monthIndex, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== monthIndex ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, monthIndex, day };
}

function getTodayParts(): { year: number; monthIndex: number; day: number; iso: string } {
  const now = new Date();
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const day = now.getDate();
  return { year, monthIndex, day, iso: formatIsoDate(year, monthIndex, day) };
}

function buildMonthCells(year: number, monthIndex: number): Array<number | null> {
  const firstDay = new Date(year, monthIndex, 1).getDay(); // 0=Sun..6=Sat
  const mondayOffset = (firstDay + 6) % 7; // 0=Mon..6=Sun
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: Array<number | null> = [];
  for (let i = 0; i < mondayOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** Modern cross-platform calendar modal returning YYYY-MM-DD strings. */
export default function DatePickerModal({
  visible,
  value,
  title = 'Seleccionar fecha',
  onSelect,
  onClear,
  onClose,
}: DatePickerModalProps): React.JSX.Element {
  const { colors } = useTheme();
  const today = useMemo(getTodayParts, [visible]);
  const parsed = useMemo(() => parseIsoDate(value), [value]);

  const [viewYear, setViewYear] = useState<number>(() => parsed?.year ?? today.year);
  const [viewMonth, setViewMonth] = useState<number>(() => parsed?.monthIndex ?? today.monthIndex);

  useEffect(() => {
    if (!visible) return;
    const target = parseIsoDate(value) ?? getTodayParts();
    setViewYear(target.year);
    setViewMonth(target.monthIndex);
  }, [visible, value]);

  const cells = useMemo(() => buildMonthCells(viewYear, viewMonth), [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const handleSelectDay = (day: number) => {
    onSelect(formatIsoDate(viewYear, viewMonth, day));
    onClose();
  };

  const handleSelectToday = () => {
    const t = getTodayParts();
    onSelect(t.iso);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Cerrar calendario" />
        <View
          testID="date-picker-modal"
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
            <PressableScale
              onPress={onClose}
              hitSlop={8}
              activeScale={pressScale.icon}
              accessibilityRole="button"
              accessibilityLabel="Cerrar calendario"
              testID="date-picker-close"
            >
              <Feather name="x" size={18} color={colors.textMuted} />
            </PressableScale>
          </View>

          <View style={styles.monthBar}>
            <PressableScale
              onPress={() => shiftMonth(-1)}
              style={[styles.navBtn, { borderColor: colors.border, backgroundColor: colors.bg }]}
              accessibilityRole="button"
              accessibilityLabel="Mes anterior"
              testID="date-picker-prev-month"
            >
              <Feather name="chevron-left" size={18} color={colors.text} />
            </PressableScale>
            <Text testID="date-picker-month-label" style={[styles.monthLabel, { color: colors.text }]}>
              {`${MONTHS[viewMonth]} ${viewYear}`}
            </Text>
            <PressableScale
              onPress={() => shiftMonth(1)}
              style={[styles.navBtn, { borderColor: colors.border, backgroundColor: colors.bg }]}
              accessibilityRole="button"
              accessibilityLabel="Mes siguiente"
              testID="date-picker-next-month"
            >
              <Feather name="chevron-right" size={18} color={colors.text} />
            </PressableScale>
          </View>

          <View style={styles.weekRow}>
            {WEEKDAYS.map(day => (
              <Text key={day} style={[styles.weekLabel, { color: colors.textMuted }]}>
                {day}
              </Text>
            ))}
          </View>

          <View style={styles.grid}>
            {cells.map((day, index) => {
              if (day === null) {
                return <View key={`empty-${index}`} style={styles.cell} />;
              }
              const iso = formatIsoDate(viewYear, viewMonth, day);
              const isSelected = parsed !== null && formatIsoDate(parsed.year, parsed.monthIndex, parsed.day) === iso;
              const isToday = iso === today.iso;
              return (
                <PressableScale
                  key={iso}
                  onPress={() => handleSelectDay(day)}
                  style={[
                    styles.cell,
                    styles.dayBtn,
                    isToday && !isSelected ? { borderColor: colors.primary, borderWidth: 1 } : null,
                    isSelected ? { backgroundColor: colors.primary } : null,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={iso}
                  testID={`date-picker-day-${iso}`}
                >
                  <Text
                    style={[
                      styles.dayText,
                      { color: isSelected ? '#0B0B0B' : colors.text },
                      isSelected ? styles.dayTextSelected : null,
                    ]}
                  >
                    {day}
                  </Text>
                </PressableScale>
              );
            })}
          </View>

          <View style={[styles.footer, { borderTopColor: colors.border }]}>
            {onClear && value ? (
              <PressableScale
                onPress={() => {
                  onClear();
                  onClose();
                }}
                style={[styles.footerBtn, { borderColor: colors.border }]}
                accessibilityRole="button"
                testID="date-picker-clear"
              >
                <Text style={[styles.footerBtnText, { color: colors.textMuted }]}>Limpiar</Text>
              </PressableScale>
            ) : <View />}
            <PressableScale
              onPress={handleSelectToday}
              style={[styles.footerBtn, { borderColor: colors.primary, backgroundColor: colors.primaryFaded }]}
              accessibilityRole="button"
              testID="date-picker-today"
            >
              <Text style={[styles.footerBtnText, { color: colors.primary }]}>Hoy</Text>
            </PressableScale>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.68)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
  },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  navBtn: {
    width: 36,
    height: 36,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  weekRow: {
    flexDirection: 'row',
  },
  weekLabel: {
    width: '14.2857%',
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '600',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  cell: {
    width: '14.2857%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayBtn: {
    borderRadius: 9,
  },
  dayText: {
    fontSize: 13,
    fontWeight: '500',
  },
  dayTextSelected: {
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    paddingTop: 12,
  },
  footerBtn: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  footerBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
