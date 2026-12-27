import { fireEvent, render } from '@testing-library/react-native';
import { ConfirmModal } from './confirm-modal';

describe('ConfirmModal', () => {
  it('renders nothing when hidden', async () => {
    const view = await render(
      <ConfirmModal visible={false} title="Title" description="Desc" actions={[]} onClose={jest.fn()} />,
    );
    expect(view.queryByText('Title')).toBeNull();
    await view.unmount();
  });

  it('renders header, description, and invokes action handlers', async () => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();
    const view = await render(
      <ConfirmModal
        visible
        tone="danger"
        title="Remove pairing?"
        description="Existing backups stay safe."
        actions={[
          { label: 'Remove', variant: 'destructive', onPress: onConfirm },
          { label: 'Cancel', variant: 'secondary', onPress: onCancel },
        ]}
        onClose={onCancel}
      />,
    );
    expect(view.getByText('Remove pairing?')).toBeTruthy();
    expect(view.getByText('Existing backups stay safe.')).toBeTruthy();
    await fireEvent.press(view.getByRole('button', { name: 'Remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
