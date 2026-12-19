import * as React from 'react';
import { Platform } from 'react-native';
import { render } from '@testing-library/react-native';
import TabLayout from '../../app/(tabs)/_layout';

let capturedScreenOptions:
  | ((props: { navigation: { isFocused: () => boolean } }) => Record<string, unknown>)
  | undefined;

jest.mock('expo-router', () => {
  const ReactActual = require('react');
  const Tabs = ({
    screenOptions,
    children,
  }: {
    screenOptions: (props: { navigation: { isFocused: () => boolean } }) => Record<string, unknown>;
    children: React.ReactNode;
  }) => {
    capturedScreenOptions = screenOptions;
    return ReactActual.createElement('TabsMock', null, children);
  };
  Tabs.Screen = ({ name }: { name: string }) => ReactActual.createElement('TabScreenMock', { name });
  return { Tabs };
});

jest.mock('../../src/components/FloatingTabBar', () => ({
  FloatingTabBar: () => null,
}));

jest.mock('../../src/components/Sidebar', () => ({
  Sidebar: () => null,
}));

jest.mock('../../src/components/DemoBanner', () => ({
  DemoBanner: () => null,
}));

jest.mock('../../src/hooks/useDeviceSize', () => ({
  useDeviceSize: () => ({ isDesktop: true }),
}));

jest.mock('../../src/demo/useDemoStore', () => ({
  useDemoStore: () => false,
}));

describe('TabLayout web performance options', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    capturedScreenOptions = undefined;
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
  });

  it('freezes inactive screens and hides blurred tabs on web', () => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    render(<TabLayout />);

    expect(typeof capturedScreenOptions).toBe('function');

    const blurred = capturedScreenOptions?.({ navigation: { isFocused: () => false } });
    const focused = capturedScreenOptions?.({ navigation: { isFocused: () => true } });

    expect(blurred).toEqual({
      headerShown: false,
      freezeOnBlur: true,
      sceneStyle: { display: 'none' },
    });
    expect(focused).toEqual({
      headerShown: false,
      freezeOnBlur: true,
      sceneStyle: undefined,
    });
  });

  it('keeps sceneStyle undefined on native platforms even when blurred', () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    render(<TabLayout />);

    const blurred = capturedScreenOptions?.({ navigation: { isFocused: () => false } });
    expect(blurred).toEqual({
      headerShown: false,
      freezeOnBlur: true,
      sceneStyle: undefined,
    });
  });
});
