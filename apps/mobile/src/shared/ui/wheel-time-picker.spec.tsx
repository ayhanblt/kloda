import { fireEvent, render, screen } from '@testing-library/react-native';
import { WheelTimePicker } from './wheel-time-picker';

describe('WheelTimePicker', () => {
  it('updates hour and minute via wheel item press without TextInput', async () => {
    const onChange = jest.fn();
    await render(<WheelTimePicker label="Local start time" onChange={onChange} value="02:00" />);
    expect(JSON.stringify(screen.toJSON())).not.toContain('TextInput');

    await fireEvent.press(screen.getByLabelText('Local start time hour 14'));
    expect(onChange).toHaveBeenCalledWith('14:00');

    await fireEvent.press(screen.getByLabelText('Local start time minute 30'));
    expect(onChange).toHaveBeenCalledWith('02:30');
  });
});
