import { fireEvent, render, screen } from '@testing-library/react-native';
import '../../../shared/i18n';
import i18n from 'i18next';
import { ThemeProvider } from '../../../shared/theme/theme-provider';
import { IntroPage } from './intro-page';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock('nativewind', () => ({
  ...jest.requireActual('nativewind'),
  useColorScheme: () => ({ setColorScheme: jest.fn() }),
}));

describe('IntroPage', () => {
  afterEach(async () => {
    await i18n.changeLanguage('tr');
  });

  it.each(['tr', 'en', 'de'])('walks through all 4 steps, back navigation, and start action in %s', async (lng) => {
    await i18n.changeLanguage(lng);
    const onStart = jest.fn();
    await render(
      <ThemeProvider>
        <IntroPage onStart={onStart} />
      </ThemeProvider>,
    );

    expect(screen.getByRole('header', { name: i18n.t('ui.setup.introTitle') })).toBeTruthy();
    expect(screen.getByText(i18n.t('ui.setup.introBody'))).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.common.next') }));
    expect(screen.getByRole('header', { name: i18n.t('ui.setup.introStep2Title') })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.setup.introBack') }));
    expect(screen.getByRole('header', { name: i18n.t('ui.setup.introTitle') })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.common.next') }));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.common.next') }));
    expect(screen.getByRole('header', { name: i18n.t('ui.setup.introStep3Title') })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.common.next') }));
    expect(screen.getByRole('header', { name: i18n.t('ui.setup.introStep4Title') })).toBeTruthy();
    expect(screen.getByText(i18n.t('ui.setup.introPermissionNote'))).toBeTruthy();

    expect(JSON.stringify(screen.toJSON())).not.toMatch(/ui\.setup\./);

    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.setup.introStart') }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('allows skipping directly to setup from the first step', async () => {
    const onStart = jest.fn();
    await render(
      <ThemeProvider>
        <IntroPage onStart={onStart} />
      </ThemeProvider>,
    );
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('ui.setup.introSkip') }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
