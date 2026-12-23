import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SettingsData } from '@mbd/core/types';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';
import DownloadsPane from '@/extension/popup/components/panels/settings/DownloadsPane';

vi.mock('@/extension/platform', () => ({ platform: { captureHost: { available: true } } }));

const setup = (over: Partial<SettingsData> = {}) => {
  const toggle = vi.fn();
  let current!: SettingsData;
  const Pane = () => {
    const [settings, setSettings] = useState<SettingsData>({ ...DEFAULT_SETTINGS, ...over });
    current = settings;
    return (
      <DownloadsPane
        settings={settings} setSettings={setSettings} toggle={toggle} handleChange={vi.fn()} clampOnBlur={vi.fn()}
        advancedDefaultOpen={false} folderPreview="" onNotifyToggle={vi.fn()} setNaming={vi.fn()}
      />
    );
  };
  render(<Pane />);
  return { toggle, saved: () => current };
};

describe('DownloadsPane', () => {
  it.each([
    ['Stream capture quality:', '720', { streamQuality: '720' }],
    ['Audio download format:', 'mp3-128', { audioFormat: 'mp3-128' }],
    ['Metadata when converting:', 'strip', { convertMetadata: 'strip' }],
  ])('%s stores the choice and keeps the rest', (label, value, change) => {
    const { saved } = setup({ convertImagesTo: 'png', downloadPath: 'Media' });
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(saved()).toMatchObject({ ...change, convertImagesTo: 'png', downloadPath: 'Media' });
  });

  it('offers the metadata choice only when images are converted', () => {
    setup({ convertImagesTo: 'off' });
    expect(screen.queryByLabelText('Metadata when converting:')).toBeNull();
  });

  it('switches the metadata file on and off', () => {
    const { toggle } = setup();
    fireEvent.click(screen.getByRole('switch', { name: /metadata sidecar/i }));
    expect(toggle).toHaveBeenCalledWith('metadataSidecar');
  });
});
