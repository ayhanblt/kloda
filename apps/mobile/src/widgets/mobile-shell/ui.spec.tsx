import { act, render } from '@testing-library/react-native';
import { Keyboard, Platform, Text } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import '../../shared/i18n';
import { MobileShell } from './ui';

describe('MobileShell keyboard visibility', () => {
  it('hides the floating tab bar when the keyboard opens and restores it on hide', async () => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const listeners = new Map<string, () => void>();
    const addSpy = jest.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
      listeners.set(event, listener as () => void);
      return { remove: jest.fn() };
    });
    try {
      const view = await render(
        <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <MobileShell page="connections" navigate={jest.fn()}>
            <Text>body</Text>
          </MobileShell>
        </SafeAreaInsetsContext.Provider>,
      );
      expect(view.getAllByRole('tab')).toHaveLength(4);

      await act(async () => {
        listeners.get(showEvent)?.();
      });
      expect(view.queryAllByRole('tab')).toHaveLength(0);

      await act(async () => {
        listeners.get(hideEvent)?.();
      });
      expect(view.getAllByRole('tab')).toHaveLength(4);
      await view.unmount();
    } finally {
      addSpy.mockRestore();
    }
  });
});
